import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Box,
  Paper,
  Typography,
  Button,
  Stack,
  LinearProgress,
  CircularProgress,
  TextField,
  InputAdornment,
  IconButton,
  Menu,
  MenuItem,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  ToggleButtonGroup,
  ToggleButton,
  Tooltip,
  Checkbox,
} from '@mui/material';
import {
  Search,
  PlayArrow,
  SwapHoriz,
  Refresh,
  ArrowForward,
  MoreVert,
  Info,
  Save,
  Delete,
  AccountTree,
  Subject,
  MusicNote,
  CheckCircle,
  Close,
  ViewList,
  GridView,
  RestartAlt,
  StopCircle,
  EditNote,
  Notes,
  CheckBox as CheckBoxIcon,
} from '@mui/icons-material';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  jobAPI,
  historyAPI,
  workboardAPI,
  promptDataAPI,
  userAPI,
} from '../services/api';
import config from '../config';
import ImageViewerDialog from '../components/common/ImageViewerDialog';
import VideoViewerDialog from '../components/common/VideoViewerDialog';
import AudioViewerDialog from '../components/common/AudioViewerDialog';
import WorkboardSelectDialog from '../components/common/WorkboardSelectDialog';
import { SavePromptDialog, JobDetailDialog } from '../components/common/JobHistoryPanel';
import { ToneChip, TagChip } from '../components/common/WorkboardCatalog';
import PageHeader from '../components/common/PageHeader';
import SegmentTabs from '../components/common/SegmentTabs';
import EmptyState from '../components/common/EmptyState';
import { MONO } from '../theme';
import { relativeTime } from '../utils/relativeTime';
import { formatDuration } from '../utils/formatDuration';   // #879
import { attachedBoardName, attachedBoardShown } from '../utils/workboardResponseText';
import JobMemoDialog from '../components/common/JobMemoDialog';   // #879
import { buildHistorySubtitle, canContinueHistoryItem, MEDIA_ITEM_TYPES } from '../utils/historyItems';
import { isSelectable, selectableIds, selectionKey, pickSelected, toggleId, toggleAll, pruneSelection } from '../utils/historySelection';   // #902
import {
  HISTORY_SEARCH_DELAY_MS, HISTORY_QUERY_MAX, segmentOf, historyListParams, historyCountParams, nextBeforeOf, collectEntries, pollIntervalFor,
} from '../utils/historyFeed';
import {
  buildWorkboardPickerContinue,
  storeContinueJobData,
} from '../utils/continueJob';
import { useJobActions } from '../hooks/useJobActions';
import { useContinueJob } from '../hooks/useContinueJob';

const TYPE_LABEL = { pipeline: '파이프라인', image: '이미지', video: '영상', audio: '오디오', text: '텍스트' };

// ---- 상태 매핑 ----------------------------------------------------------
function mapStatus(s) {
  switch (s) {
    case 'completed': return 'done';
    case 'processing':
    case 'running': return 'running';
    case 'failed': return 'error';
    case 'pending': return 'queued';
    case 'cancelled': return 'cancelled';
    default: return 'done';
  }
}
const STATUS_CFG = {
  done: { tone: 'success', label: '완료' },
  running: { tone: 'info', label: '실행 중' },
  error: { tone: 'error', label: '실패' },
  queued: { tone: 'neutral', label: '대기' },
  cancelled: { tone: 'neutral', label: '취소' },
};
function StatusChip({ status }) {
  const cfg = STATUS_CFG[status] || STATUS_CFG.done;
  return <ToneChip tone={cfg.tone} label={cfg.label} />;
}

// ---- 필드 추출 ----------------------------------------------------------
function extractModel(aiModel) {
  if (typeof aiModel === 'object' && aiModel?.key) {
    return aiModel.key === 'UserSelected'
      ? aiModel.value?.split(/[/\\]/).pop() || 'UserSelected'
      : aiModel.key;
  }
  return aiModel || '';
}
function extractSize(job) {
  const sz = job.inputData?.imageSize;
  if (typeof sz === 'object' && sz?.key) return sz.key;
  if (sz) return sz;
  const first = job.resultImages?.[0]?.metadata || job.resultVideos?.[0]?.metadata;
  if (first?.width && first?.height) return `${first.width}×${first.height}`;
  return '';
}
function projectFromTags(tags = []) {
  const t = tags.find((x) => typeof x === 'object' && x.name);
  return t?.name || '';
}

