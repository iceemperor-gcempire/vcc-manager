const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth, requireAdmin, userHasProjectAccess } = require('../middleware/auth');
const UploadedText = require('../models/UploadedText');
const Project = require('../models/Project');
const GeneratedText = require('../models/GeneratedText');
const ConversationJob = require('../models/ConversationJob');
const { findUploadedTextUsers, describeUsers } = require('../services/deletionGuards');
const { logError, val } = require('../utils/logError');
const { usableTagIds, resolveTagChangeForUserId, TagShapeError } = require('../services/tagAccess');
const { loadWorkboard } = require('../services/workboardUse');
const { attachBoards } = require('../services/attachedBoards');
const { MAX_CONTENT_LENGTH } = UploadedText;

const router = express.Router();

// 텍스트 컨텐츠 라우트 (#387).
// UploadedText: 직접 작성. GeneratedText: 대화에서 사용자 명시 저장.
// 이미지 라우트와 응답 shape 일치 (items + pagination).

// 프로젝트 태그로 조회할 때, 그 프로젝트에 접근 가능하면 **소유자의 문서까지** 보여준다 (#802).
//
// 문서는 UploadedText 로 개인 소유인데, 프로젝트를 그룹에 공유하면 그 안의 문서도 함께
// 보여야 한다 (공유 대상: 작업판 구성 · 문서 · 파이프라인). 소유자 것과 내 것만 포함하며,
// 같은 태그를 붙인 제3자의 문서는 포함하지 않는다 — 태그는 누구나 붙일 수 있으므로
// 태그만으로 공개 범위를 정하면 의도치 않은 노출이 생긴다.
async function widenForSharedProject(req, filter, tagList) {
  if (tagList.length === 0) return;
  const projects = await Project.find({ tagId: { $in: tagList } }).lean();
  const ownerIds = projects
    .filter((pr) => String(pr.userId) !== String(req.user._id))
    .filter((pr) => userHasProjectAccess(req.user, pr))
    .map((pr) => pr.userId);
  if (ownerIds.length === 0) return;
  filter.userId = { $in: [req.user._id, ...ownerIds] };
}

function buildListFilter(req) {
  const filter = { userId: req.user._id };
  const { tag, tags, search } = req.query;
  // 다중 태그 — AND 조건 (모두 포함). 콤마 분리 또는 배열.
  // 세계관 조회처럼 [projectTag, worldviewTag] 모두 포함하는 항목을 찾을 때 사용 (#396).
  let tagList = [];
  if (tags) {
    tagList = Array.isArray(tags) ? tags : String(tags).split(',').filter(Boolean);
  }
  if (tag) tagList.push(tag);
  if (tagList.length === 1) {
    filter.tags = tagList[0];
  } else if (tagList.length > 1) {
    filter.tags = { $all: tagList };
  }
  if (search) {
    const re = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: re }, { content: re }];
  }
  filter.__tagList = tagList;   // widenForSharedProject 에 넘기기 위한 임시 필드
  return filter;
}

function paginate(req, defaultLimit = 20) {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(parseInt(req.query.limit, 10) || defaultLimit, 100);
  return { page, limit, skip: (page - 1) * limit };
}

// ============================================================================
// UploadedText (직접 작성)
// ============================================================================

