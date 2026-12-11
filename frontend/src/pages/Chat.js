import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Box, Typography, Alert, Button, Chip, CircularProgress, Drawer, IconButton, Badge, MenuItem, TextField, Tooltip,
  useMediaQuery, useTheme,
} from '@mui/material';
import { ForumOutlined, MenuOpen, ViewSidebarOutlined, SmartToyOutlined, TuneOutlined } from '@mui/icons-material';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { chatAPI } from '../services/api';
import { streamChatMessage } from '../services/streamChat';
import { useAuth } from '../contexts/AuthContext';
import { usePersistedState } from '../hooks/usePersistedState';
import { primeAttachedMedia, dropPrimedAttachedMedia } from '../hooks/useAttachedMedia';
import { useConfirm } from '../components/common/ConfirmDialog';
import EmptyState from '../components/common/EmptyState';
import { attachedBoardName } from '../utils/workboardResponseText';
import ChatBubble from '../components/common/chat/ChatBubble';
import ChatSessionList from '../components/chat/ChatSessionList';
import ChatToolSteps from '../components/chat/ChatToolSteps';
import { sendKey, mayHaveBeenSaved, newRequestId, findRetry, pruneRetries, sameModelChoice } from '../utils/requestId';
import { MAX_LIVE_TURNS, liveFor, liveCount, canStartLive, addLive, patchLive, removeLive, markSent, sentRecently } from '../utils/liveTurns';
import ChatComposer, { MAX_CHAT_ATTACHMENTS, addAttachments } from '../components/chat/ChatComposer';
import ChatJobPanel from '../components/chat/ChatJobPanel';
import MetadataPickerModal from '../components/common/MetadataPickerModal';
import { chosenModelFor, effectiveModel, withModelChoice, modelLabel } from '../utils/chatModelChoice';
import { SESSION_PAGE_SIZE, mergeSessionPages, pushedOutSessions, nextSessionCursor, appendSessions, continuesFrom } from '../utils/chatSessionPages';
import config from '../config';
import {
  toChatRows, applyChatEvent, emptyLiveTurn, mergeJobs, isJobActive, isSessionBusy, isPartnerGone, PARTNER_GONE_TEXT,
} from '../utils/chatView';

// 채팅 화면 (#1288, 에픽 #1267) — 왼쪽 대화 목록 · 가운데 대화 · 오른쪽 작업 상황 패널.
//
// 대화 상대는 텍스트(LLM) 작업판이다. 대화로 생성을 시키면 서버가 작업을 등록하고(보통 작업 — 작업 히스토리에도
// 남는다) 그 진행·결과가 작업 패널에 나타난다. 서버는 화면이 떠나도 턴을 끝까지 돌리므로, 돌아왔을 때
// 대화가 아직 '응답 중'이면 끝날 때까지 다시 읽는다.

const DELETE_CONFIRM = {
  title: '이 대화를 삭제하시겠습니까?',
  description: '대화 기록이 지워집니다. 이 대화에서 만든 이미지·영상과 작업 기록은 내 콘텐츠·작업 히스토리에 그대로 남습니다.',
  danger: true,
  confirmLabel: '삭제',
};

/** 화면 아래 끝까지 채우는 높이 — 셸의 헤더·여백 크기를 몰라도 되게 실제 위치를 잰다 */
function useFillHeight(bottomGap) {
  const ref = useRef(null);
  const [height, setHeight] = useState(null);
  useLayoutEffect(() => {
    const measure = () => {
      if (!ref.current) return;
      const top = ref.current.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(window.innerHeight - top - bottomGap, 360));
    };
    // 다른 화면에서 내려 둔 스크롤이 남아 있으면 채팅 틀이 화면 밖으로 밀린다 — 들어올 때 맨 위로
    window.scrollTo(0, 0);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [bottomGap]);
  return [ref, height];
}

const sessionKey = (id) => ['chatSession', id];
const sessionFetch = (id) => () => chatAPI.getSession(id).then((r) => r.data.data);
const sessionJobsKey = (id) => ['chatSessionJobs', id];

/**
 * 열어 둔 대화를 다시 읽는 간격. 서버가 주는 미디어 주소는 서명돼 있고 기본 1시간 뒤 만료된다 (SIGNED_URL_EXPIRY) —
 * 그 절반마다 다시 읽어 새 주소로 바꾼다. 탭이 뒤에 있는 동안에는 읽지 않는다 (돌아오면 다시 읽는다).
 */
const MEDIA_URL_REFRESH_MS = 30 * 60 * 1000;

/** 턴이 끝난 뒤 저장본을 다시 읽는 것을 기다려 주는 시간 */
const SETTLE_TIMEOUT_MS = 15 * 1000;

const NEW_DRAFT = 'new';
const EMPTY_DRAFT = Object.freeze({ text: '', attachments: [] });
export const patchDraft = (all, key, patch) => ({ ...all, [key]: { ...(all[key] || EMPTY_DRAFT), ...patch } });