// ---- 정규화 -------------------------------------------------------------
function jobToItem(job, mediaType) {
  // 오디오 (#805) — 썸네일이 없어 type 을 따로 둔다
  const isAudio = (job.resultAudios?.length || 0) > 0;
  const isVideo = (job.resultVideos?.length || 0) > 0;
  // 종류는 서버가 정한 것(작업판의 출력 종류)을 쓴다 — 결과물로 보면 실패한 영상 작업이 이미지가 된다 (#1348)
  const type = mediaType || (isAudio ? 'audio' : isVideo ? 'video' : 'image');
  const results = isAudio ? job.resultAudios : isVideo ? job.resultVideos : job.resultImages;
  return {
    id: job._id,
    kind: 'job',
    type,
    time: new Date(job.createdAt),
    title: attachedBoardName(job.workboardId, type === 'audio' ? '오디오 생성' : type === 'video' ? '영상 생성' : '이미지 생성'),
    projectName: projectFromTags(job.inputData?.tags),
    model: extractModel(job.inputData?.aiModel),
    res: extractSize(job),
    count: results?.length || 0,
    duration: (isVideo || isAudio) ? results?.[0]?.metadata?.duration : null,
    status: mapStatus(job.status),
    memo: job.memo || '',                 // #879 사용자 메모
    elapsedMs: job.actualTime || null,    // #879 소요 시간 (완료/실패 후에만 값이 있다)
    thumb: isAudio ? null : (results?.[0]?.url || null),   // 오디오는 썸네일이 없다
    videoThumb: isVideo ? (results?.[0]?.thumbnailUrl || null) : null, // #672 동영상 첫프레임 썸네일
    results: results || [],
    isVideo,
    isAudio,
    raw: job,
  };
}
function convToItem(conv) {
  const lastA = [...(conv.messages || [])].reverse().find((m) => m.role === 'assistant');
  return {
    id: conv._id,
    kind: 'conv',
    type: 'text',
    time: new Date(conv.createdAt),
    // 채팅 화면의 대화(#1288)는 대화 제목으로 보인다
    title: (conv.kind === 'chat' && conv.title) || attachedBoardName(conv.workboardId, '텍스트 생성'),
    isChat: conv.kind === 'chat',
    projectName: '',
    model: conv.model || '',
    tokens: conv.usage?.totalTokens,
    preview: lastA?.content || '',
    status: mapStatus(conv.status),
    // 이어가기에 쓸 판 — 표시가 실린 판만이다. 지금 접근할 수 없는 판은 식별자만 붙어 오고, 그 판으로는 잇지 못한다 (#1437).
    // 채팅 화면의 대화도 같다 (#1444): 이어가기는 채팅 화면으로 가지만, 대화 상대 판을 쓸 수 없으면 서버가 새 메시지를 받지 않는다.
    // 판에 접근할 수 없거나 판이 지워진 대화는 "전문 보기"로 연다
    workboardId: (attachedBoardShown(conv.workboardId) && conv.workboardId?._id) || null,
    raw: conv,
  };
}
function runToItem(run) {
  return {
    id: run._id,
    kind: 'run',
    type: 'pipeline',
    time: new Date(run.createdAt),
    title: run.pipelineName,
    projectName: run.projectName,
    projectId: run.projectId,
    stepStatuses: run.stepStatuses || [],
    progress: run.progress,
    input: run.initialPrompt,
    status: mapStatus(run.status),
    raw: run,
  };
}

/** 작업 절차 실행 — 파이프라인 실행과 같은 줄 모양으로 (#1348) */
function sequenceRunToItem(run) {
  return {
    id: run._id,
    kind: 'seqrun',
    type: 'pipeline',
    time: new Date(run.createdAt),
    title: run.sequenceName || '작업 절차',
    projectName: run.targetProjectName || '',
    stepStatuses: run.stepStatuses || [],
    progress: run.progress,
    input: run.initialPrompt,
    status: mapStatus(run.status),
    raw: run,
  };
}

/** 통합 목록의 항목을 화면 항목으로. 모르는 종류는 버린다. 목록에서의 시각은 서버가 정한 자리(채팅은 마지막으로 쓴 시각)다 */
function entryToItem(entry) {
  const item = entry.kind === 'generation' ? jobToItem(entry.item, entry.mediaType)
    : (entry.kind === 'conversation' || entry.kind === 'chat') ? convToItem(entry.item)
    : entry.kind === 'pipelineRun' ? runToItem(entry.item)
    : entry.kind === 'sequenceRun' ? sequenceRunToItem(entry.item)
    : null;
  if (!item) return null;
  if (entry.occurredAt) item.time = new Date(entry.occurredAt);
  item.historyKind = entry.kind; // 서버의 종류 — 일괄 삭제 때 그대로 보낸다 (#1378)
  return item;
}

// ---- 좌측 비주얼 --------------------------------------------------------
function RowVisual({ item }) {
  const size = 56;
  if (MEDIA_ITEM_TYPES.includes(item.type)) {
    return (
      <Box sx={{ position: 'relative', width: size, height: size, flex: '0 0 auto' }}>
        <Box
          sx={{
            width: size, height: size, borderRadius: 2, overflow: 'hidden',
            bgcolor: 'grey.100', display: 'grid', placeItems: 'center',
          }}
        >
          {item.isAudio ? (
            // 오디오는 썸네일이 없다 (#805) — 음표로 표시하고 클릭 시 재생 다이얼로그
            <MusicNote fontSize="small" sx={{ color: 'grey.500' }} />
          ) : item.isVideo && item.videoThumb ? (
            // 동영상 썸네일(첫 프레임 jpg) 우선 — 빠름 (#672)
            <Box component="img" src={item.videoThumb} alt="" loading="lazy"
              sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : item.thumb ? (
            // 썸네일 없으면: 동영상은 <video> 첫 프레임 fallback (#669), 이미지는 <img>
            item.isVideo ? (
              <Box component="video" src={`${item.thumb}#t=0.1`} muted playsInline preload="metadata"
                sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            ) : (
              <Box component="img" src={item.thumb} alt="" loading="lazy"
                sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            )
          ) : (
            <Subject fontSize="small" sx={{ color: 'grey.500' }} />
          )}
        </Box>
        {item.isVideo && (
          <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'common.white', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.5))' }}>
            <PlayArrow />
          </Box>
        )}
        {item.type === 'image' && item.count > 1 && (
          <Box sx={{ position: 'absolute', bottom: 3, right: 3, fontSize: 9, fontFamily: MONO, color: 'common.white', bgcolor: 'rgba(0,0,0,0.55)', px: 0.5, borderRadius: 0.5 }}>
            ×{item.count}
          </Box>
        )}
        {item.isVideo && item.duration != null && (
          <Box sx={{ position: 'absolute', bottom: 3, right: 3, fontSize: 9, fontFamily: MONO, color: 'common.white', bgcolor: 'rgba(0,0,0,0.55)', px: 0.5, borderRadius: 0.5 }}>
            {Math.round(item.duration)}초
          </Box>
        )}
      </Box>
    );
  }
  const icon = item.type === 'pipeline' ? <AccountTree /> : <Subject />;
  return (
    <Box sx={{
      width: size, height: size, borderRadius: 2, flex: '0 0 auto',
      bgcolor: 'primary.light', // v2 토큰 틴트 (#562)
      color: 'primary.main', display: 'grid', placeItems: 'center',
    }}>
      {icon}
    </Box>
  );
}

