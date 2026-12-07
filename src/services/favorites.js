// 즐겨찾기 (#1216 · #1431) — 작업판과 프로젝트가 같은 규칙을 쓴다. 종류는 아래 표에 적는다.
//
// 규칙은 셋이다.
//  1. 지금 볼 수 있는 것만 싣는다. 볼 수 없게 된 것(권한이 거둬진 것 · 꺼진 판)은 저장 목록에 남겨 두고 싣지만 않는다 —
//     다시 볼 수 있게 되면 그대로 돌아온다. 지워진 것은 저장 목록에서도 뺀다.
//     **지워졌는가는 문서가 있고 없고로 읽지 않는다** — 볼 수 없는 것은 문서를 돌려받지 못할 수 있다 (작업판 판정은 접근할 수
//     없는 판의 문서를 내주지 않는다). 종류마다 "지워졌다"를 따로 답한다 (gone)
//  2. 빼기는 늘 된다 — 볼 수 없게 된 것도 뺄 수 있다
//  3. 넣는 것은 볼 수 있는 것만, 개수 제한은 지금 보이는 것으로 센다 — 감춰진 것이 칸을 차지하지 않는다
//
// "볼 수 있는가"는 종류마다 이미 있는 판정을 쓴다: 작업판은 여는 판정(workboardUse), 프로젝트는 프로젝트 접근 판정.
// 사용자 문서의 즐겨찾기 칸을 읽고 쓰는 코드는 이 파일에만 둔다 (넣고 빼는 것은 한 번의 갱신으로 한다 —
// 문서를 읽어 고친 뒤 통째로 저장하지 않는다).

const User = require('../models/User');
const Project = require('../models/Project');
const { userHasProjectAccess } = require('../middleware/auth');
const { loadWorkboard, loadWorkboards } = require('./workboardUse');
const { val } = require('../utils/logError');

const OBJECT_ID = /^[a-f0-9]{24}$/i;

// 판정에만 쓰는 읽기 — 개수를 세거나 넣어도 되는지 볼 때는 이 칸만 읽는다
const WORKBOARD_JUDGED = 'isActive allowedGroupIds';
const PROJECT_JUDGED = 'userId isPublic allowedGroupIds';

/**
 * 종류마다: 저장하는 칸 · 개수 제한 · 판정.
 * one(user, id)        → { doc, visible } — 넣어도 되는지 볼 때. doc 은 볼 수 있을 때만 쓴다
 * many(user, ids, read) → [{ id, doc, visible, gone }] — 물은 순서. gone 은 지워진 것(저장 목록에서 뺄 것)이고,
 *   doc 은 볼 수 있을 때만 쓴다 — 볼 수 없는 것의 doc 은 있을 수도 없을 수도 있다
 *   read 를 주지 않으면 판정에 쓰는 칸만 읽는다
 */
const KINDS = {
  workboard: {
    field: 'favoriteWorkboards',
    max: 12,
    label: '작업판',
    async one(user, id) {
      const { workboard, block } = await loadWorkboard(user, id, 'open', { fields: WORKBOARD_JUDGED });
      return { doc: workboard, visible: !block };
    },
    async many(user, ids, read) {
      const judged = await loadWorkboards(user, ids, 'open', read || { fields: WORKBOARD_JUDGED });
      // 지워진 것은 판정이 "없다"고 답한 것뿐이다 — 접근할 수 없는 판도 문서 없이 돌아온다
      return judged.all.map(({ id, workboard, block }) => ({ id, doc: workboard, visible: !block, gone: block === 'missing' }));
    },
  },
  project: {
    field: 'favoriteProjects',
    max: 3,
    label: '프로젝트',
    async one(user, id) {
      const doc = await Project.findById(id).select(PROJECT_JUDGED);
      return { doc: doc || null, visible: userHasProjectAccess(user, doc) };
    },
    // read.listed 이면 목록에 싣는 꼴로 읽는다 — 문서 통째에 태그의 이름 · 색을 붙인다
    async many(user, ids, read) {
      const query = Project.find({ _id: { $in: ids } });
      const found = await (read && read.listed ? query.populate('tagId', 'name color') : query.select(PROJECT_JUDGED));
      const byId = new Map(found.map((doc) => [String(doc._id), doc]));
      return ids.map((id) => {
        const doc = byId.get(id) || null;
        return { id, doc, visible: userHasProjectAccess(user, doc), gone: !doc };
      });
    },
  },
};

