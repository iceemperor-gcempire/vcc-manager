const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth } = require('../middleware/auth');
const { listHistory, countHistory, parseListQuery, HistoryQueryError } = require('../services/historyList');
const { bulkDelete, parseBulkDelete, HistoryDeleteError } = require('../services/historyDeletion');
const { attachBoards } = require('../services/attachedBoards');
const { HISTORY_KINDS } = require('../models/HistoryEntry');
const { misplacedFlag } = require('../utils/booleanFlag');
const { logError, val } = require('../utils/logError');

const router = express.Router();

// 통합 작업 히스토리 (#1348). 생성 작업 · 대화 · 채팅 · 파이프라인 실행을 한 목록으로 준다.
// 본인 것만 본다 — 조건의 주인은 요청 값이 아니라 로그인한 사용자다.

const fail = (res, error, label) => {
  if (error instanceof HistoryQueryError || error instanceof HistoryDeleteError) return res.status(400).json({ success: false, message: error.message });
  logError(`${val(label)}:`, error);
  return res.status(500).json({ success: false, message: internalErrorMessage(error) });
};

// GET / — 한 쪽. type(image|video|audio|text|pipeline) · q(검색어) · before(앞 응답의 nextBefore) · limit(1~100, 기본 20)
router.get('/', requireAuth, async (req, res) => {
  try {
    const data = await listHistory(req.user._id, parseListQuery(req.query));
    // 줄마다의 원본(작업 · 대화)에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437)
    res.json({ success: true, data: { ...data, items: await attachBoards(req.user, data.items, 'label', ['item.workboardId']) } });
  } catch (error) {
    fail(res, error, 'History list error');
  }
});

// GET /counts — 탭별 실제 건수. q 로 검색어를 주면 그 안에서 센다
router.get('/counts', requireAuth, async (req, res) => {
  try {
    const { q } = parseListQuery({ q: req.query.q });
    res.json({ success: true, data: { counts: await countHistory(req.user._id, { q }) } });
  } catch (error) {
    fail(res, error, 'History counts error');
  }
});

// POST /bulk-delete — 히스토리에서 고른 것을 지운다. 종류가 섞여도 된다.
//   body: { items: [{ kind, id }] (1~200개), deleteContent?: boolean (생성 작업의 결과물도 지울지) }
// 본인 것만 지운다. 형식이 틀린 요청은 아무것도 지우지 않고 400. 건별로 못 지운 것(진행 중 등)은 사유와 함께 돌려준다
router.post('/bulk-delete', requireAuth, async (req, res) => {
  try {
    // 플래그를 쿼리에 보내면 무시하지 않고 거절한다 — 본문 기본값(거짓)으로 읽고 지워 버리지 않게 (#1323 과 같다)
    const misplaced = misplacedFlag(req.query, 'deleteContent', '본문');
    if (misplaced) return res.status(400).json({ success: false, message: misplaced });
    const request = parseBulkDelete(req.body, HISTORY_KINDS);
    res.json({ success: true, data: await bulkDelete(req.user, request) });
  } catch (error) {
    fail(res, error, 'History bulk delete error');
  }
});

module.exports = router;
