import React from 'react';
import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '../components/common/ConfirmDialog';

// 페이지 렌더 스모크 (#902). 유닛 테스트는 순수 로직만 보기 때문에 "state 선언보다 위에서 참조"
// 같은 렌더 시 ReferenceError 를 못 잡았고, 그게 알파에서 두 번(#900 #902) 빈 화면으로 나타났다.
// 실제 데이터 모양으로 한 번 그려 보고, 선택 모드까지 켜 본다.

vi.mock('../services/api', () => {
  const job = {
    _id: 'job-1', status: 'completed', createdAt: '2026-08-30T10:00:00.000Z', actualTime: 22000, memo: '테스트 메모',
    workboardId: { _id: 'wb-1', name: 'Text to Image - Z-Image' },
    inputData: { prompt: 'a cat', aiModel: 'Z-Image\\z_image_turbo_bf16.safetensors', imageSize: '1216x832', tags: [] },
    resultImages: [{ _id: 'img-1', url: '/api/files/generated/a.png', metadata: { width: 1216, height: 832 } }],
    resultVideos: [], resultAudios: [],
  };
  const conv = { _id: 'conv-1', status: 'completed', createdAt: '2026-08-30T09:00:00.000Z', model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }], workboardId: { _id: 'wb-2', name: 'GPT' } };
  return {
    jobAPI: { getById: vi.fn(), bulkDelete: vi.fn(), delete: vi.fn(), retry: vi.fn(), cancel: vi.fn(), updateMemo: vi.fn() },
    // 통합 목록 (#1348) — 서버가 한 목록으로 준다. 실패한 영상 작업은 결과물이 없어도 영상이다
    historyAPI: {
      list: vi.fn(async (params) => {
        const all = [
          { kind: 'generation', mediaType: 'image', occurredAt: job.createdAt, item: job },
          { kind: 'conversation', mediaType: 'text', occurredAt: conv.createdAt, item: conv },
          { kind: 'generation', mediaType: 'video', occurredAt: '2026-08-30T08:00:00.000Z', item: { _id: 'job-2', status: 'failed', createdAt: '2026-08-30T08:00:00.000Z', workboardId: { _id: 'wb-3', name: '영상 판' }, inputData: { prompt: 'v', tags: [] }, resultImages: [], resultVideos: [], resultAudios: [] } },
          { kind: 'sequenceRun', mediaType: 'pipeline', occurredAt: '2026-08-30T07:00:00.000Z', item: { _id: 'seq-1', status: 'completed', sequenceName: '표지 만들기', createdAt: '2026-08-30T07:00:00.000Z', initialPrompt: '봄', stepStatuses: ['completed', 'skipped'], stepTotal: 2, stepDone: 2, progress: 100, targetProjectName: '' } },
          { kind: 'somethingNew', mediaType: 'image', occurredAt: '2026-08-30T06:00:00.000Z', item: { _id: 'x-1', status: 'completed' } },
        ];
        const items = all.filter((e) => !params.type || e.mediaType === params.type);
        return { data: { success: true, data: { items, hasMore: false, nextBefore: null } } };
      }),
      counts: vi.fn().mockResolvedValue({ data: { success: true, data: { counts: { all: 41, image: 30, video: 7, audio: 0, text: 4, pipeline: 0 } } } }),
      bulkDelete: vi.fn(async (items) => ({ data: { success: true, data: { deleted: items.length, skipped: 0, results: items.map((i) => ({ ...i, status: 'deleted' })) } } })),
    },
    conversationAPI: { delete: vi.fn() },
    promptDataAPI: { create: vi.fn() },
    userAPI: { getProfile: vi.fn().mockResolvedValue({ data: { user: { preferences: {} } } }) },
    workboardAPI: { getById: vi.fn() },
    tagAPI: { getAll: vi.fn().mockResolvedValue({ data: { tags: [] } }) },
    default: {},
  };
});
vi.mock('../config', () => ({ default: { monitoring: { recentJobsInterval: false }, version: { major: 4, minor: 0 } } }));

import JobHistory from './JobHistory';

