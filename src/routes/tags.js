const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth } = require('../middleware/auth');
const Tag = require('../models/Tag');
const GeneratedImage = require('../models/GeneratedImage');
const UploadedImage = require('../models/UploadedImage');
const PromptData = require('../models/PromptData');
const { escapeRegex } = require('../utils/escapeRegex');
const { logError } = require('../utils/logError');
const router = express.Router();

// Builtin (well-known name) 태그 조회 / 자동 생성 헬퍼 (#400 — flag-free).
// 시스템은 특별한 flag 대신 NAME 으로 사용자의 태그를 찾고, 없으면 자동 생성한다.
async function ensureBuiltinTag(userId, name, color = '#1976d2') {
  let tag = await Tag.findOne({ userId, name });
  if (!tag) {
    tag = await Tag.create({
      userId,
      createdBy: userId,
      name,
      color,
    });
  }
  return tag;
}

const { BUILTIN_TAG_NAMES, BUILTIN_TAG_META } = require('../constants/builtinTags');
const { validateBody, tagCreateSchema, tagUpdateSchema } = require('../utils/validation');
const { isBuiltinTagName } = require('../services/deletionGuards');
const { removeTagFromOwnedItems } = require('../services/tagCleanup');
const { promptDataShown } = require('../services/mediaById');

