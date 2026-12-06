/**
 * 요청으로 받은 태그 식별자를 푸는 곳 (#1428).
 *
 * 달 수 있는 태그는 둘이다 — 내 태그, 그리고 내가 읽을 수 있는 프로젝트의 태그 (공유 프로젝트의 독자는 결과물에 그 프로젝트의
 * 태그를 단다, #923). 받는 자리(콘텐츠를 만들고 고치는 라우트 · 대기열 입구)는 요청 값을 문서에 쓰기 전에 여기를 지나고,
 * **여기서 나온 값만** 문서에 쓴다. 받는 자리 목록은 requestIdsGuard.test.js 가 고정한다.
 *
 *   - **누구 기준인가 — 그 문서의 주인이다.** 받는 자리 대부분은 요청한 사람이 곧 주인이다. 아닌 자리(관리자가 남의 문서를 고친다 ·
 *     남의 작업을 다시 돌린다)는 주인의 식별자로 푼다 (…ForUserId)
 *   - 목록 안에 식별자 꼴이 아닌 값이 섞여 있으면 요청을 받지 않는다 (TagShapeError, 400) — 건너뛰지 않는다.
 *     목록이 아닌 값은 전부터 "태그 없음"으로 읽었고 그대로 둔다
 *   - 꼴은 맞는데 달 수 없는 식별자(남의 태그 · 없는 태그)는 달지 않고 개수를 로그에 남긴다. 요청을 거절하지는 않는다 —
 *     이어받은 작업의 태그처럼, 그 사이 지워졌거나 공유가 풀린 태그가 섞여 올 수 있다
 *   - 문서의 태그를 고칠 때는 **새로 다는 것만** 확인한다. 이미 달려 있던 태그는 그대로 둘 수 있고 뗄 수 있다
 */
const mongoose = require('mongoose');
const Tag = require('../models/Tag');
const Project = require('../models/Project');
const User = require('../models/User');
const { buildProjectAccessFilter } = require('../middleware/auth');
const { logFields, val } = require('../utils/logError');

// 로그에 남기는 걸러진 식별자 수의 상한
const LOGGED_IDS = 10;

// 사용자에게 돌려주는 문구 — 받는 자리가 다른 오류로 바꿔 던질 때도 이 상수를 쓴다 (오류의 문구를 옮겨 적지 않는다)
const TAG_SHAPE_MESSAGE = '태그 값의 형식이 올바르지 않습니다';

/** 요청을 고치면 되는 검증 실패다 (400) */
class TagShapeError extends Error {
  constructor() {
    super(TAG_SHAPE_MESSAGE);
    this.name = 'TagShapeError';
    this.status = 400;
  }
}

/**
 * 요청 값을 식별자 글자로 — 온 순서대로, 겹치지 않게. 화면은 태그 문서를 통째로 돌려보내기도 한다 ({ _id, name, color }).
 * 목록이 아닌 값은 "태그 없음"이다.
 * @throws {TagShapeError} 목록 안에 식별자 꼴이 아닌 값이 있으면
 */
function tagIdsIn(requested) {
  if (!Array.isArray(requested)) return [];
  const ids = [];
  for (const raw of requested) {
    const isDoc = raw && typeof raw === 'object' && !(raw instanceof mongoose.Types.ObjectId) && raw._id !== undefined;
    const value = isDoc ? raw._id : raw;
    if (!mongoose.isObjectIdOrHexString(value)) throw new TagShapeError();
    const id = String(value).toLowerCase();
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * 요청으로 받은 태그 가운데 이 사용자의 문서에 달 수 있는 것.
 * @param {{ _id, isAdmin?: boolean, groupIds?: Array }} user 문서의 주인 (req.user 꼴)
 * @param {Array} requested 요청 값 — 식별자 글자 · ObjectId · 태그 문서
 * @param {string} label 로그에 남길 받는 자리 이름
 * @returns {Promise<string[]>} 식별자 글자 (요청 순서)
 * @throws {TagShapeError}
 */
async function usableTagIds(user, requested, label) {
  const ids = tagIdsIn(requested);
  if (ids.length === 0) return [];
  let usable = [];
  if (user?._id) {
    const tags = await Tag.find({ _id: { $in: ids } }).select('_id userId').lean();
    const mine = new Set(tags.filter((tag) => String(tag.userId) === String(user._id)).map((tag) => String(tag._id)));
    const others = tags.filter((tag) => !mine.has(String(tag._id))).map((tag) => String(tag._id));
    let readable = new Set();
    if (others.length > 0) {
      // 남의 태그는 내가 읽을 수 있는 프로젝트의 태그일 때만
      const projects = await Project.find({ tagId: { $in: others }, ...buildProjectAccessFilter(user) }).select('tagId').lean();
      readable = new Set(projects.map((project) => String(project.tagId)));
    }
    usable = ids.filter((id) => mine.has(id) || readable.has(id));
  }
  const dropped = ids.filter((id) => !usable.includes(id));
  // 0 일 때도 남긴다 — 걸러진 것이 없는 것과 돌지 않은 것을 구분한다. 걸러진 식별자는 상한까지만
  console.log(`[tagAccess] ${val(label)}: ${logFields({
    asked: ids.length, usable: usable.length, dropped: dropped.length, droppedIds: dropped.slice(0, LOGGED_IDS).join(','),
  })}`);
  return usable;
}

/** 주인의 식별자만 아는 자리에서 — 그 사용자를 읽는다. 없는 사용자면 아무것도 달 수 없다 */
async function ownerOf(userId) {
  return userId ? User.findById(userId).select('_id isAdmin groupIds').lean() : null;
}

/**
 * 주인의 식별자로 푼다 (대기열 입구 · 워커 — 작업 주인).
 * @returns {Promise<string[]>}
 * @throws {TagShapeError}
 */
async function usableTagIdsForUserId(userId, requested, label) {
  if (tagIdsIn(requested).length === 0) return [];
  return usableTagIds(await ownerOf(userId), requested, label);
}

/**
 * 문서의 태그를 요청 값으로 바꿀 때 — 새로 다는 태그만 확인한다.
 * @param {{ _id, isAdmin?: boolean, groupIds?: Array }} user 문서의 주인
 * @param {Array} currentTags 문서에 지금 달린 태그
 * @returns {Promise<{ next: string[], added: string[], removed: string[] }>} next 를 문서에 쓴다. added · removed 는 사용 횟수용
 * @throws {TagShapeError}
 */
async function resolveTagChange(user, currentTags, requested, label) {
  const current = (currentTags || []).map((tag) => String(tag && tag._id ? tag._id : tag).toLowerCase());
  const wanted = tagIdsIn(requested);
  const fresh = wanted.filter((id) => !current.includes(id));
  const added = fresh.length > 0 ? await usableTagIds(user, fresh, label) : [];
  return {
    next: wanted.filter((id) => current.includes(id) || added.includes(id)),
    added,
    removed: current.filter((id) => !wanted.includes(id)),
  };
}

/** 주인의 식별자로 — 고치는 사람이 주인이 아닐 수 있는 자리에서 (관리자가 남의 문서를 고친다) */
async function resolveTagChangeForUserId(userId, currentTags, requested, label) {
  // 요청에 태그가 없으면(전부 뗀다) 주인을 읽을 일이 없다
  const owner = tagIdsIn(requested).length > 0 ? await ownerOf(userId) : null;
  return resolveTagChange(owner, currentTags, requested, label);
}

module.exports = { usableTagIds, usableTagIdsForUserId, resolveTagChange, resolveTagChangeForUserId, TagShapeError, TAG_SHAPE_MESSAGE };
