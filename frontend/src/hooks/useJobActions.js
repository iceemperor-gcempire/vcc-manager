import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { conversationAPI, historyAPI, jobAPI, userAPI } from '../services/api';
import { useConfirm } from '../components/common/ConfirmDialog';
import { bulkDeleteHistoryInChunks, describeInterruptedDelete } from '../utils/bulkDeleteChunks';

// 작업(job) 공통 액션 — 재시도 / 취소 / 삭제 (#728).
//
// 히스토리는 두 화면에 서로 다른 레이아웃으로 존재한다:
//   - pages/JobHistory.js            전역 통합 피드 (사이드바 → 작업 히스토리)
//   - components/common/JobHistoryPanel.js  프로젝트 상세용 패널
// 레이아웃은 다르지만 **동작은 같아야 한다**. 예전에는 각자 구현해서 전역 피드에만
// 재시도가 빠져 있었다 (실패를 가장 먼저 만나는 화면에 복구 경로가 없었음).
// 액션을 여기로 모아 한쪽에만 기능이 붙는 사고를 구조적으로 막는다.
//
// invalidateKeys: 액션 성공 후 무효화할 쿼리 키 배열 (화면마다 다름)
// viewStamp: (선택) 삭제 확인을 연 때와 누른 때의 화면 조건을 견줄 값을 주는 함수

const asKeyArray = (keys) =>
  (Array.isArray(keys) ? keys : [keys]).filter(Boolean).map((k) => (Array.isArray(k) ? k : [k]));