export default function Chat() {
  const { id: routeId } = useParams();
  const sessionId = routeId || null;
  // 스트림 콜백이 "지금 보고 있는 대화"를 알 수 있게 — 콜백은 보낸 순간의 값을 붙잡고 있다
  const routeRef = useRef(sessionId);
  routeRef.current = sessionId;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { isAdmin } = useAuth();
  const theme = useTheme();
  const listInline = useMediaQuery(theme.breakpoints.up('md'));
  const panelInline = useMediaQuery(theme.breakpoints.up('lg'));
  const [listOpen, setListOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [rootRef, height] = useFillHeight(16);

  // 쓰던 글 · 첨부는 대화마다 따로 둔다 (#1340) — 한 벌만 두면 대화를 바꿔도 남아 엉뚱한 대화로 전송된다.
  // setText · setAttachments 는 만들어진 때의 대화에 묶인다: 올리는 중에 대화를 바꿔도 첨부는 올리기 시작한 대화에 붙는다
  const draftKey = sessionId || NEW_DRAFT;
  const [drafts, setDrafts] = useState({});
  const { text, attachments } = drafts[draftKey] || EMPTY_DRAFT;
  const setText = useCallback((value) => setDrafts((all) => patchDraft(all, draftKey, { text: value })), [draftKey]);
  const setAttachments = useCallback(
    (change) => setDrafts((all) => patchDraft(all, draftKey, { attachments: typeof change === 'function' ? change((all[draftKey] || EMPTY_DRAFT).attachments) : change })),
    [draftKey],
  );
  const [boardChoice, setBoardChoice] = usePersistedState('vcc.chat.workboardId', '');
  // 새 대화가 쓸 모델 — 판마다 따로, 이 기기에만 기억한다 (#1385). 없으면 판의 기본 모델
  const [modelChoices, setModelChoices] = usePersistedState('vcc.chat.modelByWorkboard', {});
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  // 이 화면이 스트림으로 받고 있는 턴들 — 전송마다 하나, 대화마다 따로 (#1342, utils/liveTurns).
  // { [전송 키]: { sessionId (새 대화는 서버가 알려 줄 때까지 null), base·baseJobs (보낸 순간의 저장본), userRow, turn } }
  const [lives, setLives] = useState({});
  // 지금 보고 있는 대화가 받는 중인 턴. 다른 대화의 턴은 뒤에서 계속 받는다
  const live = liveFor(lives, sessionId);
  const mounted = useRef(true);
  // 개발 모드(StrictMode)는 이펙트를 한 번 걷었다 다시 건다 — 다시 걸 때 true 로 돌려놓아야 한다
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const boardsQuery = useQuery({ queryKey: ['chatWorkboards'], queryFn: () => chatAPI.getWorkboards().then((r) => r.data.data), staleTime: 60 * 1000 });
  const sessionsQuery = useQuery({
    queryKey: ['chatSessions'],
    queryFn: () => chatAPI.getSessions({ limit: SESSION_PAGE_SIZE }).then((r) => r.data.data),
    staleTime: 0,
    // '응답 중' 인 대화가 있으면 걷힐 때까지 다시 읽는다 — 그 대화를 열어 두지 않아도 (다른 탭 · 새 대화 화면)
    // 방금 보낸 전송이 있으면 한동안은 그런 대화가 없어도 읽는다 — 보낸 새 대화가 아직 저장되기 전일 수 있다 (#1342)
    refetchInterval: (query) => ((query.state.data?.sessions || []).some((x) => x.turnInProgress) || sentRecently() ? config.monitoring.recentJobsInterval : false),
  });
  const boards = boardsQuery.data?.workboards || [];
  // 첫 쪽은 위 조회가 주기적으로 다시 읽고, 그보다 오래된 대화는 "더 보기"로 이어 읽어 따로 든다 (#1342)
  const firstSessions = sessionsQuery.data?.sessions;
  const [olderSessions, setOlderSessions] = useState([]);
  const [loadingMore, setLoadingMore] = useState(false);
  // 이어 읽기가 끝까지 갔는가 — 마지막으로 받은 쪽이 덜 찼을 때. 전체 건수와 견주지 않는다: 다른 탭에서 지운 대화가
  // 이 화면에 남아 있으면 건수가 차 보여 "더 보기"가 일찍 사라진다 (#1397)
  const [olderDone, setOlderDone] = useState(false);
  const olderRef = useRef([]);
  const olderEpoch = useRef(0);
  olderRef.current = olderSessions;
  const prevFirst = useRef(null);
  // 이 화면에서 지운 대화 — 첫 쪽에서 밀려난 것으로 보여도, 늦게 도착한 "더 보기" 응답에 들어 있어도 되살리지 않는다
  const removedSessions = useRef(new Set());
  useEffect(() => {
    if (!firstSessions) return;
    const before = prevFirst.current;
    prevFirst.current = firstSessions;
    // 그사이 새 대화가 한 쪽 넘게 생겼으면 새 첫 쪽과 들고 있던 목록 사이가 비었을 수 있다 — 이어 읽어 둔 쪽을 버리고
    // 첫 쪽 뒤부터 다시 읽게 한다. 그대로 붙이면 사이의 대화는 영영 안 보인다 (#1397)
    if (before && !continuesFrom([...before, ...olderRef.current], firstSessions)) {
      olderEpoch.current += 1; // 이미 떠난 "더 보기" 응답은 버린다 — 옛 자리에서 읽은 것이다
      setOlderSessions([]);
      setOlderDone(false);
      return;
    }
    // 새 대화가 생겨 첫 쪽 끝에서 밀려난 대화는 이어 읽은 쪽으로 옮긴다 — 목록 사이가 비지 않게
    const pushed = pushedOutSessions(before, firstSessions);
    if (pushed.length > 0) setOlderSessions((cur) => appendSessions(cur, pushed, removedSessions.current));
  }, [firstSessions]);
  const sessions = useMemo(
    () => mergeSessionPages((firstSessions || []).filter((x) => !removedSessions.current.has(String(x._id))), olderSessions),
    [firstSessions, olderSessions],
  );
  const hasMoreSessions = (firstSessions || []).length >= SESSION_PAGE_SIZE && !olderDone;
  const loadMoreSessions = async () => {
    const cursor = nextSessionCursor(sessions);
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    const epoch = olderEpoch.current;
    try {
      const more = await chatAPI.getSessions({ limit: SESSION_PAGE_SIZE, ...cursor }).then((r) => r.data.data.sessions || []);
      if (mounted.current && epoch === olderEpoch.current) {
        setOlderSessions((cur) => appendSessions(cur, more, removedSessions.current));
        if (more.length < SESSION_PAGE_SIZE) setOlderDone(true);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || '대화 목록을 더 불러오지 못했습니다.');
    } finally {
      if (mounted.current) setLoadingMore(false);
    }
  };

  const liveHere = !!live;
  const sessionQuery = useQuery({
    queryKey: sessionKey(sessionId),
    queryFn: sessionFetch(sessionId),
    // 스트림으로 받는 동안은 다시 읽지 않는다 — 저장본과 스트림이 같은 메시지를 두 번 그리게 된다
    enabled: !!sessionId && !liveHere,
    staleTime: 0,
    // 뒤에 두었던 탭으로 돌아왔을 때, 읽은 지 오래됐으면 다시 읽는다 — 그동안 주기 조회가 쉬어 주소가 만료됐을 수 있다
    refetchOnWindowFocus: (query) => Date.now() - query.state.dataUpdatedAt > MEDIA_URL_REFRESH_MS,
    // 없는 대화(404)는 다시 묻지 않는다. 그 밖의 오류는 잠깐의 장애일 수 있다
    retry: (count, err) => err?.response?.status !== 404 && count < 2,
    // 서버에서 턴이 아직 돌거나(화면을 떠났다 돌아온 경우) 끝나지 않은 작업이 있으면 계속 읽는다
    refetchInterval: (query) => {
      // 그사이 지워진 대화 — 남아 있는 예전 데이터를 보고 계속 묻지 않는다
      if (query.state.error?.response?.status === 404) return false;
      const d = query.state.data;
      if (d && (isSessionBusy(d) || (d.jobs || []).some(isJobActive))) return config.monitoring.recentJobsInterval;
      // 한가한 대화도 가끔 다시 읽는다 (#1342) — 이미지 · 영상 주소에는 기한이 있어, 오래 열어 두면 깨져 보인다
      return d ? MEDIA_URL_REFRESH_MS : false;
    },
  });
  // 받는 동안의 작업 패널 (#1342) — 대화 전체는 다시 읽지 못하므로(위) 작업만 따로 읽는다.
  // 이 턴에서 작업이 등록된 뒤부터, 끝나지 않은 작업이 있는 동안 계속 읽는다
  const liveJobCount = liveHere ? live.turn.jobs.length : 0;
  // 앞선 턴의 작업이 아직 돌고 있으면 이 턴에서 작업이 등록되기 전에도 읽는다
  const liveHasPriorActive = liveHere && (live.baseJobs || []).some(isJobActive);
  const liveJobsQuery = useQuery({
    queryKey: sessionJobsKey(sessionId),
    queryFn: () => chatAPI.getSessionJobs(sessionId).then((r) => r.data.data.jobs),
    enabled: !!sessionId && liveHere && (liveJobCount > 0 || liveHasPriorActive),
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => (!query.state.data || query.state.data.some(isJobActive) ? config.monitoring.recentJobsInterval : false),
  });
  // 이 턴에서 작업이 등록될 때마다 바로 다시 읽는다 (앞선 작업이 다 끝나 주기 조회가 멈춰 있을 수 있다)
  const refetchLiveJobs = liveJobsQuery.refetch;
  useEffect(() => { if (liveJobCount > 0) refetchLiveJobs(); }, [liveJobCount, refetchLiveJobs]);
  const detail = sessionId ? sessionQuery.data : null;
  const session = detail?.session || null;
  const serverJobs = detail?.jobs || null;

  // 서버에서 돌던 턴이 끝나면 목록의 '응답 중' 표시도 갱신한다
  const busy = isSessionBusy(detail) && !liveHere;
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) queryClient.invalidateQueries({ queryKey: ['chatSessions'] }); queryClient.invalidateQueries({ queryKey: ['history'] });
    wasBusy.current = busy;
  }, [busy, queryClient]);

  const board = useMemo(() => boards.find((b) => b._id === boardChoice) || boards[0] || null, [boards, boardChoice]);
  const partner = session
    ? { name: attachedBoardName(session.workboardId), model: session.model }
    : (board ? { name: board.name, model: effectiveModel(modelChoices, board) } : null);
  // 새 대화에서 고른 모델 ('' = 판의 기본 모델). 대화가 시작된 뒤에는 그 대화의 모델이 바뀌지 않는다
  const chosenModel = chosenModelFor(modelChoices, board);
  const newChatModel = effectiveModel(modelChoices, board);
  const partnerSeesImages = session
    ? boards.find((b) => b._id === session.workboardId?._id)?.acceptsImages
    : board?.acceptsImages;

  const rows = useMemo(() => {
    // 받는 동안은 보낸 순간의 저장본 위에 그린다 — 그 사이 끝난 조회가 이번 턴의 메시지를 담아 와도 두 번 그리지 않는다
    if (liveHere) return [...live.base, live.userRow, ...live.turn.rows];
    return toChatRows(session?.messages);
  }, [session, liveHere, live]);
  const jobs = useMemo(
    // 작업은 가장 새로 읽은 목록을 쓴다 — 받는 동안 도착한 조회가 앞선 작업의 완료를 담고 있을 수 있다
    () => (liveHere ? mergeJobs(liveJobsQuery.data || serverJobs || live.baseJobs, live.turn.jobs) : mergeJobs(serverJobs, [])),
    [serverJobs, liveHere, live, liveJobsQuery.data],
  );
  const activeJobs = jobs.filter(isJobActive).length;

  // 새 줄이 생기면 맨 아래로
  const threadRef = useRef(null);
  const lastRow = rows[rows.length - 1];
  const scrollMark = `${rows.length}:${lastRow?.kind === 'bubble' ? lastRow.content.length : lastRow?.steps?.length || 0}:${busy}`;
  useEffect(() => {
    if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
  }, [scrollMark, sessionId]);

  // 턴이 끝났다(성공이든 실패든) — 서버 저장본을 다시 읽고 나서 스트림 표시를 걷는다 (그 사이 깜빡임 없이)
  const settle = useCallback(async (sid, liveKey) => {
    // 화면을 떠난 뒤에 끝난 턴 — 직접 읽지 않는다 (그사이 로그아웃했거나 계정을 바꿨을 수 있다). 열려 있는 조회만 다시 읽게 한다
    if (!mounted.current) {
      queryClient.invalidateQueries({ queryKey: ['chatSessions'] });
      queryClient.invalidateQueries({ queryKey: ['history'] });
      if (sid) { queryClient.invalidateQueries({ queryKey: sessionKey(sid) }); queryClient.invalidateQueries({ queryKey: sessionJobsKey(sid) }); }
      return;
    }
    try {
      if (sid) {
        // 턴이 끝나기 전에 떠난 조회가 남아 있으면 그 옛 결과를 받게 된다 — 끊고 새로 읽는다
        await queryClient.cancelQueries({ queryKey: sessionKey(sid) });
        // 이 조회가 끝나지 않아도 입력란을 붙들어 두지 않는다 — 기한이 지나면 스트림 표시를 걷고, 쿼리가 스스로 다시 읽는다
        const timedOut = await Promise.race([
          queryClient.fetchQuery({ queryKey: sessionKey(sid), queryFn: sessionFetch(sid), staleTime: 0 }).then(() => false),
          new Promise((resolve) => { setTimeout(() => resolve(true), SETTLE_TIMEOUT_MS); }),
        ]);
        // 멈춘 조회를 버린다 — 남겨 두면 다시 켜진 쿼리가 그 조회에 얹혀 같이 멈춘다. 버리면 새로 읽는다
        if (timedOut) await queryClient.cancelQueries({ queryKey: sessionKey(sid) });
      }
    } catch (_) { /* 다시 읽기 실패 — 아래에서 스트림 표시를 걷으면 쿼리가 스스로 다시 읽는다 */ }
    queryClient.invalidateQueries({ queryKey: ['chatSessions'] }); queryClient.invalidateQueries({ queryKey: ['history'] });
    // 받는 동안 읽어 둔 작업 목록은 버린다 — 다음 턴이 저장본보다 옛 목록을 잠깐 보이지 않게
    if (sid) queryClient.removeQueries({ queryKey: sessionJobsKey(sid) });
    if (mounted.current) setLives((all) => removeLive(all, liveKey));
  }, [queryClient]);

  // 저장 여부를 모른 채 실패한 전송 — 보낸 곳(대화 id · 새 대화)마다 하나: { [draftKey]: { key, requestId, at, workboardId } }.
  // 한 벌만 두면 다른 대화로 보내는 순간 지워진다 (#1342)
  const retryRef = useRef({});
  // 화면을 떠나도 열린 스트림은 끊지 않는다 (#1397) — 끝까지 읽어야 턴이 끝난 때를 알고, 그 턴이 등록한 작업을
  // 열려 있는 다른 목록(작업 히스토리)에 알릴 수 있다. 끊고 조회로 지켜보는 방식은 화면 · 로그인 수명 밖에서 돌아 틈이 많았다.
  // 떠난 뒤에는 화면 상태를 건드리지 않는다 (아래 onEvent). 동시에 받는 턴은 MAX_LIVE_TURNS 로 묶여 있다
  const handleSend = () => {
    const body = text.trim();
    if (!body || !canStartLive(lives, sessionId)) return;
    if (!sessionId && !board) return;
    const sent = { text, attachments };
    const startedIn = sessionId;
    // 저장됐는지 모른 채 실패한 전송을 그대로 다시 보내는 것이면 같은 요청 id 를 쓴다 — 서버가 한 번만 받는다 (#1297)
    if (!sessionId && !newChatModel) { toast.error('모델을 골라 주세요 — 이 작업판에는 기본 모델이 정해져 있지 않습니다.'); return; }
    const payload = { ...(sessionId ? { sessionId } : { workboardId: board._id, ...(chosenModel ? { model: chosenModel } : {}) }), text: body, imageIds: attachments.map((a) => a.imageId) };
    const key = sendKey(payload);
    const target = { sessionId, workboardId: board?._id };
    const found = findRetry(retryRef.current, { draftKey, newKey: NEW_DRAFT, key, target });
    // 새 대화를 다른 모델로 다시 보낸 것은 새 요청이다 (#1385)
    // 견주는 것은 실제로 쓰일 모델이다 — 고르지 않고 보낸 두 전송도 그사이 판의 기본 모델이 바뀌었으면 다른 요청이다
    const retry = found && sameModelChoice(found.pending, { sessionId, model: newChatModel }) ? found : null;
    const requestId = retry ? retry.pending.requestId : newRequestId();
    // 다시 쓴 실패와, 이 대화에 남아 있던 실패(다른 글을 보내면 옛 것은 끝난 일이다)만 지운다. 다른 대화의 것은 둔다
    if (retry) delete retryRef.current[retry.from];
    // 밀려나는 옛 실패 — 이 전송이 서버에서 거절되면(없던 일이 된다) 되돌려 놓는다
    const displaced = retry ? null : retryRef.current[draftKey];
    delete retryRef.current[draftKey];
    let sid = sessionId;
    let settled = false;
    let opened = false; // 스트림이 열렸는가 — 열리기 전의 실패는 보낸 것이 저장되지 않은 것이다
    markSent();
    const liveKey = newRequestId(); // 이 전송의 턴을 가리키는 화면 안의 키 — 정리할 때 자기 것만 걷는다
    const finish = () => { if (!settled) { settled = true; settle(sid, liveKey); } };

    // 내 말풍선은 첨부를 id 로 다시 읽어 그린다 (#1419). 그 조회의 첫 답이 오기 전에도 그림이 보이게, 붙여 둘 때 받은
    // 주소를 그 자리에 미리보기로 넣어 둔다 (#1483) — 보낸 직후의 줄도 저장본의 줄도 같은 자리를 읽는다
    const primed = primeAttachedMedia(queryClient, 'image', attachments.map((a) => ({ id: a.imageId, url: a.url })));
    setLives((all) => addLive(all, liveKey, {
      sessionId,
      base: toChatRows(session?.messages),
      baseJobs: serverJobs || [],
      userRow: { kind: 'bubble', role: 'user', content: body, attachments },
      turn: emptyLiveTurn(),
    }));
    setText('');
    setAttachments([]);

    const handlers = {
        onEvent: (event, data) => {
          opened = true;
          if (event === 'session') sid = data.sessionId;
          // 화면을 떠난 뒤에도 하는 일은 둘뿐이다: 등록된 작업을 열려 있는 목록에 알리고, 끝나면 저장본을 다시 읽게 한다
          if (event === 'job') queryClient.invalidateQueries({ queryKey: ['history'] });
          if (!mounted.current) {
            if (event === 'done' || event === 'error' || event === 'duplicate') finish();
            return;
          }
          if (event === 'session') {
            setLives((all) => patchLive(all, liveKey, (l) => ({ ...l, sessionId: sid })));
            // 새 대화를 보낸 그 화면에 아직 있을 때만 옮긴다 — 그 사이 다른 대화를 열었으면 끌고 가지 않는다
            if (!startedIn && routeRef.current === null) navigate(`/chat/${sid}`, { replace: true });
            queryClient.invalidateQueries({ queryKey: ['chatSessions'] }); queryClient.invalidateQueries({ queryKey: ['history'] });
          } else if (event === 'duplicate') {
            // 앞선 전송이 이미 올라가 있었다 — 다시 올리지 않고 저장본을 읽는다 (응답 중이면 이어서 기다린다)
            toast('이미 보낸 메시지입니다. 저장된 대화를 불러옵니다.');
            finish();
          } else if (event === 'done' || event === 'error') {
            // 턴 밖에서 난 오류는 대화에 남지 않는다 (문구만 온다) — 여기서 알리지 않으면 아무 말 없이 끝난다
            if (event === 'error' && data?.message && !Array.isArray(data.jobIds)) toast.error(data.message);
            // 턴 안의 오류는 서버가 대화에 남긴다 — 다시 읽으면 대화 아래에 보인다
            finish();
          } else {
            setLives((all) => patchLive(all, liveKey, (l) => ({ ...l, turn: applyChatEvent(l.turn, event, data) })));
          }
        },
        // done 없이 끊긴 경우에도 저장본으로 돌아간다. 이벤트를 하나도 못 받고 닫혔으면 열지 못한 것과 같이 다룬다
        onClose: () => (opened ? finish() : handlers.onError(new Error('응답 없이 연결이 닫혔습니다.'))),
        onError: (err) => {
          // 서버가 거절했으면(4xx) 보낸 첨부의 미리보기를 걷는다 — 화면을 떠났어도. 같은 이미지를 그리는 다른 화면에 남기지 않는다 (#1483).
          // 409(다른 턴이 도는 중 · 로그인이 바뀜)도 걷는다 — 앞선 시도가 저장했더라도 그 줄은 조회로 그린다 (미리보기만 없다)
          if (!opened && !settled && err.status >= 400 && err.status < 500) dropPrimedAttachedMedia(queryClient, primed);
          if (!mounted.current || settled) return; // 이미 끝난 턴 뒤의 읽기 오류는 알리지 않는다
          if (!opened) {
            // 스트림을 열지 못했다. 서버가 거절했으면(err.status: 검증 실패·이미 응답 중 등) 저장되지 않았다.
            // 연결 자체가 안 된 경우는 저장됐는지 알 수 없다 — 입력은 되돌리되, 대화를 다시 읽어 올라갔는지 보이게 한다
            toast.error(err.status ? (err.message || '메시지를 보내지 못했습니다.') : '서버에 연결하지 못했습니다. 대화에 이미 올라갔는지 확인한 뒤 다시 보내세요.');
            // 기억해 둔 모델이 그 판에서 더는 고를 수 없는 것이면 기억을 지운다 — 안 지우면 보낼 때마다 거절된다 (#1385)
            if (err.code === 'CHAT_MODEL_REJECTED' && payload.model) setModelChoices((all) => withModelChoice(all, { _id: payload.workboardId }, ''));
            // 서버가 거절한 것(4xx)은 저장되지 않았다. 그 밖에는 저장됐을 수 있다 — 같은 내용으로 다시 보내면 같은 요청으로 친다
            pruneRetries(retryRef.current);
            if (mayHaveBeenSaved(err.status)) retryRef.current[draftKey] = { key, requestId, at: Date.now(), workboardId: startedIn ? null : target.workboardId, model: startedIn ? '' : (newChatModel || '') };
            else if (displaced && !retryRef.current[draftKey]) { retryRef.current[draftKey] = displaced; pruneRetries(retryRef.current); }
            // 보낸 대화의 입력란으로 되돌린다 (이 setter 들은 보낸 대화에 묶여 있다 — 그사이 다른 대화를 열었어도 거기에 넣지 않는다).
            // 기다리는 동안 더 쓴 글 · 붙인 첨부는 버리지 않는다 (#1331)
            setDrafts((all) => {
              const now = all[draftKey] || EMPTY_DRAFT;
              return patchDraft(all, draftKey, { text: now.text || sent.text, attachments: addAttachments(sent.attachments, now.attachments) });
            });
            settled = true;
            setLives((all) => removeLive(all, liveKey));
            if (sid) queryClient.invalidateQueries({ queryKey: sessionKey(sid) });
            queryClient.invalidateQueries({ queryKey: ['chatSessions'] }); queryClient.invalidateQueries({ queryKey: ['history'] }); // 새 대화가 저장됐다면 목록에 보이게
          } else {
            // 받는 도중 연결이 끊겼다 — 서버는 턴을 계속 돌린다. 저장본을 읽어 '응답 중'으로 이어 본다
            toast.error('연결이 끊겼습니다. 응답은 서버에서 계속 만들어집니다.');
            finish();
          }
        },
    };
    streamChatMessage({ ...payload, requestId }, handlers);
  };

  const handleNew = () => { setListOpen(false); navigate('/chat'); };
  const handleSelect = (s) => { setListOpen(false); navigate(`/chat/${s._id}`); };
  const handleRename = async (s, title) => {
    try {
      await chatAPI.renameSession(s._id, title);
      setOlderSessions((cur) => cur.map((x) => (x._id === s._id ? { ...x, title } : x)));
      queryClient.invalidateQueries({ queryKey: ['chatSessions'] }); queryClient.invalidateQueries({ queryKey: ['history'] });
      queryClient.invalidateQueries({ queryKey: sessionKey(s._id) }); // 열어 둔 대화의 제목도
    } catch (err) {
      toast.error(err.response?.data?.message || '제목을 바꾸지 못했습니다.');
    }
  };
  const handleDelete = async (s) => {
    if (!(await confirm(DELETE_CONFIRM))) return;
    try {
      await chatAPI.deleteSession(s._id);
      removedSessions.current.add(String(s._id));
      setOlderSessions((cur) => cur.filter((x) => x._id !== s._id));
      queryClient.removeQueries({ queryKey: sessionKey(s._id) });
      queryClient.invalidateQueries({ queryKey: ['chatSessions'] });
      queryClient.invalidateQueries({ queryKey: ['history'] });
      if (s._id === sessionId) navigate('/chat', { replace: true });
    } catch (err) {
      toast.error(err.response?.data?.message || '대화를 지우지 못했습니다.');
    }
  };
  const handleAttachResult = (image) => {
    setAttachments((cur) => addAttachments(cur, [image]));
    setPanelOpen(false);
  };

  const sessionList = (
    <ChatSessionList
      sessions={sessions}
      activeId={sessionId}
      loading={sessionsQuery.isLoading}
      onSelect={handleSelect}
      onNew={handleNew}
      onRename={handleRename}
      onDelete={handleDelete}
      hasMore={hasMoreSessions}
      loadingMore={loadingMore}
      onLoadMore={loadMoreSessions}
    />
  );
  const jobPanel = (
    <ChatJobPanel partner={partner} jobs={jobs} onAttach={handleAttachResult} canAttach={attachments.length < MAX_CHAT_ATTACHMENTS} />
  );

  const noBoards = !boardsQuery.isLoading && !boardsQuery.isError && boards.length === 0;
  const notFound = !!sessionId && sessionQuery.error?.response?.status === 404;
  // 대화를 한 번도 못 읽은 채 난 오류 (서버 장애·연결 끊김) — 없는 대화로 보이지 않게 따로 알린다
  const loadFailed = !!sessionId && !liveHere && sessionQuery.isError && !notFound && !detail;
  const loadingSession = !!sessionId && !liveHere && sessionQuery.isLoading;
  const waiting = liveHere && !(lastRow?.kind === 'bubble' && lastRow.role === 'assistant');
  // 다른 대화가 받는 중이어도 이 대화로는 보낼 수 있다. 화면 전체의 동시 스트림 수에만 상한이 있다
  const liveFull = !liveHere && liveCount(lives) >= MAX_LIVE_TURNS;
  // 대화 상대 작업판을 쓸 수 없게 된 대화는 읽기만 된다 — 서버가 새 메시지를 거절한다 (#1444)
  const partnerGone = isPartnerGone(session);
  const composerDisabled = liveHere || liveFull || busy || notFound || loadFailed || loadingSession || partnerGone || (!sessionId && !board);
  const title = session?.title || (sessionId ? '' : '새 대화');

  let center;
  if (notFound) {
    center = (
      <EmptyState
        icon={<ForumOutlined />}
        title="대화를 찾을 수 없습니다"
        description="지워졌거나 다른 계정의 대화입니다."
        action={<Button variant="outlined" onClick={handleNew}>새 대화</Button>}
      />
    );
  } else if (loadFailed) {
    center = (
      <Alert severity="error" sx={{ m: 'auto' }} action={<Button color="inherit" size="small" onClick={() => sessionQuery.refetch()}>다시 시도</Button>}>
        대화를 불러오지 못했습니다.
      </Alert>
    );
  } else if (!sessionId && noBoards) {
    const hasText = (boardsQuery.data?.textWorkboards || 0) > 0;
    center = (
      <EmptyState
        icon={<SmartToyOutlined />}
        title="대화 상대로 쓸 작업판이 없습니다"
        description={[
          hasText
            ? '텍스트 작업판은 있지만 채팅에 쓸 수 있는 것이 없습니다. 채팅은 OpenAI · OpenAI Compatible · Gemini 서버의 텍스트 작업판 가운데 기본 모델이 정해졌거나 모델을 고를 수 있는 판과 할 수 있습니다.'
            : '채팅은 텍스트(LLM) 작업판과 합니다. OpenAI · OpenAI Compatible · Gemini 서버에 텍스트 작업판을 만들고 기본 모델을 정해 주세요.',
          isAdmin ? '' : '작업판은 관리자가 만듭니다 — 관리자에게 요청하세요.',
        ].filter(Boolean).join(' ')}
        action={isAdmin ? <Button variant="contained" onClick={() => navigate('/admin/workboards/new')}>작업판 만들기</Button> : null}
      />
    );
  } else if (loadingSession || (!sessionId && boardsQuery.isLoading)) {
    center = <Box sx={{ display: 'grid', placeItems: 'center', flex: 1 }}><CircularProgress size={24} /></Box>;
  } else if (rows.length === 0) {
    center = (
      <Box sx={{ m: 'auto', textAlign: 'center', maxWidth: 420, px: 4 }}>
        <ForumOutlined sx={{ fontSize: 36, color: 'text.tertiary', mb: 2 }} />
        <Typography sx={{ fontWeight: 700, mb: 1 }}>무엇을 만들까요?</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          “고양이 그림 그려 줘”처럼 말하면 알맞은 작업판을 골라 만듭니다. 이미지를 붙이고 “영상으로 만들어 줘”라고 해도 됩니다.
          만든 것은 작업 히스토리와 내 콘텐츠에 그대로 남습니다.
        </Typography>
      </Box>
    );
  } else {
    center = (
      <>
        {rows.map((row, i) => (row.kind === 'tools'
          ? <ChatToolSteps key={i} steps={row.steps} />
          : (
            <ChatBubble
              key={i}
              role={row.role}
              content={row.content}
              attachments={row.attachments}
              markdown={row.role === 'assistant'}
              streaming={liveHere && i === rows.length - 1 && row.role === 'assistant'}
              streamingText={row.content}
            />
          )))}
        {(waiting || busy) && <ChatBubble role="assistant" streaming streamingText="" />}
        {!liveHere && session?.status === 'failed' && session.error?.message && (
          <Alert severity="error" sx={{ alignSelf: 'stretch' }}>
            응답을 받지 못했습니다 — {session.error.message}
          </Alert>
        )}
      </>
    );
  }

  return (
    <Box
      ref={rootRef}
      sx={{
        display: 'flex', minWidth: 0, height: height ? `${height}px` : '70vh',
        mb: { sm: -8 }, // 셸의 아래 여백(48px)을 다른 변과 같은 16px 로 — 채팅은 화면을 끝까지 쓴다
        border: 1, borderColor: 'divider', borderRadius: 3, overflow: 'hidden', bgcolor: 'background.default',
      }}
    >
      {listInline ? (
        <Box sx={{ width: 248, flex: '0 0 auto', borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper', minHeight: 0 }}>
          {sessionList}
        </Box>
      ) : (
        <Drawer open={listOpen} onClose={() => setListOpen(false)} PaperProps={{ sx: { width: 280 } }}>{sessionList}</Drawer>
      )}

      <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 3, py: 2, borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper', minHeight: 52 }}>
          {!listInline && (
            <Tooltip title="대화 목록">
              <IconButton aria-label="대화 목록" onClick={() => setListOpen(true)}><MenuOpen /></IconButton>
            </Tooltip>
          )}
          <Typography noWrap component="h1" sx={{ fontSize: 15, fontWeight: 700, flex: 1, minWidth: 0 }}>{title}</Typography>
          {!sessionId && boards.length > 0 && (
            <TextField
              select size="small" label="대화 상대" value={board?._id || ''}
              onChange={(e) => setBoardChoice(e.target.value)}
              disabled={liveHere}
              sx={{ minWidth: { xs: 72, sm: 140 }, maxWidth: { xs: 170, sm: 260 }, flexShrink: 1 }}
            >
              {boards.map((b) => (
                <MenuItem key={b._id} value={b._id}>{b.name}</MenuItem>
              ))}
            </TextField>
          )}
          {!sessionId && board?.canChooseModel && (
            <Tooltip title={newChatModel ? `모델: ${newChatModel}${chosenModel ? '' : ' (작업판 기본값)'} — 눌러서 바꾸기` : '이 작업판에는 기본 모델이 없습니다 — 모델을 골라 주세요'}>
              <Chip
                icon={<TuneOutlined />}
                label={newChatModel ? modelLabel(newChatModel) : '모델 고르기'}
                color={newChatModel ? 'default' : 'warning'}
                variant="outlined"
                onClick={() => setModelPickerOpen(true)}
                onDelete={chosenModel && board.model ? () => setModelChoices((all) => withModelChoice(all, board, '')) : undefined}
                disabled={liveHere}
                aria-label="새 대화의 모델"
                sx={{ maxWidth: { xs: 120, sm: 220 }, minWidth: 0, flexShrink: 1 }}
              />
            </Tooltip>
          )}
          {!panelInline && (
            <Tooltip title="작업 상황">
              <IconButton aria-label="작업 상황" onClick={() => setPanelOpen(true)}>
                <Badge color="primary" badgeContent={activeJobs}>
                  <ViewSidebarOutlined />
                </Badge>
              </IconButton>
            </Tooltip>
          )}
        </Box>

        <Box ref={threadRef} sx={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3, p: { xs: 3, sm: 5 } }}>
          {center}
        </Box>

        {!sessionId && board?.canChooseModel && (
          <MetadataPickerModal
            kind="model"
            title="새 대화의 모델"
            open={modelPickerOpen}
            onClose={() => setModelPickerOpen(false)}
            workboardId={board._id}
            serverId={board.server?._id}
            mode="select-single"
            selectedItem={newChatModel}
            onPrimary={(item) => {
              if (!item?.filename) return;
              setModelChoices((all) => withModelChoice(all, board, item.filename));
              setModelPickerOpen(false);
            }}
          />
        )}
        <ChatComposer
          text={text}
          onTextChange={setText}
          attachments={attachments}
          onAttachmentsChange={setAttachments}
          onSend={handleSend}
          disabled={composerDisabled}
          placeholder={partnerGone ? PARTNER_GONE_TEXT : busy || liveHere ? '응답을 받는 중입니다…' : liveFull ? `다른 대화 ${MAX_LIVE_TURNS}개가 응답을 받는 중입니다 — 하나가 끝나면 보낼 수 있습니다` : (listInline ? '메시지를 입력하세요 (Enter 로 보내기, Shift+Enter 로 줄바꿈)' : '메시지를 입력하세요')}
          visionNote={partnerSeesImages === false ? '대화 상대는 이미지를 직접 보지 못합니다 — 붙인 이미지는 생성 작업의 입력으로 쓰입니다.' : ''}
        />
      </Box>

      {panelInline ? (
        <Box sx={{ width: 320, flex: '0 0 auto', borderLeft: 1, borderColor: 'divider', bgcolor: 'background.default', minHeight: 0 }}>
          {jobPanel}
        </Box>
      ) : (
        <Drawer anchor="right" open={panelOpen} onClose={() => setPanelOpen(false)} PaperProps={{ sx: { width: 320, maxWidth: '88vw' } }}>
          {jobPanel}
        </Drawer>
      )}
    </Box>
  );
}