let lastClient;
function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  lastClient = qc;
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <MemoryRouter initialEntries={['/jobs']}>
          <JobHistory />
        </MemoryRouter>
      </ConfirmProvider>
    </QueryClientProvider>
  );
}

describe('JobHistory 페이지 렌더 스모크 (#902)', () => {
  test('통합 목록 (#1348): 한 번의 요청으로 받고, 탭의 수는 서버가 준 건수다', async () => {
    const { historyAPI } = await import('../services/api');
    historyAPI.list.mockClear();
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    expect(historyAPI.list).toHaveBeenCalledTimes(1);
    expect(historyAPI.list).toHaveBeenCalledWith({ limit: 20 });
    // 받아 온 것은 3건인데 탭에는 실제 건수가 보인다
    expect(await screen.findByText('41')).toBeInTheDocument();
    expect(screen.getByText('30')).toBeInTheDocument();
    // 실패한 영상 작업도, 작업 절차 실행도 그려진다 (#1348 결정 2)
    expect(screen.getByText('영상 판')).toBeInTheDocument();
    expect(screen.getByText('표지 만들기')).toBeInTheDocument();
    // 작업 절차 실행은 프로젝트가 없어도 상세로 갈 수 있다
    const seqRow = screen.getByText('표지 만들기').closest('.MuiPaper-root');
    expect(seqRow.textContent).toContain('상세');
  });

  test('통합 목록 (#1348): 탭을 바꾸면 서버에 그 종류를 묻는다', async () => {
    const { historyAPI } = await import('../services/api');
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    historyAPI.list.mockClear();
    fireEvent.click(screen.getByRole('tab', { name: /영상/ }));
    await waitFor(() => expect(historyAPI.list).toHaveBeenCalledWith({ limit: 20, type: 'video' }));
    await waitFor(() => expect(screen.queryByText('Text to Image - Z-Image')).not.toBeInTheDocument());
    expect(screen.getByText('영상 판')).toBeInTheDocument();
  });

  test('작업·대화가 그려지고, 메모·소요 시간이 보인다', async () => {
    renderPage();
    expect(await screen.findByText('Text to Image - Z-Image')).toBeInTheDocument();
    expect(screen.getByText('테스트 메모')).toBeInTheDocument();
    expect(screen.getByText(/22초/)).toBeInTheDocument();
    expect(screen.getByText('GPT')).toBeInTheDocument();
  });

  test('통합 목록 (#1348): 실패한 영상 작업은 결과물이 없어도 영상 줄이고, 화면이 모르는 종류는 그리지 않는다', async () => {
    renderPage();
    const failed = await screen.findByText('영상 판');
    // 줄의 종류 표시는 서버가 준 종류다
    const row = failed.closest('.MuiPaper-root');
    expect(row).not.toBeNull();
    expect(row.textContent).toContain('영상');
    // 결과물이 없으므로 <video> 를 그리지 않는다 (이미지 주소를 영상에 넣지 않는다)
    expect(row.querySelector('video')).toBeNull();
    // 목록에는 다섯이 왔다 — 화면이 모르는 종류 하나는 그리지 않고, 실행(파이프라인 · 작업 절차)은 고를 수 없다
    expect(screen.queryAllByRole('checkbox', { hidden: true }).length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '선택' }));
    // 줄마다 체크박스 하나 (맨 위의 '전체 선택'은 뺀다)
    const boxes = screen.getAllByLabelText(/ 선택$/).filter((el) => el.getAttribute('aria-label') !== '전체 선택');
    expect(boxes.map((el) => el.getAttribute('aria-label')).sort()).toEqual(['GPT 선택', 'Text to Image - Z-Image 선택', '영상 판 선택', '표지 만들기 선택'].sort());
    // 끝난 실행도 고를 수 있다 (#1378)
    expect(boxes.filter((el) => !el.disabled).length).toBe(4);
    expect(screen.getByLabelText('표지 만들기 선택')).not.toBeDisabled();
  });

  test('통합 목록 (#1348): 탭을 바꿔 새 목록을 기다리는 동안에는 목록을 누를 수 없고, 고르기도 열리지 않는다', async () => {
    const { historyAPI } = await import('../services/api');
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    // 영상 탭의 응답을 붙잡아 둔다
    let release;
    historyAPI.list.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ data: { success: true, data: { items: [], hasMore: false, nextBefore: null } } }); }));
    fireEvent.click(screen.getByRole('tab', { name: /영상/ }));
    // 앞의 목록이 아직 보이지만 막혀 있다
    const stale = await screen.findByText('Text to Image - Z-Image');
    const feed = stale.closest('[aria-busy]');
    expect(feed.getAttribute('aria-busy')).toBe('true');
    expect(feed.hasAttribute('inert')).toBe(true);
    expect(screen.getByRole('button', { name: '선택' })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByText('Text to Image - Z-Image')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '선택' })).not.toBeDisabled());
  });

  test('통합 목록 (#1348): 불러오지 못하면 "기록 없음"이 아니라 못 불러왔다고 알린다', async () => {
    const { historyAPI } = await import('../services/api');
    historyAPI.list.mockRejectedValueOnce(Object.assign(new Error('bad'), { response: { status: 400 } }));
    renderPage();
    expect(await screen.findByText(/불러오지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByText('아직 작업 기록이 없습니다.')).not.toBeInTheDocument();
  });

  // 지금 접근할 수 없는 판은 식별자만 붙어 온다 (#1437) — 지워진 판과 섞어 종류 이름으로 뭉개지 않는다
  test('식별자만 붙어 온 판의 줄은 "접근할 수 없는 작업판"으로 적고, 그 판의 대화에는 이어가기가 없다', async () => {
    const { historyAPI } = await import('../services/api');
    const at = (hour) => `2026-08-30T${hour}:00:00.000Z`;
    const media = { inputData: { prompt: 'p', tags: [] }, resultImages: [], resultVideos: [], resultAudios: [] };
    const talk = { status: 'completed', model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }] };
    historyAPI.list.mockImplementationOnce(async () => ({ data: { success: true, data: { hasMore: false, nextBefore: null, items: [
      { kind: 'generation', mediaType: 'image', occurredAt: at('10'), item: { _id: 'job-w', status: 'completed', createdAt: at('10'), workboardId: { _id: 'wb-9' }, ...media } },
      { kind: 'conversation', mediaType: 'text', occurredAt: at('09'), item: { _id: 'conv-w', createdAt: at('09'), workboardId: { _id: 'wb-8' }, ...talk } },
      // 지워진 판 — 예전처럼 종류 이름이다
      { kind: 'generation', mediaType: 'video', occurredAt: at('08'), item: { _id: 'job-gone', status: 'failed', createdAt: at('08'), workboardId: null, ...media } },
      { kind: 'conversation', mediaType: 'text', occurredAt: at('07'), item: { _id: 'conv-gone', createdAt: at('07'), workboardId: null, ...talk } },
      // 표시가 실린 판의 대화 — 이어가기가 있다
      { kind: 'conversation', mediaType: 'text', occurredAt: at('06'), item: { _id: 'conv-ok', createdAt: at('06'), workboardId: { _id: 'wb-2', name: 'GPT' }, ...talk } },
    ] } } }));
    renderPage();
    expect(await screen.findAllByText('접근할 수 없는 작업판')).toHaveLength(2);
    expect(screen.getByText('영상 생성')).toBeInTheDocument();
    expect(screen.getByText('텍스트 생성')).toBeInTheDocument();
    expect(screen.getByText('GPT')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '이어가기' })).toHaveLength(1);
    expect(screen.getByText('GPT').closest('.MuiPaper-root').textContent).toContain('이어가기');
  });

  // 채팅 화면의 대화도 같은 기준이다 (#1444, #1441 의 5번) — 이어가기는 지금 이어 갈 수 있는 대화에만 있다.
  // 대화 상대 판에 접근할 수 없거나 판이 지워졌으면 서버가 새 메시지를 받지 않는다. 그 대화는 "전문 보기"로 연다
  test('채팅 줄의 이어가기는 대화 상대 판의 표시가 실린 대화에만 있고, 누르면 그 대화의 채팅 화면으로 간다', async () => {
    const { historyAPI } = await import('../services/api');
    const at = (hour) => `2026-08-30T${hour}:00:00.000Z`;
    const chat = (id, title, workboardId, hour) => ({ kind: 'chat', mediaType: 'text', occurredAt: at(hour), item: {
      _id: id, kind: 'chat', title, status: 'completed', createdAt: at(hour), model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }], workboardId,
    } });
    historyAPI.list.mockImplementationOnce(async () => ({ data: { success: true, data: { hasMore: false, nextBefore: null, items: [
      chat('chat-ok', '이어 갈 수 있는 채팅', { _id: 'wb-2', name: 'GPT' }, '10'),
      chat('chat-withheld', '판에 접근할 수 없는 채팅', { _id: 'wb-8' }, '09'),
      chat('chat-gone', '판이 지워진 채팅', null, '08'),
    ] } } }));
    const ChatProbe = () => <div>채팅 화면 {useParams().id}</div>;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={['/jobs']}>
            <Routes>
              <Route path="/jobs" element={<JobHistory />} />
              <Route path="/chat/:id" element={<ChatProbe />} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    const rowOf = async (title) => (await screen.findByText(title)).closest('.MuiPaper-root');
    const ok = await rowOf('이어 갈 수 있는 채팅');
    const withheld = await rowOf('판에 접근할 수 없는 채팅');
    const gone = await rowOf('판이 지워진 채팅');
    expect(ok.textContent).toContain('이어가기');
    expect(withheld.textContent).not.toContain('이어가기');
    expect(gone.textContent).not.toContain('이어가기');
    // 세 대화 모두 열어 볼 수는 있다
    for (const row of [ok, withheld, gone]) expect(row.textContent).toContain('전문 보기');
    expect(screen.getAllByRole('button', { name: '이어가기' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '이어가기' }));
    expect(await screen.findByText('채팅 화면 chat-ok')).toBeInTheDocument();
  });

  test('대화 행에 삭제 버튼이 있다 (#1188)', async () => {
    renderPage();
    await screen.findByText('GPT');
    expect(screen.getByRole('button', { name: '대화 삭제' })).toBeInTheDocument();
  });

  test('선택 모드: 미디어 작업과 대화를 체크할 수 있고, 선택 삭제 버튼에 개수', async () => {
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    fireEvent.click(screen.getByRole('button', { name: '선택' }));
    const cb = screen.getByLabelText('Text to Image - Z-Image 선택');
    expect(cb).not.toBeDisabled();
    const convCb = screen.getByLabelText('GPT 선택');
    expect(convCb).not.toBeDisabled();                                  // 대화도 선택 가능 (#1188)
    expect(screen.queryByRole('button', { name: '대화 삭제' })).not.toBeInTheDocument();   // 선택 모드에선 행 삭제 숨김
    fireEvent.click(cb);
    expect(screen.getByRole('button', { name: /선택 삭제 \(1\)/ })).toBeInTheDocument();
    fireEvent.click(convCb);
    expect(screen.getByRole('button', { name: /선택 삭제 \(2\)/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('전체 선택')).not.toBeInTheDocument());
  });

  // 대화 한 줄의 삭제 (#1390) — 종류를 함께 보낸다. 대화 삭제 API(id 만 받는다)는 쓰지 않는다
  describe('대화 줄 삭제 — 나가는 요청', () => {
    const clickRowDelete = async (rowText = 'GPT') => {
      renderPage();
      await screen.findByText(rowText);
      fireEvent.click(screen.getByRole('button', { name: '대화 삭제' }));
      return screen.findByRole('dialog');
    };
    const button = (dialog, label) => [...dialog.querySelectorAll('button')].find((b) => label.test(b.textContent));

    test('그 줄의 종류와 id 로 일괄 삭제 API 에 보낸다 — 대화 삭제 API 로는 보내지 않는다', async () => {
      const { historyAPI, conversationAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear(); conversationAPI.delete.mockClear();
      const dialog = await clickRowDelete();
      expect(dialog.textContent).toMatch(/대화 1개/);
      fireEvent.click(button(dialog, /삭제/));
      await waitFor(() => expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1));
      expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'conversation', id: 'conv-1' }], false);
      expect(conversationAPI.delete).not.toHaveBeenCalled();
    });

    test('채팅 줄이면 chat 으로 보낸다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      historyAPI.list.mockResolvedValueOnce({ data: { success: true, data: { hasMore: false, nextBefore: null, items: [
        { kind: 'chat', mediaType: 'text', occurredAt: '2026-08-30T09:00:00.000Z', item: { _id: 'chat-1', kind: 'chat', title: '내 채팅', status: 'completed', createdAt: '2026-08-30T09:00:00.000Z', model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }], workboardId: { _id: 'wb-2', name: 'GPT' } } },
      ] } } });
      const dialog = await clickRowDelete('내 채팅');
      fireEvent.click(button(dialog, /삭제/));
      await waitFor(() => expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1));
      expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'chat', id: 'chat-1' }], false);
    });

    test('확인창을 취소하면 아무것도 보내지 않는다', async () => {
      const { historyAPI, conversationAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear(); conversationAPI.delete.mockClear();
      const dialog = await clickRowDelete();
      fireEvent.click(button(dialog, /취소/));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
      expect(conversationAPI.delete).not.toHaveBeenCalled();
    });

    test('확인창이 떠 있는 사이 목록 불러오기가 실패하면 보내지 않는다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const dialog = await clickRowDelete();
      historyAPI.list.mockRejectedValueOnce(Object.assign(new Error('down'), { response: { status: 500 } }));
      await lastClient.refetchQueries({ queryKey: ['history', 'list'] });
      await screen.findByText(/불러오지 못했습니다/);
      fireEvent.click(button(dialog, /삭제/));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
      expect((await import('../services/api')).conversationAPI.delete).not.toHaveBeenCalled();
    });

    test('확인창이 떠 있는 사이 같은 id 가 채팅으로 바뀌어 다시 불러와져도, 확인한 종류(대화)로만 보낸다', async () => {
      const { historyAPI, conversationAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear(); conversationAPI.delete.mockClear();
      const dialog = await clickRowDelete();
      // 성공한 재조회 — 같은 id 가 이제 채팅이다 (복원)
      historyAPI.list.mockResolvedValueOnce({ data: { success: true, data: { hasMore: false, nextBefore: null, items: [
        { kind: 'chat', mediaType: 'text', occurredAt: '2026-08-30T09:00:00.000Z', item: { _id: 'conv-1', kind: 'chat', title: '복원된 채팅', status: 'completed', createdAt: '2026-08-30T09:00:00.000Z', model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }], workboardId: { _id: 'wb-2', name: 'GPT' } } },
      ] } } });
      await lastClient.refetchQueries({ queryKey: ['history', 'list'] });
      await screen.findByText('복원된 채팅');
      fireEvent.click(button(dialog, /삭제/));
      await waitFor(() => expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1));
      // 서버는 종류가 어긋난 요청을 지우지 않는다 (historyDeletion 테스트) — 화면은 확인한 것 그대로 보낸다
      expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'conversation', id: 'conv-1' }], false);
      expect(conversationAPI.delete).not.toHaveBeenCalled();
    });
  });

  // 화면을 눌러 실제로 나가는 삭제 요청을 본다 (#1388) — 고른 것의 종류와 id 만 나가야 한다
  describe('선택 삭제 — 나가는 요청', () => {
    const openConfirm = async (...labels) => {
      renderPage();
      await screen.findByText('Text to Image - Z-Image');
      fireEvent.click(screen.getByRole('button', { name: '선택' }));
      for (const label of labels) fireEvent.click(screen.getByLabelText(label));
      fireEvent.click(screen.getByRole('button', { name: /선택 삭제/ }));
      return screen.findByRole('dialog');
    };
    const confirmButton = (dialog) => [...dialog.querySelectorAll('button')].find((b) => /삭제/.test(b.textContent));

    test('하나만 고르면 그 하나의 종류와 id 만 보낸다 — 다른 종류 · 고르지 않은 것은 없다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const dialog = await openConfirm('표지 만들기 선택');
      fireEvent.click(confirmButton(dialog));
      await waitFor(() => expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1));
      expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'sequenceRun', id: 'seq-1' }], false);
    });

    test('종류를 섞어 고르면 각자의 종류로 보낸다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const dialog = await openConfirm('Text to Image - Z-Image 선택', 'GPT 선택');
      fireEvent.click(confirmButton(dialog));
      await waitFor(() => expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1));
      expect(historyAPI.bulkDelete.mock.calls[0][0]).toEqual([{ kind: 'generation', id: 'job-1' }, { kind: 'conversation', id: 'conv-1' }]);
    });

    test('다른 종류의 같은 id 가 한 화면에 있어도, 체크한 것만 보낸다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const twin = (kind, mediaType, item) => ({ kind, mediaType, occurredAt: '2026-08-30T10:00:00.000Z', item });
      historyAPI.list.mockResolvedValueOnce({ data: { success: true, data: { hasMore: false, nextBefore: null, items: [
        twin('generation', 'image', { _id: 'same-id', status: 'completed', createdAt: '2026-08-30T10:00:00.000Z', workboardId: { _id: 'wb-1', name: 'Text to Image - Z-Image' }, inputData: { prompt: 'a', tags: [] }, resultImages: [], resultVideos: [], resultAudios: [] }),
        twin('conversation', 'text', { _id: 'same-id', status: 'completed', createdAt: '2026-08-30T10:00:00.000Z', model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }], workboardId: { _id: 'wb-2', name: 'GPT' } }),
        twin('sequenceRun', 'pipeline', { _id: 'same-id', status: 'running', sequenceName: '표지 만들기', createdAt: '2026-08-30T10:00:00.000Z', initialPrompt: '봄', stepStatuses: ['running'], stepTotal: 1, stepDone: 0, progress: 0, targetProjectName: '' }),
      ] } } });
      const dialog = await openConfirm('GPT 선택');
      expect(screen.getByLabelText('표지 만들기 선택')).toBeDisabled(); // 진행 중인 실행 — 고를 수 없다
      fireEvent.click(confirmButton(dialog));
      await waitFor(() => expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1));
      expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'conversation', id: 'same-id' }], false);
    });

    test('확인창을 연 뒤 목록 불러오기가 실패하면, 확인을 눌러도 보내지 않는다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const dialog = await openConfirm('GPT 선택');
      historyAPI.list.mockRejectedValueOnce(Object.assign(new Error('down'), { response: { status: 500 } }));
      await lastClient.refetchQueries({ queryKey: ['history', 'list'] });
      await screen.findByText(/불러오지 못했습니다/);
      fireEvent.click(confirmButton(dialog));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
    });

    test('확인창이 떠 있는 사이 목록이 실패했다가 다시 불러와져도, 앞의 확인으로는 보내지 않는다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const dialog = await openConfirm('GPT 선택');
      historyAPI.list.mockRejectedValueOnce(Object.assign(new Error('down'), { response: { status: 500 } }));
      await lastClient.refetchQueries({ queryKey: ['history', 'list'] });
      await screen.findByText(/불러오지 못했습니다/);
      await lastClient.refetchQueries({ queryKey: ['history', 'list'] }); // 다시 성공
      await waitFor(() => expect(screen.queryByText(/불러오지 못했습니다/)).not.toBeInTheDocument());
      fireEvent.click(confirmButton(dialog));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
    });

    test('확인창을 취소하면 아무것도 보내지 않는다', async () => {
      const { historyAPI } = await import('../services/api');
      historyAPI.bulkDelete.mockClear();
      const dialog = await openConfirm('GPT 선택');
      fireEvent.click([...dialog.querySelectorAll('button')].find((b) => /취소/.test(b.textContent)));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
    });
  });
});
