const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const ConversationJob = require('../models/ConversationJob');
const { excludeSequenceStepJobs } = require('../utils/historyFilters');
const { toConversationListItem, withoutThoughts } = require('../utils/conversationView');

const { deleteConversationById } = require('../services/historyDeletion');
const { withConversationListFields } = require('../services/historyItems');
const { attachBoards } = require('../services/attachedBoards');
const { logError } = require('../utils/logError');
const router = express.Router();

// 텍스트(LLM) 대화 히스토리 (#373).
// Phase 1: 단문 Q&A 조회 / 삭제. Phase 2 에서 멀티턴 append 추가 예정.

// GET /my — 내 대화 히스토리 (페이징)
router.get('/my', requireAuth, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 100);
    const skip = (page - 1) * limit;

    const filter = excludeSequenceStepJobs({ userId: req.user._id });
    const [items, total] = await Promise.all([
      withConversationListFields(ConversationJob.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)),
      ConversationJob.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        // 도구 결과 본문은 목록에서 줄인다 (#1282). 대화에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437)
        conversations: await attachBoards(req.user, items.map(toConversationListItem), 'label', ['workboardId']),
        pagination: {
          current: page,
          pages: Math.ceil(total / limit),
          total,
        },
      },
    });
  } catch (error) {
    logError(`Conversation list error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// (admin) GET /all — 전체 대화 (페이징)
// 주의: `/:id` 보다 먼저 등록해야 함 — 뒤에 두면 `/all` 이 `/:id` 에 잡혀 도달 불가 (#687)
router.get('/all', requireAdmin, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      ConversationJob.find({})
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('workboardId', 'name workboardType outputFormat')
        .populate('userId', 'email nickname')
        .lean(),
      ConversationJob.countDocuments({}),
    ]);
    res.json({
      success: true,
      data: {
        conversations: items.map(toConversationListItem), // 도구 결과 본문은 목록에서 줄인다 (#1282)
        pagination: { current: page, pages: Math.ceil(total / limit), total },
      },
    });
  } catch (error) {
    logError(`Conversation admin list error:`, error);
    res.status(500).json({ message: error.message });
  }
});

// GET /:id — 단일 대화 상세
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const item = await ConversationJob.findById(req.params.id).lean();
    if (!item) {
      return res.status(404).json({ message: '대화를 찾을 수 없습니다.' });
    }
    // 본인 또는 admin 만 조회 가능
    if (!req.user.isAdmin && String(item.userId) !== String(req.user._id)) {
      return res.status(403).json({ message: '접근 권한이 없습니다.' });
    }
    // 모델의 생각 단계는 응답에 싣지 않고 (#1406), 대화에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437)
    res.json({ success: true, data: await attachBoards(req.user, withoutThoughts(item), 'label', ['workboardId']) });
  } catch (error) {
    logError(`Conversation get error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// DELETE /:id — 삭제 (본인 또는 admin). 규칙은 services/historyDeletion 에 있다 — 채팅 화면의 삭제 · 히스토리 일괄 삭제와 같다
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const out = await deleteConversationById(req.params.id, req.user);
    if (!out.ok) return res.status(out.status).json({ message: out.reason });
    res.json({ success: true });
  } catch (error) {
    logError(`Conversation delete error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

module.exports = router;
