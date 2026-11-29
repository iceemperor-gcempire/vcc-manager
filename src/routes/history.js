const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { listHistory, countHistory, parseListQuery, HistoryQueryError } = require('../services/historyList');

const router = express.Router();

// 통합 작업 히스토리 (#1348). 생성 작업 · 대화 · 채팅 · 파이프라인 실행을 한 목록으로 준다.
// 본인 것만 본다 — 조건의 주인은 요청 값이 아니라 로그인한 사용자다.

const fail = (res, error, label) => {
  if (error instanceof HistoryQueryError) return res.status(400).json({ success: false, message: error.message });
  console.error(`${label}:`, error);
  return res.status(500).json({ success: false, message: error.message });
};

// GET / — 한 쪽. type(image|video|audio|text|pipeline) · q(검색어) · before(앞 응답의 nextBefore) · limit(1~100, 기본 20)
router.get('/', requireAuth, async (req, res) => {
  try {
    const data = await listHistory(req.user._id, parseListQuery(req.query));
    res.json({ success: true, data });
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

module.exports = router;
