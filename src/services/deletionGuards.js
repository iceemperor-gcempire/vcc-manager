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

/** 사유에 이름을 몇 개까지 적을지 — 넘는 것은 개수로만 알린다 */
const NAME_LIMIT = 5;

const BUILTIN_NAMES = Object.freeze(Object.values(BUILTIN_TAG_NAMES).map((n) => n.toLowerCase()));

/** 시스템이 이름으로 찾아 쓰는 태그인가 (세계관 · 시스템 프롬프트). 지우거나 이름을 바꾸면 문서가 주입되지 않는다 */
function isBuiltinTagName(name) {
  return typeof name === 'string' && BUILTIN_NAMES.includes(name.trim().toLowerCase());
}

/** 찾은 것을 { count, names } 로 — 이름은 NAME_LIMIT 개까지 */
async function summarize(Model, filter) {
  const [count, docs] = await Promise.all([
    Model.countDocuments(filter),
    Model.find(filter).select('name').sort({ updatedAt: -1 }).limit(NAME_LIMIT).lean(),
  ]);
  return { count, names: docs.map((d) => d.name).filter(Boolean) };
}

/**
 * 이 작업판을 단계로 쓰는 파이프라인 · 작업 절차.
 * 파이프라인은 단계의 작업판과 "AI 프롬프트로 늘려 쓰기"의 텍스트 판 두 곳을 본다.
 * @returns {Promise<{ inUse: boolean, pipelines: {count:number,names:string[]}, sequences: {count:number,names:string[]} }>}
 */
async function findWorkboardUsers(workboardId) {
  const [pipelines, sequences] = await Promise.all([
    summarize(Pipeline, { $or: [{ 'steps.workboardId': workboardId }, { 'steps.promptEnhance.workboardId': workboardId }] }),
    summarize(Sequence, { 'steps.workboardId': workboardId }),
  ]);
  return { inUse: pipelines.count + sequences.count > 0, pipelines, sequences };
}

/**
 * 이 업로드 문서를 단계 문서(배경 · 작업 지침)로 붙인 파이프라인.
 * (작업 절차는 자기 문서(SequenceDoc)를 따로 가진다 — 업로드 문서를 가리키지 않는다)
 * @returns {Promise<{ inUse: boolean, pipelines: {count:number,names:string[]} }>}
 */
async function findUploadedTextUsers(docId) {
  const pipelines = await summarize(Pipeline, { $or: [{ 'steps.contextDocIds': docId }, { 'steps.systemPromptDocId': docId }] });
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