const STEP_LABEL = { completed: '완료', skipped: '건너뜀', failed: '실패', running: '실행 중' };

// 단계 진행 dot. 예전에는 완료만 체크 아이콘이고 나머지는 전부 단계번호였는데,
// 실패 단계가 빨간 원 안의 숫자로 보여 "2건 실패" 인지 "2단계에서 실패" 인지 구분되지 않았다 (#730).
// 종료 상태(완료/실패)는 아이콘, 진행 전/중은 단계번호로 나누고 툴팁에 "N단계 · 상태" 를 붙인다.
function StepDots({ statuses }) {
  return (
    <Box sx={{ display: 'flex', gap: 0.5 }}>
      {statuses.slice(0, 10).map((s, j) => {
        const done = s === 'completed' || s === 'skipped';
        const failed = s === 'failed';
        const running = s === 'running';
        const tone = done ? 'success' : failed ? 'error' : running ? 'info' : null;
        return (
          <Tooltip key={j} title={`${j + 1}단계 · ${STEP_LABEL[s] || '대기'}`}>
            <Box sx={{
              width: 20, height: 20, borderRadius: '50%', display: 'grid', placeItems: 'center',
              fontSize: 9, fontWeight: 700, fontFamily: MONO,
              bgcolor: tone ? `${tone}.main` : 'grey.200',
              // contrastText 를 써야 다크에서도 대비가 맞는다 (common.white 고정은 다크 error 에서 2.9:1)
              color: tone ? `${tone}.contrastText` : 'text.secondary',
            }}>
              {done ? <CheckCircle sx={{ fontSize: 12 }} />
                : failed ? <Close sx={{ fontSize: 12 }} />
                : j + 1}
            </Box>
          </Tooltip>
        );
      })}
    </Box>
  );
}

// ---- 한 행 --------------------------------------------------------------
function HistoryRow({ item, onOpenMedia, onMenu, onMemo, onContinue, onCross, onTextContinue, onTextDetail, onTextDelete, onPipelineDetail, selectMode = false, selected = false, onToggleSelect }) {
  const subStr = buildHistorySubtitle(item);
  const selectable = selectMode && isSelectable(item);
  const clickable = MEDIA_ITEM_TYPES.includes(item.type);
  // 선택 모드에선 행 클릭이 선택 토글 (#902) — 미디어 열기는 체크박스 밖 더블클릭 대신 모드 해제 후
  const handleClick = selectable ? () => onToggleSelect(item) : (clickable && !selectMode ? () => onOpenMedia(item) : undefined);

  return (
    <Paper
      variant="outlined"
      onClick={handleClick}
      sx={{
        p: { xs: 2.5, sm: '12px 14px' },
        cursor: handleClick ? 'pointer' : 'default',
        transition: 'border-color 120ms, background 120ms',
        '&:hover': { borderColor: 'primary.main' },
        ...(selected ? { borderColor: 'primary.main', bgcolor: 'primary.light' } : {}),
        ...(selectMode && !selectable ? { opacity: 0.55 } : {}),
      }}
    >
      <Box sx={{ display: 'flex', gap: { xs: 2.5, sm: 3.5 }, alignItems: 'flex-start' }}>
        {selectMode && (
          <Checkbox
            size="small"
            checked={selected}
            disabled={!selectable}
            onChange={() => onToggleSelect(item)}
            onClick={(e) => e.stopPropagation()}
            inputProps={{ 'aria-label': `${item.title} 선택` }}
            sx={{ p: 0.5, mt: 1.5 }}
          />
        )}
        <RowVisual item={item} />

        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
              {item.title}
            </Typography>
            <TagChip label={TYPE_LABEL[item.type]} />
            <StatusChip status={item.status} />
          </Box>

          {subStr && (
            <Typography sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }} noWrap>
              {subStr}
            </Typography>
          )}

          {/* 사용자 메모 (#879) */}
          {item.memo && (
            <Typography sx={{ fontSize: 12.5, mt: 0.5, display: 'flex', alignItems: 'center', gap: 0.5 }} noWrap title={item.memo}>
              <Notes sx={{ fontSize: 14, color: 'text.secondary', flexShrink: 0 }} />
              {item.memo}
            </Typography>
          )}

          {/* 텍스트 미리보기 */}
          {item.type === 'text' && item.preview && (
            <Typography
              variant="body2"
              sx={{
                mt: 1, fontSize: 12, lineHeight: 1.55, color: 'text.secondary',
                display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                bgcolor: 'grey.100', borderRadius: 1.5, px: 2.5, py: 1.25,
              }}
            >
              {item.preview}
            </Typography>
          )}

          {/* 파이프라인 단계 dots + 진행률 */}
          {item.type === 'pipeline' && item.stepStatuses?.length > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
              <StepDots statuses={item.stepStatuses} />
              {item.status === 'running' && (
                <Box sx={{ width: 90 }}>
                  <LinearProgress variant="determinate" value={item.progress || 0} sx={{ height: 4, borderRadius: 2 }} />
                </Box>
              )}
            </Box>
          )}

          {/* 액션 */}
          <Box sx={{ display: 'flex', gap: 0.75, mt: 1.25, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
            {canContinueHistoryItem(item) && (
              <>
                <Button variant="outlined" startIcon={<Refresh />} onClick={() => onContinue(item.raw)}>
                  계속하기
                </Button>
                <Button variant="outlined" startIcon={<ArrowForward />} onClick={() => onCross(item.raw)}>
                  다른 작업
                </Button>
              </>
            )}
            {item.type === 'text' && item.workboardId && item.status !== 'error' && (
              <Button variant="outlined" startIcon={<PlayArrow />} onClick={() => onTextContinue(item)}>
                이어가기
              </Button>
            )}
          </Box>
        </Box>

        {/* 우측 메타 */}
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1, flex: '0 0 auto' }}
          onClick={(e) => e.stopPropagation()}>
          <Typography sx={{ fontSize: 11.5, color: 'text.secondary', fontFamily: MONO, whiteSpace: 'nowrap' }}>
            {relativeTime(item.time)}
          </Typography>
          {item.elapsedMs && (
            <Typography sx={{ fontSize: 11.5, color: 'text.secondary', fontFamily: MONO, whiteSpace: 'nowrap' }} title="소요 시간">
              ⏱ {formatDuration(item.elapsedMs)}
            </Typography>
          )}
          {item.type === 'pipeline' && (item.projectId || item.kind === 'seqrun') && (
            <Typography component="button" onClick={() => onPipelineDetail(item)}
              sx={{ fontSize: 12, color: 'primary.main', fontWeight: 500, border: 0, bgcolor: 'transparent', cursor: 'pointer', p: 0 }}>
              상세 →
            </Typography>
          )}
          {item.type === 'text' && (
            <Typography component="button" onClick={() => onTextDetail(item)}
              sx={{ fontSize: 12, color: 'primary.main', fontWeight: 500, border: 0, bgcolor: 'transparent', cursor: 'pointer', p: 0 }}>
              전문 보기 →
            </Typography>
          )}
          {/* 대화 삭제 (#1188) — 응답 중인 대화는 끝난 뒤에 지운다 */}
          {item.type === 'text' && !selectMode && item.status !== 'running' && (
            <Tooltip title="대화 삭제">
              <IconButton aria-label="대화 삭제" size="small" onClick={() => onTextDelete(item)}>
                <Delete fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {MEDIA_ITEM_TYPES.includes(item.type) && (
            <Box sx={{ display: 'flex', gap: 0.25 }}>
              <Tooltip title={item.memo ? '메모 수정' : '메모 추가'}>
                <IconButton aria-label="메모" size="small" onClick={() => onMemo(item.raw)}>
                  <EditNote fontSize="small" />
                </IconButton>
              </Tooltip>
              <IconButton aria-label="더보기" size="small" onClick={(e) => onMenu(e, item)}>
                <MoreVert fontSize="small" />
              </IconButton>
            </Box>
          )}
        </Box>
      </Box>
    </Paper>
  );
}