router.get('/uploaded', requireAuth, async (req, res) => {
  try {
    const filter = buildListFilter(req);
    const tagList = filter.__tagList; delete filter.__tagList;
    await widenForSharedProject(req, filter, tagList);
    const { page, limit, skip } = paginate(req);
    const [items, total] = await Promise.all([
      UploadedText.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('tags', 'name color isProjectTag')
        .lean(),
      UploadedText.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: {
        items,
        pagination: { current: page, pages: Math.ceil(total / limit), total },
      },
    });
  } catch (error) {
    logError(`UploadedText list error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/uploaded/:id', requireAuth, async (req, res) => {
  try {
    const item = await UploadedText.findById(req.params.id)
      .populate('tags', 'name color isProjectTag')
      .lean();
    if (!item) return res.status(404).json({ message: '찾을 수 없습니다.' });
    if (String(item.userId) !== String(req.user._id) && !req.user.isAdmin) {
      return res.status(403).json({ message: '접근 권한이 없습니다.' });
    }
    res.json({ success: true, data: item });
  } catch (error) {
    logError(`UploadedText get error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.post('/uploaded', requireAuth, async (req, res) => {
  try {
    const { title, content, tags } = req.body;
    if (typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ message: '본문은 비울 수 없습니다.' });
    }
    if (content.length > MAX_CONTENT_LENGTH) {
      return res.status(400).json({ message: `본문은 ${MAX_CONTENT_LENGTH.toLocaleString()}자 이하여야 합니다.` });
    }
    const item = await UploadedText.create({
      userId: req.user._id,
      title: typeof title === 'string' ? title.trim() : '',
      content,
      // 달 수 있는 태그만 단다 (#1428)
      tags: await usableTagIds(req.user, tags, 'uploaded text'),
    });
    res.status(201).json({ success: true, data: item });
  } catch (error) {
    if (error instanceof TagShapeError) return res.status(400).json({ message: error.message });
    logError(`UploadedText create error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.patch('/uploaded/:id', requireAuth, async (req, res) => {
  try {
    const item = await UploadedText.findById(req.params.id);
    if (!item) return res.status(404).json({ message: '찾을 수 없습니다.' });
    if (String(item.userId) !== String(req.user._id) && !req.user.isAdmin) {
      return res.status(403).json({ message: '수정 권한이 없습니다.' });
    }
    const { title, content, tags } = req.body;
    if (typeof title === 'string') item.title = title.trim();
    if (typeof content === 'string') {
      if (!content.trim()) return res.status(400).json({ message: '본문은 비울 수 없습니다.' });
      if (content.length > MAX_CONTENT_LENGTH) {
        return res.status(400).json({ message: `본문은 ${MAX_CONTENT_LENGTH.toLocaleString()}자 이하여야 합니다.` });
      }
      item.content = content;
    }
    // 새로 다는 태그만 확인하고, 풀려 나온 값만 문서에 쓴다 (#1428). 문서 주인 기준이다 — 관리자가 남의 문서를 고칠 수 있다
    if (Array.isArray(tags)) item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, 'uploaded text tags')).next;
    await item.save();
    const populated = await item.populate('tags', 'name color isProjectTag');
    res.json({ success: true, data: populated });
  } catch (error) {
    if (error instanceof TagShapeError) return res.status(400).json({ message: error.message });
    logError(`UploadedText update error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.delete('/uploaded/:id', requireAuth, async (req, res) => {
  try {
    const item = await UploadedText.findById(req.params.id);
    if (!item) return res.status(404).json({ message: '찾을 수 없습니다.' });
    if (String(item.userId) !== String(req.user._id) && !req.user.isAdmin) {
      return res.status(403).json({ message: '삭제 권한이 없습니다.' });
    }
    // 파이프라인 단계에 붙어 있는 문서는 지우지 않는다 — 지우면 그 단계가 문서 없이 돈다 (#1316)
    const users = await findUploadedTextUsers(item._id, { viewerId: req.user._id });
    if (users.inUse) {
      return res.status(409).json({
        message: `이 문서를 단계에 붙인 곳이 있어 지울 수 없습니다: ${describeUsers('파이프라인', users.pipelines)}. 그 단계에서 먼저 빼 주세요`,
        inUse: { pipelines: users.pipelines },
      });
    }
    await item.deleteOne();
    res.json({ success: true });
  } catch (error) {
    logError(`UploadedText delete error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// ============================================================================
// GeneratedText (대화에서 저장)
// ============================================================================

router.get('/generated', requireAuth, async (req, res) => {
  try {
    const filter = buildListFilter(req);
    const tagList = filter.__tagList; delete filter.__tagList;
    await widenForSharedProject(req, filter, tagList);
    const { page, limit, skip } = paginate(req);
    const [items, total] = await Promise.all([
      GeneratedText.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('tags', 'name color isProjectTag')
        .lean(),
      GeneratedText.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: {
        // 글에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437) — 공유 프로젝트 주인의 글이 섞여 있을 수 있다
        items: await attachBoards(req.user, items, 'label', ['workboardId']),
        pagination: { current: page, pages: Math.ceil(total / limit), total },
      },
    });
  } catch (error) {
    logError(`GeneratedText list error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/generated/:id', requireAuth, async (req, res) => {
  try {
    const item = await GeneratedText.findById(req.params.id)
      .populate('tags', 'name color isProjectTag')
      .lean();
    if (!item) return res.status(404).json({ message: '찾을 수 없습니다.' });
    if (String(item.userId) !== String(req.user._id) && !req.user.isAdmin) {
      return res.status(403).json({ message: '접근 권한이 없습니다.' });
    }
    res.json({ success: true, data: await attachBoards(req.user, item, 'label', ['workboardId']) });
  } catch (error) {
    logError(`GeneratedText get error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// 저장하는 글에 적는 작업판 (#1431) — 요청이 고른 판은 적어도 되는지 판정하고, 판정이 읽은 문서의 식별자를 적는다.
// 적을 수 없는 판(없다 · 접근할 수 없다 · 식별자 꼴이 아니다)은 적지 않는다 — 글은 그대로 저장한다
async function referableWorkboardId(user, raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const { workboard, block } = await loadWorkboard(user, raw, 'reference', { fields: '_id', lean: true });
  if (block) {
    console.log(`📝 저장하는 글의 작업판 참조를 뺐다 — ${val(block)}`);
    return undefined;
  }
  return workboard._id;
}

// 대화 메시지를 명시적으로 저장 → GeneratedText 생성.
// body: { conversationJobId, messageIndex } 또는 { content, model, ... } 직접 지정.
router.post('/generated', requireAuth, async (req, res) => {
  try {
    const { conversationJobId, messageIndex, tags } = req.body;
    let content, model, workboardId, sourcePrompt;

    if (conversationJobId && Number.isInteger(messageIndex)) {
      const conv = await ConversationJob.findById(conversationJobId).lean();
      if (!conv) return res.status(404).json({ message: '대화를 찾을 수 없습니다.' });
      if (String(conv.userId) !== String(req.user._id) && !req.user.isAdmin) {
        return res.status(403).json({ message: '대화에 접근 권한이 없습니다.' });
      }
      const msg = conv.messages?.[messageIndex];
      if (!msg) return res.status(400).json({ message: '메시지 인덱스가 유효하지 않습니다.' });
      if (msg.role !== 'assistant') return res.status(400).json({ message: 'assistant 메시지만 저장할 수 있습니다.' });
      // 도구 호출만 있는 assistant 메시지(채팅 대화, #1282)는 본문이 비어 있다 — 빈 텍스트를 만들지 않는다
      if (!msg.content || !String(msg.content).trim()) return res.status(400).json({ message: '내용이 없는 메시지는 저장할 수 없습니다.' });
      content = msg.content;
      model = conv.model;
      workboardId = conv.workboardId;
      // 같은 인덱스 직전의 user 메시지를 sourcePrompt 로
      for (let i = messageIndex - 1; i >= 0; i--) {
        if (conv.messages[i]?.role === 'user') { sourcePrompt = conv.messages[i].content; break; }
      }
    } else if (typeof req.body.content === 'string' && req.body.content.trim()) {
      content = req.body.content;
      model = req.body.model;
      workboardId = await referableWorkboardId(req.user, req.body.workboardId);
      sourcePrompt = req.body.sourcePrompt;
    } else {
      return res.status(400).json({ message: 'conversationJobId+messageIndex 또는 content 가 필요합니다.' });
    }

    const item = await GeneratedText.create({
      userId: req.user._id,
      conversationJobId: conversationJobId || undefined,
      messageIndex: Number.isInteger(messageIndex) ? messageIndex : undefined,
      content,
      model,
      workboardId: workboardId || undefined,
      sourcePrompt,
      // 달 수 있는 태그만 단다 (#1428)
      tags: await usableTagIds(req.user, tags, 'generated text'),
    });
    res.status(201).json({ success: true, data: item });
  } catch (error) {
    if (error instanceof TagShapeError) return res.status(400).json({ message: error.message });
    logError(`GeneratedText create error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.patch('/generated/:id', requireAuth, async (req, res) => {
  try {
    const item = await GeneratedText.findById(req.params.id);
    if (!item) return res.status(404).json({ message: '찾을 수 없습니다.' });
    if (String(item.userId) !== String(req.user._id) && !req.user.isAdmin) {
      return res.status(403).json({ message: '수정 권한이 없습니다.' });
    }
    const { tags } = req.body;
    // 새로 다는 태그만 확인하고, 풀려 나온 값만 문서에 쓴다 (#1428). 문서 주인 기준이다 — 관리자가 남의 문서를 고칠 수 있다
    if (Array.isArray(tags)) item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, 'generated text tags')).next;
    await item.save();
    const populated = await item.populate('tags', 'name color isProjectTag');
    res.json({ success: true, data: populated });
  } catch (error) {
    if (error instanceof TagShapeError) return res.status(400).json({ message: error.message });
    logError(`GeneratedText update error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.delete('/generated/:id', requireAuth, async (req, res) => {
  try {
    const item = await GeneratedText.findById(req.params.id);
    if (!item) return res.status(404).json({ message: '찾을 수 없습니다.' });
    if (String(item.userId) !== String(req.user._id) && !req.user.isAdmin) {
      return res.status(403).json({ message: '삭제 권한이 없습니다.' });
    }
    await item.deleteOne();
    res.json({ success: true });
  } catch (error) {
    logError(`GeneratedText delete error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

module.exports = router;