export function useJobActions({ invalidateKeys, viewStamp }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();

  // 삭제 확인 — 확인창을 연 때와 누른 때의 화면이 같을 때만 지운다 (#1348).
  // 확인창은 화면 바깥에 떠 있어서, 열어 둔 채 탭 · 검색어를 바꾸거나 다른 화면으로 가도 남는다.
  // viewStamp: 지금 화면의 조건을 나타내는 값을 돌려주는 함수 (화면을 떠났으면 null). 없으면 견주지 않는다
  const confirmInView = async (options) => {
    const opened = viewStamp ? viewStamp() : undefined;
    const ok = await confirm(options);
    if (!ok) return false;
    if (viewStamp && viewStamp() !== opened) {
      toast.error('목록이 바뀌어 지우지 않았습니다. 다시 확인해 주세요.');
      return false;
    }
    return true;
  };

  const { data: profileData } = useQuery({ queryKey: ['userProfile'], queryFn: () => userAPI.getProfile() });
  const preferences = profileData?.data?.user?.preferences || {};

  const invalidate = () => {
    asKeyArray(invalidateKeys).forEach((queryKey) => queryClient.invalidateQueries({ queryKey }));
  };

  const retryMutation = useMutation({
    mutationFn: jobAPI.retry,
    onSuccess: () => { toast.success('작업을 재시도합니다'); invalidate(); },
    onError: (error) => toast.error('재시도 실패: ' + (error.response?.data?.message || error.message)),
  });

  const cancelMutation = useMutation({
    mutationFn: jobAPI.cancel,
    onSuccess: () => { toast.success('작업이 취소되었습니다'); invalidate(); },
    onError: (error) => toast.error('취소 실패: ' + (error.response?.data?.message || error.message)),
  });

  const deleteMutation = useMutation({
    mutationFn: ({ id, deleteContent }) => jobAPI.delete(id, deleteContent),
    onSuccess: (response) => {
      const { deletedImagesCount = 0, deletedVideosCount = 0, deletedAudiosCount = 0 } = response.data || {};
      if (deletedImagesCount > 0 || deletedVideosCount > 0 || deletedAudiosCount > 0) {
        toast.success(`작업과 ${deletedImagesCount}개 이미지, ${deletedVideosCount}개 동영상, ${deletedAudiosCount}개 오디오가 삭제되었습니다`);
        queryClient.invalidateQueries({ queryKey: ['generatedImages'] });
        queryClient.invalidateQueries({ queryKey: ['generatedVideos'] });
        queryClient.invalidateQueries({ queryKey: ['generatedAudios'] });
      } else {
        toast.success('작업이 삭제되었습니다');
      }
      invalidate();
    },
    onError: (error) => toast.error('삭제 실패: ' + (error.response?.data?.message || error.message)),
  });

  // 선택 삭제 (#902) — 단건 remove 와 같은 설정(deleteContentWithHistory)·같은 확인 문구 체계
  const bulkDeleteMutation = useMutation({
    // 서버는 한 번에 200건까지만 받는다 — 나눠서 차례로 보내고 결과를 합친다 (#1345)
    // 종류가 섞여도 한 API 로 보낸다 (#1378). 응답은 { success, data } 라 data 를 꺼내 준다
    mutationFn: ({ items, deleteContent }) => bulkDeleteHistoryInChunks(items, async (chunk) => ({ data: (await historyAPI.bulkDelete(chunk, deleteContent)).data?.data })),
    onSuccess: (totals) => {
      const { deleted = 0, skipped = 0, deletedImagesCount = 0, deletedVideosCount = 0, deletedAudiosCount = 0 } = totals || {};
      const content = deletedImagesCount + deletedVideosCount + deletedAudiosCount;
      // 건너뛴 사유는 서버가 준 것을 보인다 (진행 중 · 이미 없음 등)
      const why = (totals?.results || []).find((r) => r.status === 'skipped' && r.reason)?.reason;
      toast.success(`${deleted}개 삭제${content ? ` (콘텐츠 ${content}개 포함)` : ''}${skipped ? ` · ${skipped}개 건너뜀${why ? ` (${why})` : ''}` : ''}`);
      if (content) {
        queryClient.invalidateQueries({ queryKey: ['generatedImages'] });
        queryClient.invalidateQueries({ queryKey: ['generatedVideos'] });
        queryClient.invalidateQueries({ queryKey: ['generatedAudios'] });
      }
      // 종류가 섞여 지워진다 — 대화 · 실행을 보여 주는 다른 화면도 다시 읽게 한다
      invalidateConversations();
      queryClient.invalidateQueries({ queryKey: ['pipelineRuns'] });
      queryClient.invalidateQueries({ queryKey: ['sequenceRuns'] });
      invalidate();
    },
    onError: (error) => {
      const reason = error.response?.data?.message || error.message;
      // 실패한 묶음에서도 일부가 지워졌을 수 있다 — 언제나 목록을 다시 읽는다 (지워진 행과 체크가 남지 않게)
      toast.error(describeInterruptedDelete(error, reason));
      invalidate();
      queryClient.invalidateQueries({ queryKey: ['generatedImages'] });
      queryClient.invalidateQueries({ queryKey: ['generatedVideos'] });
    },
  });

  // 작업 메모 (#879) — 다이얼로그(JobMemoDialog)는 화면이 띄우고, 저장은 여기로 모은다.
  const memoMutation = useMutation({
    mutationFn: ({ id, memo }) => jobAPI.updateMemo(id, memo),
    onSuccess: () => { toast.success('메모가 저장되었습니다'); invalidate(); },
    onError: (error) => toast.error('메모 저장 실패: ' + (error.response?.data?.message || error.message)),
  });
  const saveMemo = (job, memo) => memoMutation.mutateAsync({ id: job._id, memo });

  const retry = async (job) => {
    const ok = await confirm({
      title: '작업을 재시도하시겠습니까?',
      description: '같은 입력값으로 작업을 큐에 다시 넣습니다.',
      confirmLabel: '재시도',
    });
    if (ok) retryMutation.mutate(job._id);
  };

  const cancel = async (job) => {
    const ok = await confirm({
      title: '작업을 취소하시겠습니까?',
      description: '진행 중이던 외부 API 호출까지 즉시 중단됩니다.',
      confirmLabel: '작업 취소',
      cancelLabel: '계속 진행',
    });
    if (ok) cancelMutation.mutate(job._id);
  };

  // 콘텐츠 동반 삭제는 사용자 설정(deleteContentWithHistory)에 따라 분기.
  // 동반 삭제일 때만 되돌릴 수 없으므로 danger 는 그 경우에만 붙인다.
  const remove = async (job) => {
    // 서버는 이미지 · 영상 · 음악을 모두 지운다 — 확인창의 건수도 셋을 다 센다 (#1323, 선택 삭제 removeMany 와 같게)
    const contentCount = (job.resultImages?.length || 0) + (job.resultVideos?.length || 0) + (job.resultAudios?.length || 0);
    const withContent = !!preferences.deleteContentWithHistory && contentCount > 0;

    const ok = await confirmInView(
      withContent
        ? {
            title: '작업과 콘텐츠를 함께 삭제하시겠습니까?',
            description: `연관된 ${contentCount}개의 콘텐츠(이미지/동영상/오디오)도 같이 삭제됩니다.`,
            danger: true,
            confirmLabel: '모두 삭제',
          }
        : {
            title: '작업 히스토리를 삭제하시겠습니까?',
            description: '생성된 콘텐츠는 보존됩니다.',
            confirmLabel: '삭제',
          }
    );
    if (ok) deleteMutation.mutate({ id: job._id, deleteContent: withContent });
  };

  // 대화(텍스트 생성) 삭제 (#1188) — 작업이 아니라 conversations API 로 지운다.
  // 대화에서 저장한 텍스트(내 텍스트)는 남는다. AI 프롬프트 생성 화면의 대화 기록 패널과 같은 동작이다.
  const invalidateConversations = () => {
    invalidate();
    queryClient.invalidateQueries({ queryKey: ['conversations'] });
  };
  const convDeleteMutation = useMutation({
    mutationFn: (id) => conversationAPI.delete(id),
    onSuccess: () => { toast.success('대화를 삭제했습니다'); invalidateConversations(); },
    onError: (error) => toast.error('삭제 실패: ' + (error.response?.data?.message || error.message)),
  });
  const removeConversation = async (conv) => {
    const ok = await confirmInView({
      title: '이 대화를 삭제하시겠습니까?',
      description: '대화에서 저장한 텍스트는 보존됩니다.',
      confirmLabel: '삭제',
    });
    if (ok) convDeleteMutation.mutate(conv._id);
  };
  /**
   * 히스토리에서 고른 것을 지운다 — 확인 후 실행. 종류(작업 · 대화 · 실행)가 섞여도 한 번에 보낸다 (#1378).
   * **고른 것이 전부 지워졌을 때만 true** 를 돌려준다 (화면이 선택 모드를 끝내도록).
   * 취소했거나, 일부가 건너뛰어졌거나, 중간에 실패했으면 false — 화면은 선택 모드를 유지하고,
   * 지워진 행은 목록을 다시 읽으며 선택에서 빠진다. 남은 것은 체크된 채로 보인다 (#1345).
   *
   * @param {Array<{ kind: string, id: string, raw?: object }>} picked kind 는 서버의 종류
   *   (generation · conversation · chat · pipelineRun · sequenceRun), raw 는 원본(콘텐츠 건수를 세는 데 쓴다)
   */
  const removeMany = async (picked) => {
    const list = (picked || []).filter((p) => p && p.kind && p.id);
    if (list.length === 0) return false;
    const of = (...kinds) => list.filter((p) => kinds.includes(p.kind));
    const jobs = of('generation');
    const convs = of('conversation', 'chat');
    const runs = of('pipelineRun', 'sequenceRun');
    const contentCount = jobs.reduce((n, p) => n + (p.raw?.resultImages?.length || 0) + (p.raw?.resultVideos?.length || 0) + (p.raw?.resultAudios?.length || 0), 0);
    const withContent = !!preferences.deleteContentWithHistory && contentCount > 0;
    const parts = [jobs.length && `작업 ${jobs.length}개`, convs.length && `대화 ${convs.length}개`, runs.length && `실행 기록 ${runs.length}개`].filter(Boolean);
    const onlyJobs = convs.length === 0 && runs.length === 0;
    const ok = await confirmInView(onlyJobs
      ? (withContent
        ? { title: `${jobs.length}개 작업과 콘텐츠를 함께 삭제하시겠습니까?`, description: `연관된 ${contentCount}개의 콘텐츠(이미지/동영상/오디오)도 같이 삭제됩니다.`, danger: true, confirmLabel: '모두 삭제' }
        : { title: `${jobs.length}개 작업 히스토리를 삭제하시겠습니까?`, description: '생성된 콘텐츠는 보존됩니다.', confirmLabel: '삭제' })
      : {
          title: `${parts.join(' · ')}를 삭제하시겠습니까?`,
          description: [
            withContent ? `작업에 연관된 ${contentCount}개의 콘텐츠(이미지/동영상/오디오)도 같이 삭제됩니다.` : (jobs.length ? '생성된 콘텐츠는 보존됩니다.' : ''),
            convs.length ? '대화에서 저장한 텍스트는 보존됩니다.' : '',
            of('sequenceRun').length ? '작업 절차 실행은 그 단계의 작업 기록도 함께 지워집니다 (만든 콘텐츠는 남습니다).' : '',
            withContent ? '' : '되돌릴 수 없습니다.', // 콘텐츠까지 지울 때는 확인창이 같은 경고를 붙인다
          ].filter(Boolean).join(' '),
          danger: withContent,
          confirmLabel: withContent ? '모두 삭제' : '삭제',
        }
    );
    if (!ok) return false;
    // 콘텐츠까지 지우는 것은 **확인창에서 센 작업에만** 건다. 고를 때 결과가 없던 작업(대기 중 등)은 콘텐츠를 남기고
    // 지운다 — 확인창이 떠 있는 사이 결과가 생겨도, 세지 않은 콘텐츠를 지우지 않는다
    const hasContent = (p) => p.kind === 'generation' && ((p.raw?.resultImages?.length || 0) + (p.raw?.resultVideos?.length || 0) + (p.raw?.resultAudios?.length || 0)) > 0;
    const asItems = (group) => group.map((p) => ({ kind: p.kind, id: p.id }));
    const groups = withContent
      ? [{ items: asItems(list.filter(hasContent)), deleteContent: true }, { items: asItems(list.filter((p) => !hasContent(p))), deleteContent: false }]
      : [{ items: asItems(list), deleteContent: false }];
    try {
      let deleted = 0; let skipped = 0;
      for (const group of groups.filter((g) => g.items.length)) {
        const totals = await bulkDeleteMutation.mutateAsync(group);
        deleted += totals?.deleted || 0; skipped += totals?.skipped || 0;
      }
      return skipped === 0 && deleted >= list.length;
    } catch (error) {
      // 알림은 onError 가 띄웠다 — 무엇이 남았는지 사람이 먼저 본다
      return false;
    }
  };

  return {
    retry,
    cancel,
    remove,
    removeMany,
    removeConversation,
    saveMemo,
    isSavingMemo: memoMutation.isPending,
    preferences,
    isPending: retryMutation.isPending || cancelMutation.isPending || deleteMutation.isPending || bulkDeleteMutation.isPending || convDeleteMutation.isPending,
  };
}

export default useJobActions;
