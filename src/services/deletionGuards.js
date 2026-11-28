/**
 * "쓰이고 있는 것은 지우지 않는다" 판정과, 태그를 지울 때의 뒷정리 (#1316).
 *
 * 휴지통이 없다. 다른 것이 가리키고 있는 것을 지우면 그쪽이 조용히 망가진다 —
 * 파이프라인 단계의 작업판이 사라지고, 단계에 붙인 문서가 사라지고, 기본 태그가 사라져 문서가 주입되지 않는다.
 * 지우기 전에 누가 쓰고 있는지 찾아 알려 주고, 지우지 않는다.
 */
const { BUILTIN_TAG_NAMES } = require('../constants/builtinTags');
const Pipeline = require('../models/Pipeline');
const Sequence = require('../models/Sequence');
const Project = require('../models/Project');

/** 사유에 이름을 몇 개까지 적을지 — 넘는 것은 개수로만 알린다 */
const NAME_LIMIT = 5;

const BUILTIN_NAMES = Object.freeze(Object.values(BUILTIN_TAG_NAMES).map((n) => n.toLowerCase()));

/** 시스템이 이름으로 찾아 쓰는 태그인가 (세계관 · 시스템 프롬프트). 지우거나 이름을 바꾸면 문서가 주입되지 않는다 */
function isBuiltinTagName(name) {
  // 한글은 같은 글자가 두 가지 바이트 모양(NFC · NFD)으로 올 수 있다 — 한 모양으로 맞춰 견준다
  return typeof name === 'string' && BUILTIN_NAMES.includes(name.normalize('NFC').trim().toLowerCase());
}

/**
 * 조건에 맞는 파이프라인 가운데 **프로젝트가 살아 있는 것**을 { count, names } 로.
 * 프로젝트가 지워졌는데 남은 파이프라인은 실행될 길이 없다 — 그런 것이 삭제를 영영 막지 않게 뺀다.
 * 이름은 `viewerId` 가 만든 것만 싣는다. 남의 비공개 프로젝트의 파이프라인 이름을 알려 주지 않는다 (개수는 센다).
 */
async function summarizePipelines(filter, { viewerId } = {}) {
  const found = await Pipeline.find(filter).select('name projectId userId').sort({ updatedAt: -1 }).lean();
  if (!found.length) return { count: 0, names: [] };
  const projectIds = [...new Set(found.map((p) => String(p.projectId)).filter((id) => id && id !== 'undefined'))];
  const alive = new Set((await Project.find({ _id: { $in: projectIds } }).select('_id').lean()).map((p) => String(p._id)));
  const live = found.filter((p) => alive.has(String(p.projectId)));
  const names = live
    .filter((p) => viewerId === undefined || String(p.userId) === String(viewerId))
    .map((p) => p.name).filter(Boolean).slice(0, NAME_LIMIT);
  return { count: live.length, names };
}

/** 작업 절차는 소유자가 없는 공유 자산이고 관리자만 판을 지운다 — 이름을 그대로 싣는다 */
async function summarizeSequences(filter) {
  const [count, docs] = await Promise.all([
    Sequence.countDocuments(filter),
    Sequence.find(filter).select('name').sort({ updatedAt: -1 }).limit(NAME_LIMIT).lean(),
  ]);
  return { count, names: docs.map((d) => d.name).filter(Boolean) };
}

/**
 * 이 작업판을 단계로 쓰는 파이프라인 · 작업 절차.
 * 파이프라인은 단계의 작업판과, **켜져 있는** "AI 프롬프트로 늘려 쓰기"의 텍스트 판을 본다
 * (꺼 둔 설정에 남은 id 는 쓰이는 것이 아니다).
 * @returns {Promise<{ inUse: boolean, pipelines: {count:number,names:string[]}, sequences: {count:number,names:string[]} }>}
 */
async function findWorkboardUsers(workboardId) {
  const [pipelines, sequences] = await Promise.all([
    summarizePipelines({ $or: [
      { 'steps.workboardId': workboardId },
      { steps: { $elemMatch: { 'promptEnhance.enabled': true, 'promptEnhance.workboardId': workboardId } } },
    ] }),
    summarizeSequences({ 'steps.workboardId': workboardId }),
  ]);
  return { inUse: pipelines.count + sequences.count > 0, pipelines, sequences };
}

/**
 * 이 업로드 문서를 단계 문서(배경 · 작업 지침)로 붙인 파이프라인.
 * (작업 절차는 자기 문서(SequenceDoc)를 따로 가진다 — 업로드 문서를 가리키지 않는다)
 * @param {*} docId
 * @param {{ viewerId?: * }} [options] 이름을 볼 사람. 그 사람이 만든 파이프라인의 이름만 싣는다
 * @returns {Promise<{ inUse: boolean, pipelines: {count:number,names:string[]} }>}
 */
async function findUploadedTextUsers(docId, { viewerId } = {}) {
  const pipelines = await summarizePipelines({ $or: [{ 'steps.contextDocIds': docId }, { 'steps.systemPromptDocId': docId }] }, { viewerId });
  return { inUse: pipelines.count > 0, pipelines };
}

/** "파이프라인 3개(A, B, C)" 같은 한 조각. 없으면 빈 문자열 */
function describeUsers(label, { count, names }) {
  if (!count) return '';
  const shown = names.slice(0, NAME_LIMIT).map((n) => `"${n}"`).join(', ');
  const rest = count > names.length ? ` 외 ${count - names.length}개` : '';
  return `${label} ${count}개${shown ? ` (${shown}${rest})` : ''}`;
}

module.exports = { isBuiltinTagName, findWorkboardUsers, findUploadedTextUsers, describeUsers, NAME_LIMIT };