// ---- 페이지 -------------------------------------------------------------
// 큰 썸네일(그리드) 카드 — 리스트(HistoryRow)와 동일 핸들러 재사용 (#675)
function HistoryCard({ item, onOpenMedia, onMenu, onMemo, onContinue, onCross, onTextContinue, onTextDetail, onTextDelete, onPipelineDetail, selectMode = false, selected = false, onToggleSelect }) {
  const selectable = selectMode && isSelectable(item);
  const clickable = MEDIA_ITEM_TYPES.includes(item.type);
  const handleClick = selectable ? () => onToggleSelect(item) : (clickable && !selectMode ? () => onOpenMedia(item) : undefined);
  return (
    <Paper
      variant="outlined"
      onClick={handleClick}
      sx={{
        overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%',
        cursor: handleClick ? 'pointer' : 'default', transition: 'border-color 120ms',
        '&:hover': { borderColor: 'primary.main' },
        ...(selected ? { borderColor: 'primary.main', boxShadow: (t) => `0 0 0 2px ${t.palette.primary.main}` } : {}),
        ...(selectMode && !selectable ? { opacity: 0.55 } : {}),
      }}
    >
      {/* 미디어 / 프리뷰 영역 */}
      <Box sx={{ position: 'relative', aspectRatio: '4 / 3', bgcolor: 'grey.100', display: 'grid', placeItems: 'center', overflow: 'hidden' }}>
        {selectMode && (
          <Box sx={{ position: 'absolute', top: 4, right: 4, zIndex: 1, bgcolor: 'background.paper', borderRadius: 1 }} onClick={(e) => e.stopPropagation()}>
            <Checkbox size="small" checked={selected} disabled={!selectable} onChange={() => onToggleSelect(item)}
              inputProps={{ 'aria-label': `${item.title} 선택` }} sx={{ p: 0.5 }} />
          </Box>
        )}
        {item.isAudio ? (
          <MusicNote sx={{ fontSize: 40, color: 'grey.500' }} />
        ) : item.isVideo && item.videoThumb ? (
          <Box component="img" src={item.videoThumb} alt="" loading="lazy"
            sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : MEDIA_ITEM_TYPES.includes(item.type) && item.thumb ? (
          item.isVideo ? (
            <Box component="video" src={`${item.thumb}#t=0.1`} muted playsInline preload="metadata"
              sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <Box component="img" src={item.thumb} alt="" loading="lazy"
              sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          )
        ) : item.type === 'text' ? (
          <Typography sx={{ p: 2, fontSize: 12, lineHeight: 1.55, color: 'text.secondary', width: '100%',
            display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {item.preview || '텍스트 생성'}
          </Typography>
        ) : item.type === 'pipeline' ? (
          <Box sx={{ p: 2, width: '100%' }}>
            <StepDots statuses={item.stepStatuses} />
            {item.status === 'running' && (
              <LinearProgress variant="determinate" value={item.progress || 0} sx={{ height: 4, borderRadius: 2, mt: 1 }} />
            )}
          </Box>
        ) : (
          <Subject sx={{ color: 'grey.400' }} />
        )}
        {item.isVideo && (
          <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'common.white', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.5))', pointerEvents: 'none' }}>
            <PlayArrow sx={{ fontSize: 40 }} />
          </Box>
        )}
        <Box sx={{ position: 'absolute', top: 6, left: 6 }}>
          <TagChip label={TYPE_LABEL[item.type]} />
        </Box>
      </Box>

      {/* 정보 + 액션 */}
      <Box sx={{ p: 1.5, display: 'flex', flexDirection: 'column', gap: 0.75, flex: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, flex: 1, minWidth: 0 }} noWrap>{item.title}</Typography>
          <StatusChip status={item.status} />
        </Box>
        <Typography sx={{ fontSize: 11, color: 'text.secondary', fontFamily: MONO }}>
          {relativeTime(item.time)}{item.elapsedMs ? ` · ⏱ ${formatDuration(item.elapsedMs)}` : ''}
        </Typography>
        {item.memo && (
          <Typography sx={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 0.5 }} noWrap title={item.memo}>
            <Notes sx={{ fontSize: 14, color: 'text.secondary', flexShrink: 0 }} />
            {item.memo}
          </Typography>
        )}
        <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mt: 'auto', pt: 0.5 }} onClick={(e) => e.stopPropagation()}>
          {canContinueHistoryItem(item) && (
            <>
              <Button variant="outlined" startIcon={<Refresh />} onClick={() => onContinue(item.raw)}>계속</Button>
              <Button variant="outlined" startIcon={<ArrowForward />} onClick={() => onCross(item.raw)}>다른작업</Button>
            </>
          )}
          {MEDIA_ITEM_TYPES.includes(item.type) && (
            <>
              <IconButton aria-label="메모" size="small" onClick={() => onMemo(item.raw)}><EditNote fontSize="small" /></IconButton>
              <IconButton aria-label="더보기" size="small" onClick={(e) => onMenu(e, item)}><MoreVert fontSize="small" /></IconButton>
            </>
          )}
          {item.type === 'text' && (
            <>
              {item.workboardId && item.status !== 'error' && (
                <Button variant="outlined" startIcon={<PlayArrow />} onClick={() => onTextContinue(item)}>이어가기</Button>
              )}
              <Button variant="text" onClick={() => onTextDetail(item)}>전문 보기</Button>
              {/* 대화 삭제 (#1188) */}
              {!selectMode && item.status !== 'running' && (
                <IconButton aria-label="대화 삭제" size="small" onClick={() => onTextDelete(item)}><Delete fontSize="small" /></IconButton>
              )}
            </>
          )}
          {item.type === 'pipeline' && (item.projectId || item.kind === 'seqrun') && (
            <Button variant="text" onClick={() => onPipelineDetail(item)}>상세 →</Button>
          )}
        </Box>
      </Box>
    </Paper>
  );
}