function specOf(kind) {
  const spec = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
  if (!spec) throw new Error(`favorites: 모르는 종류다 — ${String(kind)}`);
  return spec;
}

// 요청으로 받은 식별자 — 꼴이 맞는 글만 받고, 저장된 값과 견줄 수 있게 소문자로 맞춘다
const idText = (raw) => (typeof raw === 'string' && OBJECT_ID.test(raw) ? raw.toLowerCase() : null);

// 저장된 식별자 (저장한 순서, 같은 것은 한 번). 사용자 문서가 없으면 null
async function storedIds(userId, spec) {
  const user = await User.findById(userId).select(spec.field);
  if (!user) return null;
  return [...new Set((user[spec.field] || []).map(String))];
}

/**
 * 저장된 즐겨찾기의 식별자 — 별 표시에 쓴다 (목록에 실린 것 중 어느 것이 즐겨찾기인지). 볼 수 있는지는 가리지 않는다.
 * @returns {Promise<string[]>}
 */
async function favoriteIdsOf(user, kind) {
  return (await storedIds(user._id, specOf(kind))) || [];
}

/**
 * 지금 보이는 즐겨찾기 — 저장한 순서대로. 지워진 것은 저장 목록에서 뺀다.
 * @param {Object} user 요청한 사용자 — `{ _id, isAdmin, groupIds }`
 * @param {'workboard'|'project'} kind
 * @param {Object} [read] 목록에 실을 문서를 읽는 방법 — 종류의 many 가 받는 값
 * @returns {Promise<{ items: Object[], ids: string[] }>}
 */
async function listFavorites(user, kind, read) {
  const spec = specOf(kind);
  const stored = await storedIds(user._id, spec);
  if (!stored || stored.length === 0) return { items: [], ids: [] };

  const judged = await spec.many(user, stored, read);
  const gone = judged.filter((entry) => entry.gone).map((entry) => entry.id);
  if (gone.length > 0) {
    // 남겨 두면 보이지 않는 칸이 저장 목록에 쌓인다
    await User.updateOne({ _id: user._id }, { $pull: { [spec.field]: { $in: gone } } });
    console.log(`⭐ 즐겨찾기 정리 — ${val(spec.label)}: 저장 ${val(stored.length)} · 지워진 것 ${val(gone.length)} 뺌`);
  }

  const visible = judged.filter((entry) => entry.visible);
  return { items: visible.map((entry) => entry.doc), ids: visible.map((entry) => entry.id) };
}

/**
 * 즐겨찾기를 넣거나 뺀다 — 이미 있으면 빼고, 없으면 넣는다.
 * @returns {Promise<{ outcome: 'added'|'removed'|'not_found'|'full'|'no_user', favoriteCount?: number, max?: number }>}
 *   not_found — 꼴이 틀린 식별자 · 없는 것 · 지금 볼 수 없는 것 (셋을 가르지 않는다)
 *   favoriteCount — 저장된 개수 (감춰진 것까지)
 */
async function toggleFavorite(user, kind, rawId) {
  const spec = specOf(kind);
  const id = idText(rawId);
  if (!id) return { outcome: 'not_found' };

  const stored = await storedIds(user._id, spec);
  if (!stored) return { outcome: 'no_user' };

  if (stored.includes(id)) {
    // 빼기는 그것이 지금 어떤 상태든 된다 — 판정하지 않는다
    await User.updateOne({ _id: user._id }, { $pull: { [spec.field]: id } });
    return { outcome: 'removed', favoriteCount: stored.length - 1 };
  }

  const target = await spec.one(user, id);
  if (!target.doc || !target.visible) return { outcome: 'not_found' };

  if (stored.length >= spec.max) {
    const judged = await spec.many(user, stored);
    if (judged.filter((entry) => entry.visible).length >= spec.max) return { outcome: 'full', max: spec.max };
  }

  await User.updateOne({ _id: user._id }, { $addToSet: { [spec.field]: target.doc._id } });
  return { outcome: 'added', favoriteCount: stored.length + 1 };
}

/**
 * 그것이 지워질 때 — 모든 사용자의 즐겨찾기에서 뺀다. 지우는 쪽이 부른다.
 * @param {'workboard'|'project'} kind
 * @param {*} id 지워지는 문서의 식별자
 */
async function forgetFavorite(kind, id) {
  const spec = specOf(kind);
  await User.updateMany({ [spec.field]: id }, { $pull: { [spec.field]: id } });
}

module.exports = {
  listFavorites,
  toggleFavorite,
  favoriteIdsOf,
  forgetFavorite,
};