// 세계관 역할 태그 (#396) — 이제는 단순히 name="세계관" 인 태그 조회/생성 (#400 일반화)
router.get('/worldview', requireAuth, async (req, res) => {
  try {
    const meta = BUILTIN_TAG_META[BUILTIN_TAG_NAMES.WORLDVIEW];
    const tag = await ensureBuiltinTag(req.user._id, BUILTIN_TAG_NAMES.WORLDVIEW, meta.color);
    res.json({ tag });
  } catch (error) {
    logError(`Worldview tag fetch error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// 시스템 프롬프트 역할 태그 (#400)
router.get('/system-prompt', requireAuth, async (req, res) => {
  try {
    const meta = BUILTIN_TAG_META[BUILTIN_TAG_NAMES.SYSTEM_PROMPT];
    const tag = await ensureBuiltinTag(req.user._id, BUILTIN_TAG_NAMES.SYSTEM_PROMPT, meta.color);
    res.json({ tag });
  } catch (error) {
    logError(`System prompt tag fetch error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// 일반 — name 으로 builtin / custom 무관하게 찾거나 생성
router.get('/by-name/:name', requireAuth, async (req, res) => {
  try {
    const name = req.params.name?.trim();
    if (!name) return res.status(400).json({ message: 'name 필수' });
    const tag = await ensureBuiltinTag(req.user._id, name);
    res.json({ tag });
  } catch (error) {
    logError(`Tag by-name fetch error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/', requireAuth, async (req, res) => {
  try {
    const { search, limit = 50 } = req.query;
    
    const filter = { userId: req.user._id };
    if (search) {
      filter.name = { $regex: escapeRegex(search), $options: 'i' };
    }
    
    const tags = await Tag.find(filter)
      .sort({ usageCount: -1, name: 1 })
      .limit(parseInt(limit));
    
    res.json({ tags });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.post('/', requireAuth, validateBody(tagCreateSchema), async (req, res) => {
  try {
    const { name, color } = req.body;
    
    if (!name || !name.trim()) {
      return res.status(400).json({ message: 'Tag name is required' });
    }
    
    const existingTag = await Tag.findOne({ 
      userId: req.user._id,
      name: name.trim().toLowerCase() 
    });
    if (existingTag) {
      return res.status(400).json({ message: 'Tag already exists' });
    }
    
    const tag = new Tag({
      name: name.trim().toLowerCase(),
      userId: req.user._id,
      color: color || '#1976d2',
      createdBy: req.user._id
    });
    
    await tag.save();
    
    res.status(201).json({ tag });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.put('/:id', requireAuth, validateBody(tagUpdateSchema), async (req, res) => {
  try {
    const { name, color } = req.body;
    
    const tag = await Tag.findOne({ _id: req.params.id, userId: req.user._id });
    if (!tag) {
      return res.status(404).json({ message: 'Tag not found' });
    }

    if (tag.isProjectTag) {
      return res.status(400).json({ message: '프로젝트 태그는 프로젝트에서 관리합니다' });
    }

    const oldName = tag.name;

    // 기본 태그는 시스템이 이름으로 찾아 쓴다 — 이름을 바꾸면 그 태그의 문서가 주입되지 않는다 (#1316). 색은 바꿀 수 있다
    if (isBuiltinTagName(oldName) && name && name.trim().toLowerCase() !== oldName) {
      return res.status(400).json({ message: `"${oldName}" 은 기본 태그라 이름을 바꿀 수 없습니다. 이 이름으로 문서를 찾아 넣습니다` });
    }
    
    if (name && name.trim() !== oldName) {
      const existingTag = await Tag.findOne({ 
        userId: req.user._id,
        name: name.trim().toLowerCase(),
        _id: { $ne: req.params.id }
      });
      if (existingTag) {
        return res.status(400).json({ message: 'Tag name already exists' });
      }
      tag.name = name.trim().toLowerCase();
    }
    
    if (color) {
      tag.color = color;
    }
    
    await tag.save();
    
    res.json({ tag, message: 'Tag updated successfully' });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const tag = await Tag.findOne({ _id: req.params.id, userId: req.user._id });
    if (!tag) {
      return res.status(404).json({ message: 'Tag not found' });
    }

    if (tag.isProjectTag) {
      return res.status(400).json({ message: '프로젝트 태그는 프로젝트 삭제를 통해서만 삭제할 수 있습니다' });
    }

    // 기본 태그는 지우지 않는다 — 지우면 그 태그가 붙은 문서가 조용히 주입되지 않는다 (#1316)
    if (isBuiltinTagName(tag.name)) {
      return res.status(400).json({ message: `"${tag.name}" 은 기본 태그라 지울 수 없습니다. 이 이름으로 문서를 찾아 넣습니다` });
    }

    // 태그를 달 수 있는 모든 종류에서 뗀다 (예전에는 이미지 · 프롬프트 데이터에서만 뗐다)
    await removeTagFromOwnedItems(req.user._id, tag._id);

    await Tag.findByIdAndDelete(req.params.id);
    
    res.json({ message: 'Tag deleted and removed from all items' });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/search', requireAuth, async (req, res) => {
  try {
    const { tags, limit = 20 } = req.query;
    
    if (!tags) {
      return res.status(400).json({ message: 'Tags parameter is required' });
    }
    
    const tagIds = tags.split(',').filter(id => id.trim());
    
    const [generatedImages, uploadedImages, promptData] = await Promise.all([
      GeneratedImage.find({ userId: req.user._id, tags: { $in: tagIds } })
        .populate('tags', 'name color')
        .select('url originalName metadata tags createdAt generationParams.prompt')
        .sort({ createdAt: -1 })
        .limit(parseInt(limit)),
      
      UploadedImage.find({ userId: req.user._id, tags: { $in: tagIds } })
        .populate('tags', 'name color')
        .select('url originalName metadata tags createdAt')
        .sort({ createdAt: -1 })
        .limit(parseInt(limit)),
      
      PromptData.find({ createdBy: req.user._id, tags: { $in: tagIds } })
        .populate('tags', 'name color')
        .select('name memo prompt representativeImage tags createdAt')
        .sort({ createdAt: -1 })
        .limit(parseInt(limit))
    ]);
    
    res.json({
      results: {
        generatedImages,
        uploadedImages,
        promptData: await promptDataShown(req.user._id, promptData)
      }
    });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/my', requireAuth, async (req, res) => {
  try {
    const tags = await Tag.find({ userId: req.user._id })
      .sort({ usageCount: -1 })
      .limit(50);
    
    const totalTags = await Tag.countDocuments({ userId: req.user._id });
    
    res.json({ tags, totalTags });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

module.exports = router;