function JobHistory() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // 세그먼트/검색은 URL query 에 보관 — 계속하기/다른 작업 등으로 이동 후
  // 뒤로가기로 돌아와도 선택이 유지됨 (#458). replace 로 히스토리 오염 방지.
  const [searchParams, setSearchParams] = useSearchParams();
  const seg = searchParams.get('seg') || 'all';
  const search = searchParams.get('q') || '';
  const setParam = (key, val) => {
    const p = new URLSearchParams(searchParams);
    if (val) p.set(key, val);
    else p.delete(key);
    setSearchParams(p, { replace: true });
  };
  const setSeg = (v) => setParam('seg', v === 'all' ? '' : v);
  const setSearch = (v) => setParam('q', v);

  // 검색어는 다 치고 나서 보낸다 — 글자마다 요청하지 않는다
  const [searchSent, setSearchSent] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setSearchSent(search), HISTORY_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  // 데이터 — 서버가 한 목록으로 준다 (#1348). 종류 · 검색은 서버가 거르고, 마지막 항목의 위치로 이어 받는다
  const view = { seg: segmentOf(seg), q: searchSent };
  const historyQ = useInfiniteQuery({
    queryKey: ['history', 'list', view.seg, view.q.trim()],
    queryFn: ({ pageParam }) => historyAPI.list(historyListParams({ ...view, before: pageParam })),
    initialPageParam: null,
    getNextPageParam: nextBeforeOf,
    // 탭 · 검색어를 바꾸는 동안 앞의 목록을 그대로 둔다 (빈 화면이 깜빡이지 않게)
    placeholderData: keepPreviousData,
    refetchInterval: (query) => pollIntervalFor(query.state.data, config.monitoring.recentJobsInterval),
  });
  const countsQ = useQuery({
    queryKey: ['history', 'counts', view.q.trim()],
    queryFn: () => historyAPI.counts(historyCountParams(view)),
    placeholderData: keepPreviousData,
    refetchInterval: config.monitoring.queueStatusInterval,
  });

  const loading = historyQ.isLoading;
  const loadingMore = historyQ.isFetchingNextPage;
  const hasMore = !!historyQ.hasNextPage;
  // 탭 · 검색어를 바꿔 새 목록을 기다리는 중 — 보이는 것은 **앞의 조건의** 목록이다.
  // 이 동안에는 고르기 · 지우기를 열지 않는다: 화면에 보이는 것과 지금 조건이 다르다 (#1314)
  const settling = historyQ.isPlaceholderData || search.trim() !== searchSent.trim();

  const items = useMemo(() => collectEntries(historyQ.data?.pages).map(entryToItem).filter(Boolean), [historyQ.data]);

  // 돌고 있는 다시 읽기를 끊지 않는다 — 끊으면 그 사이 바뀐 상태를 놓친다
  const loadMore = () => { if (hasMore && !historyQ.isFetching) historyQ.fetchNextPage({ cancelRefetch: false }); };

  // 탭의 수는 받아 온 구간이 아니라 실제 건수다
  const counts = countsQ.data?.data?.data?.counts || {};

  // 종류 · 검색은 서버가 걸렀다 — 받은 것이 곧 보이는 것이다
  const visible = items;

  // ---- 메뉴 / 다이얼로그 상태 ----
  const [menuAnchor, setMenuAnchor] = useState(null);
  const [menuJob, setMenuJob] = useState(null);
  const [detailJob, setDetailJob] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [saveJob, setSaveJob] = useState(null);
  const [crossJob, setCrossJob] = useState(null);
  const [imgViewer, setImgViewer] = useState({ open: false, items: [], index: 0 });
  const [vidViewer, setVidViewer] = useState({ open: false, items: [], index: 0 });
  const [audViewer, setAudViewer] = useState({ open: false, items: [] });   // #805
  const [textDetail, setTextDetail] = useState(null);
  const [memoJob, setMemoJob] = useState(null);   // #879
  const [selectMode, setSelectMode] = useState(false);          // #902 멀티셀렉트
  const [selected, setSelected] = useState(() => new Set());

  // 목록이 바뀌면 사라진 항목을 선택에서 뺀다 (#902)
  React.useEffect(() => { setSelected((prev) => pruneSelection(prev, visible)); }, [visible]);
  // 탭 · 검색어를 바꾸면 고른 것을 버린다 — 앞의 조건에서 고른 것을 새 조건의 목록에서 지우지 않는다
  React.useEffect(() => { setSelectMode(false); setSelected(new Set()); }, [seg, search]);
  // 열려 있던 행 메뉴도 닫는다 — 앞의 조건의 항목에 대한 메뉴다
  React.useEffect(() => { setMenuAnchor(null); setMenuJob(null); }, [seg, search]);
  // ESC 로 선택 모드 종료
  React.useEffect(() => {
    if (!selectMode) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { setSelectMode(false); setSelected(new Set()); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode]);

  const [viewMode, setViewMode] = useState(() => localStorage.getItem('jobHistoryViewMode') || 'list'); // #675 리스트/그리드 뷰
  const changeViewMode = (mode) => { if (mode) { setViewMode(mode); localStorage.setItem('jobHistoryViewMode', mode); } };

  // ---- mutations ----
  // 재시도/취소/삭제는 프로젝트 상세 패널(JobHistoryPanel)과 동작을 공유한다 (#728).
  // 예전에는 각자 구현이라 이 화면에만 재시도가 빠져 있었다.
  // 삭제 확인창을 연 때와 누른 때의 조건이 같은지 견줄 값 — 화면을 떠났으면 null (#1348)
  const viewRef = useRef('');
  // 목록 불러오기에 실패한 것도 화면이 바뀐 것이다 — 확인창을 연 뒤 목록이 오류로 바뀌면 지우지 않는다 (#1388)
  // 실패한 횟수도 넣는다 — 확인창이 떠 있는 사이 실패했다가 다시 불러온 목록은 확인창을 열 때의 목록이 아니다
  viewRef.current = `${seg}|${search}|${historyQ.isError ? 'error' : 'ok'}|${historyQ.errorUpdateCount || 0}`;
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const jobActions = useJobActions({ invalidateKeys: ['history'], viewStamp: () => (mountedRef.current ? viewRef.current : null) });
  const { continueSameWorkboard, continueCrossWorkboard } = useContinueJob();   // #808
  const savePromptMutation = useMutation({ mutationFn: promptDataAPI.create,
    onSuccess: () => { toast.success('프롬프트 데이터가 저장되었습니다'); setSaveJob(null); },
    onError: (error) => toast.error('프롬프트 저장 실패: ' + (error.response?.data?.message || error.message)), });

  // ---- handlers ----
  const openMedia = (item) => {
    if (item.isAudio) setAudViewer({ open: true, items: item.results });      // #805
    else if (item.isVideo) setVidViewer({ open: true, items: item.results, index: 0 });
    else setImgViewer({ open: true, items: item.results, index: 0 });
  };

  const handleMenu = (e, item) => { setMenuAnchor(e.currentTarget); setMenuJob(item.raw); };
  const closeMenu = () => { setMenuAnchor(null); setMenuJob(null); };

  const handleViewDetail = async (job) => {
    closeMenu();
    setDetailJob(job);
    setDetailOpen(true);
    try {
      const response = await jobAPI.getById(job._id);
      if (response.data?.job) setDetailJob(response.data.job);
    } catch (err) {
      console.error('상세 조회 실패:', err);
    }
  };

  // 새 조건의 목록을 기다리는 동안에는 지우지 않는다 — 화면에 보이는 것은 앞의 조건의 목록이다
  const handleDelete = (job) => { closeMenu(); if (!settling) jobActions.remove(job); };
  const handleMemo = (job) => { closeMenu(); setMemoJob(job); };
  const exitSelectMode = () => { setSelectMode(false); setSelected(new Set()); };
  const handleToggleSelect = (item) => setSelected((prev) => toggleId(prev, selectionKey(item)));
  const handleToggleAll = () => setSelected((prev) => toggleAll(prev, visible));
  const handleBulkDelete = async () => {
    // 보이는 목록이 지금 조건의 것이 아니거나, 불러오기에 실패해 목록 대신 오류가 떠 있으면 지우지 않는다
    if (settling || historyQ.isError) return;
    const picked = pickSelected(selected, visible);
    // 종류가 섞여도 한 번에 넘긴다 — 서버의 일괄 삭제가 종류마다 맞는 규칙으로 지운다 (#1378)
    const done = await jobActions.removeMany(picked.map((i) => ({ kind: i.historyKind, id: i.id, raw: i.raw })));
    if (done) exitSelectMode();
  };
  // 대화 한 줄의 삭제도 종류를 함께 보낸다 (#1390) — 대화 삭제 API 는 id 만 받고 프롬프트 대화 · 채팅을 다 지울 수 있어,
  // 확인창이 떠 있는 사이 같은 id 가 다른 종류로 바뀌면 확인한 것과 다른 것이 지워진다. 일괄 삭제는 서버가 종류를 견준다
  const handleTextDelete = (item) => {
    if (settling || historyQ.isError) return;
    jobActions.removeMany([{ kind: item.historyKind, id: item.id, raw: item.raw }]);
  };
  const selectableCount = selectableIds(visible).length;
  const handleMemoSave = async (memo) => { await jobActions.saveMemo(memoJob, memo); setMemoJob(null); };
  const handleRetry = (job) => { closeMenu(); jobActions.retry(job); };
  const handleCancel = (job) => { closeMenu(); jobActions.cancel(job); };

  const handleContinue = (job) => continueSameWorkboard(job);

  const handleWorkboardSelected = (workboard) => {
    if (!crossJob) return;
    const job = crossJob;
    setCrossJob(null);
    continueCrossWorkboard(job, workboard);
  };

  const handleTextContinue = (item) => {
    // 채팅 화면의 대화는 채팅 화면에서 잇는다 — 도구 메시지가 섞여 있어 텍스트 판의 대화 화면으로는 못 잇는다 (#1288)
    if (item.isChat) { navigate(`/chat/${item.id}`); return; }
    navigate(`/prompt-generate/${item.workboardId}?conversationId=${item.id}`);
  };
  // 채팅 대화의 상세도 채팅 화면이다 — 도구 호출·만든 작업을 거기서만 제대로 보여 준다
  // 파이프라인 실행은 그 프로젝트에서, 작업 절차 실행은 작업 절차 화면에서 본다
  const openRunDetail = (it) => navigate(it.kind === 'seqrun' ? `/sequences?tab=runs&run=${it.id}` : `/projects/${it.projectId}`);
  const handleTextDetail = (item) => (item.isChat ? navigate(`/chat/${item.id}`) : setTextDetail(item));

  return (
    <Box>
      <PageHeader
        title="작업 히스토리"
        description="파이프라인 · 이미지 · 영상 · 텍스트 생성 기록을 한 곳에서. 최신순."
      />

      {/* 검색 + 뷰 토글 (#675) */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3.5, flexWrap: 'wrap' }}>
        <TextField
          placeholder="히스토리 검색…"
          value={search}
          onChange={(e) => setSearch(e.target.value.slice(0, HISTORY_QUERY_MAX))}
          sx={{ maxWidth: { sm: 360 }, width: '100%', flex: { sm: 1 } }}
          inputProps={{ maxLength: HISTORY_QUERY_MAX, 'aria-label': '히스토리 검색' }}
          InputProps={{ startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }}
        />
        {/* 멀티셀렉트 (#902) */}
        {selectMode ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, ml: { sm: 'auto' }, flexWrap: 'wrap' }}>
            <Checkbox
              size="small"
              checked={selectableCount > 0 && selected.size === selectableCount}
              indeterminate={selected.size > 0 && selected.size < selectableCount}
              onChange={handleToggleAll}
              inputProps={{ 'aria-label': '전체 선택' }}
              sx={{ p: 0.5 }}
            />
            <Typography variant="body2" sx={{ color: 'text.secondary', fontFamily: MONO }}>{selected.size}/{selectableCount}</Typography>
            <Button variant="contained" color="error" startIcon={<Delete />} disabled={selected.size === 0 || jobActions.isPending || settling || historyQ.isError} onClick={handleBulkDelete}>
              선택 삭제{selected.size > 0 ? ` (${selected.size})` : ''}
            </Button>
            <Button onClick={exitSelectMode}>취소</Button>
          </Box>
        ) : (
          <Button startIcon={<CheckBoxIcon />} onClick={() => setSelectMode(true)} disabled={settling} sx={{ ml: { sm: 'auto' } }}>
            선택
          </Button>
        )}
        <ToggleButtonGroup size="small" exclusive value={viewMode} onChange={(e, v) => changeViewMode(v)}>
          <ToggleButton value="list" aria-label="리스트 보기"><ViewList fontSize="small" /></ToggleButton>
          <ToggleButton value="grid" aria-label="큰 썸네일 보기"><GridView fontSize="small" /></ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {/* 세그먼트 — 언더라인 탭 (목업 28, #548) */}
      <SegmentTabs
        value={segmentOf(seg)}
        onChange={setSeg}
        items={[
          { value: 'all', label: '전체', count: counts.all },
          { value: 'pipeline', label: '파이프라인', count: counts.pipeline },
          { value: 'image', label: '이미지', count: counts.image },
          { value: 'video', label: '영상', count: counts.video },
          { value: 'audio', label: '오디오', count: counts.audio },
          { value: 'text', label: '텍스트', count: counts.text },
        ]}
      />

      {/* 피드 — 새 조건의 목록을 기다리는 동안에는 흐리게 두고 누르지 못하게 한다 */}
      {/* inert: 마우스뿐 아니라 키보드 포커스 · 입력도 막는다 (pointerEvents 는 마우스만 막는다) */}
      <Box aria-busy={settling} inert={settling ? '' : undefined} sx={settling ? { opacity: 0.5, pointerEvents: 'none' } : undefined}>
      {loading && items.length === 0 ? (
        <Box display="flex" justifyContent="center" mt={8}><CircularProgress /></Box>
      ) : historyQ.isError ? (
        // 불러오지 못한 것을 "없음"으로 보여 주지 않는다
        <EmptyState description="작업 기록을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요." />
      ) : visible.length === 0 ? (
        <EmptyState description={search ? '검색 결과가 없습니다.' : '아직 작업 기록이 없습니다.'} />
      ) : viewMode === 'grid' ? (
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {visible.map((item) => (
            <HistoryCard
              key={`${item.kind}-${item.id}`}
              item={item}
              selectMode={selectMode}
              selected={selected.has(selectionKey(item))}
              onToggleSelect={handleToggleSelect}
              onOpenMedia={openMedia}
              onMenu={handleMenu}
              onMemo={handleMemo}
              onContinue={handleContinue}
              onCross={(job) => setCrossJob(job)}
              onTextContinue={handleTextContinue}
              onTextDetail={handleTextDetail}
              onTextDelete={handleTextDelete}
              onPipelineDetail={openRunDetail}
            />
          ))}
        </Box>
      ) : (
        <Stack spacing={2}>
          {visible.map((item) => (
            <HistoryRow
              key={`${item.kind}-${item.id}`}
              item={item}
              selectMode={selectMode}
              selected={selected.has(selectionKey(item))}
              onToggleSelect={handleToggleSelect}
              onOpenMedia={openMedia}
              onMenu={handleMenu}
              onMemo={handleMemo}
              onContinue={handleContinue}
              onCross={(job) => setCrossJob(job)}
              onTextContinue={handleTextContinue}
              onTextDetail={handleTextDetail}
              onTextDelete={handleTextDelete}
              onPipelineDetail={openRunDetail}
            />
          ))}
        </Stack>
      )}
      </Box>

      {/* 더 보기 */}
      {!loading && hasMore && !settling && (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 3 }}>
          {/* 다시 읽는 중에는 누르지 못하게 한다 — 그 요청에 묻혀 다음 쪽을 받지 않는다 */}
          <Button variant="outlined" onClick={loadMore} disabled={loadingMore || historyQ.isFetching}>{loadingMore ? '불러오는 중…' : '더 보기'}</Button>
        </Box>
      )}

      {/* 미디어 행 오버플로우 메뉴 — 항목은 모두 출력 형식과 무관하다 (#818) */}
      <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={closeMenu}>
        <MenuItem onClick={() => menuJob && handleViewDetail(menuJob)}>
          <Info fontSize="small" sx={{ mr: 1 }} /> 상세
        </MenuItem>
        <MenuItem onClick={() => menuJob && handleMemo(menuJob)}>
          <EditNote fontSize="small" sx={{ mr: 1 }} /> {menuJob?.memo ? '메모 수정' : '메모 추가'}
        </MenuItem>
        {menuJob && ['completed', 'failed'].includes(menuJob.status) && (
          <MenuItem onClick={() => { const j = menuJob; closeMenu(); setSaveJob(j); }}>
            <Save fontSize="small" sx={{ mr: 1 }} /> 프롬프트 저장
          </MenuItem>
        )}
        {/* 실패 복구 경로 — 이 화면에 없어서 실패한 작업을 되살릴 방법이 없었다 (#728) */}
        {menuJob?.status === 'failed' && (
          <MenuItem onClick={() => handleRetry(menuJob)}>
            <RestartAlt fontSize="small" sx={{ mr: 1 }} /> 재시도
          </MenuItem>
        )}
        {menuJob && ['pending', 'processing'].includes(menuJob.status) && (
          <MenuItem onClick={() => handleCancel(menuJob)}>
            <StopCircle fontSize="small" sx={{ mr: 1 }} /> 작업 취소
          </MenuItem>
        )}
        <MenuItem onClick={() => menuJob && handleDelete(menuJob)} sx={{ color: 'error.main' }}>
          <Delete fontSize="small" sx={{ mr: 1 }} /> 삭제
        </MenuItem>
      </Menu>

      {/* 다이얼로그 */}
      <JobDetailDialog
        job={detailJob}
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        onImageView={(its, idx, isVideo) => isVideo ? setVidViewer({ open: true, items: its, index: idx }) : setImgViewer({ open: true, items: its, index: idx })}
      />
      <ImageViewerDialog
        images={imgViewer.items}
        selectedIndex={imgViewer.index}
        open={imgViewer.open}
        onClose={() => setImgViewer((v) => ({ ...v, open: false }))}
        title="생성된 이미지"
      />
      <AudioViewerDialog
        open={audViewer.open}
        audios={audViewer.items}
        onClose={() => setAudViewer({ open: false, items: [] })}
      />

      <VideoViewerDialog
        videos={vidViewer.items}
        selectedIndex={vidViewer.index}
        open={vidViewer.open}
        onClose={() => setVidViewer((v) => ({ ...v, open: false }))}
        title="생성된 동영상"
      />
      <SavePromptDialog
        open={!!saveJob}
        onClose={() => setSaveJob(null)}
        job={saveJob}
        onSave={(data) => savePromptMutation.mutate(data)}
      />
      <JobMemoDialog
        open={!!memoJob}
        job={memoJob}
        onClose={() => setMemoJob(null)}
        onSave={handleMemoSave}
        saving={jobActions.isSavingMemo}
      />
      <WorkboardSelectDialog
        open={!!crossJob}
        onClose={() => setCrossJob(null)}
        onSelect={handleWorkboardSelected}
      />

      {/* 텍스트 전문 보기 */}
      <Dialog open={!!textDetail} onClose={() => setTextDetail(null)} maxWidth="md" fullWidth>
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="h6">{textDetail?.title}</Typography>
            <IconButton aria-label="닫기" onClick={() => setTextDetail(null)}><Close /></IconButton>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          {textDetail && (
            <Stack spacing={1.5}>
              <Stack direction="row" spacing={1} flexWrap="wrap">
                {textDetail.model && <Chip variant="outlined" label={textDetail.model} />}
                {textDetail.tokens != null && <Chip variant="outlined" label={`${textDetail.tokens.toLocaleString()} 토큰`} />}
                <StatusChip status={textDetail.status} />
              </Stack>
              {(textDetail.raw?.messages || []).filter((m) => m.role !== 'system').map((m, i) => (
                <Box key={i}>
                  <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>
                    {m.role === 'user' ? '질문' : '응답'}
                  </Typography>
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', mt: 0.25 }}>
                    {m.content}
                  </Typography>
                </Box>
              ))}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          {textDetail?.workboardId && (
            <Button variant="contained" startIcon={<PlayArrow />} onClick={() => { handleTextContinue(textDetail); setTextDetail(null); }}>
              이어가기
            </Button>
          )}
          <Button onClick={() => setTextDetail(null)}>닫기</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default JobHistory;
