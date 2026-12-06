const UploadedText = require('../models/UploadedText');
const SequenceDoc = require('../models/SequenceDoc');
const { userHasProjectAccess } = require('../middleware/auth');
const { loadVisionImages } = require('../utils/visionImages');
const { logFields, val } = require('../utils/logError');

// 컨테이너(프로젝트) 기준 문서·이미지 주입 로더 (#923, Epic #922 1단계).
//
// 문제: 파이프라인 단계 / 단발 잡의 contextDocIds · systemPromptDocId · 사전 첨부 이미지는
// 전부 `{ userId: 실행자 }` 로 조회됐다. 공유 프로젝트(#802)의 파이프라인을 소유자가 아닌
// 독자가 실행하면 소유자의 문서가 **오류 없이 조용히 빠진 채** 실행된다.
//
// 원칙 (PromptGuide #766 과 동일): **문서 접근은 문서가 걸린 컨테이너가 판정한다.**
// 문서는 개인 소유 그대로 두고, "실행자가 읽을 수 있는 프로젝트의 소유자" 문서를 실행 시
// 주입 목적에 한해 허용한다. 열람(목록·내용)은 열지 않는다 — 주입 전용.
//
// 파이프라인 실행(pipelineRunService)과 단발 잡(routes/jobs.js)이 **반드시 이 모듈을 함께**
// 쓴다. 두 경로가 각자 판정하면 #794/#802 처럼 한쪽만 고쳐지는 사고가 난다.
//
// **어느 범위로 푸는지는 식별자가 어디서 왔는지가 정한다 (#1428).**
//   - 정의에 적힌 식별자 (파이프라인 단계의 contextDocIds · systemPromptDocId · 사전 첨부) → 컨테이너 범위.
//     정의를 쓸 수 있는 사람이 골라 둔 문서다. createProjectDocSource 로만 닿는다.
//   - 요청으로 받은 식별자 (단발 잡의 contextDocIds · systemPromptDocId) → 요청한 사람의 문서.
//     loadRequesterContextDocs · loadRequesterSystemPromptDoc 로 푼다.
// 컨테이너 범위는 요청이 고른 식별자에 쓰지 않는다 — 프로젝트를 읽을 수 있다는 것이 주인의 문서를 고를 수 있다는
// 뜻은 아니다 (열람은 열지 않는다). 범위를 받는 로더는 밖으로 내보내지 않고, 라우트는 컨테이너 범위 함수를 부르지
// 않는다 (requestIdsGuard.test.js 가 고정한다).
//
// 작업 절차 모드 (#952): 작업 절차 단계의 문서는 소유자 없는 SequenceDoc 이다. 컨테이너는
// 작업 절차이고, 그 접근 판정은 실행 시작 전에 끝나므로 소유자 필터가 없다. 단계 실행 루프는
// createProjectDocSource / createSequenceDocSource 가 돌려주는 로더 묶음만 보고 어디서 읽는지는 모른다.
//
// 0건일 때도 로그를 남긴다 — "정상인데 없었다" 와 "잘못 걸러냈다" 를 구분하기 위해
// 빠진 id 마다 사유(not_found / owner_not_allowed)를 함께 적는다.

/**
 * 주입에 허용되는 문서 소유자 id 목록.
 * 실행자 본인 + (실행자가 읽을 수 있는 프로젝트라면) 프로젝트 소유자.
 */
function allowedOwnerIds({ viewer, project }) {
  const owners = [];
  if (viewer?._id) owners.push(String(viewer._id));
  if (project && userHasProjectAccess(viewer, project) && project.userId) {
    const owner = String(project.userId);
    if (!owners.includes(owner)) owners.push(owner);
  }
  return owners;
}

// 빠진 id 의 사유 분류 — 존재 자체가 없는지, 소유자가 허용 범위 밖인지.
async function classifyMissing(missingIds, owners) {
  if (missingIds.length === 0) return [];
  const found = await UploadedText.find({ _id: { $in: missingIds } }).select('_id userId').lean();
  const byId = new Map(found.map((d) => [String(d._id), d]));
  return missingIds.map((id) => {
    const d = byId.get(String(id));
    if (!d) return { id: String(id), reason: 'not_found' };
    return { id: String(id), reason: owners.includes(String(d.userId)) ? 'unknown' : 'owner_not_allowed' };
  });
}

function logResult(label, asked, foundCount, skipped) {
  const tail = skipped.length ? ` skipped=${skipped.slice(0, 20).map((s) => logFields({ id: s.id, reason: s.reason })).join(' | ')}` : '';
  console.log(`[containerDocAccess] ${val(label)}: asked=${val(asked)} found=${val(foundCount)}${val(tail)}`);
}

/**
 * 컨텍스트 문서 다중 로드 — 준 소유자 범위 안에서. 입력 순서가 아니라 createdAt 순 (기존 동작 유지).
 * 범위는 부르는 쪽이 정해서 준다 (아래 loadRequester* · createProjectDocSource). 밖으로 내보내지 않는다.
 * @returns {Promise<Array>} UploadedText lean 문서 배열 (없으면 [])
 */
async function loadContextDocsWithin(owners, { docIds, label = 'contextDocs' }) {
  const ids = (Array.isArray(docIds) ? docIds : []).filter(Boolean).map(String);
  if (ids.length === 0) return [];
  const docs = await UploadedText.find({ _id: { $in: ids }, userId: { $in: owners } })
    .sort({ createdAt: 1 }).lean();
  const foundIds = new Set(docs.map((d) => String(d._id)));
  const skipped = await classifyMissing(ids.filter((id) => !foundIds.has(id)), owners);
  logResult(label, ids.length, docs.length, skipped);
  return docs;
}

/**
 * 시스템 프롬프트 문서 단일 로드 — 준 소유자 범위 안에서. 밖으로 내보내지 않는다.
 * @returns {Promise<Object|null>}
 */
async function loadSystemPromptDocWithin(owners, { docId, label = 'systemPromptDoc' }) {
  if (!docId) return null;
  const doc = await UploadedText.findOne({ _id: docId, userId: { $in: owners } }).lean();
  const skipped = doc ? [] : await classifyMissing([String(docId)], owners);
  logResult(label, 1, doc ? 1 : 0, skipped);
  return doc;
}

/**
 * 요청으로 받은 문서 식별자 — 요청한 사람의 문서로만 풀린다 (#1428).
 * 프로젝트를 함께 받아도 범위는 넓어지지 않는다: 프로젝트 주인의 문서는 주인이 프로젝트에 걸어 둔 것만 들어간다.
 */
function loadRequesterContextDocs({ docIds, viewer, label = 'contextDocs' }) {
  return loadContextDocsWithin(allowedOwnerIds({ viewer, project: null }), { docIds, label });
}

function loadRequesterSystemPromptDoc({ docId, viewer, label = 'systemPromptDoc' }) {
  return loadSystemPromptDocWithin(allowedOwnerIds({ viewer, project: null }), { docId, label });
}

/**
 * 비전 이미지 로드 — 소유자 범위를 컨테이너 기준으로 넓힌 loadVisionImages.
 */
async function loadVisionImagesForContainer({ imageIds, viewer, project }) {
  const ids = (Array.isArray(imageIds) ? imageIds : []).filter(Boolean);
  if (ids.length === 0) return [];
  const owners = allowedOwnerIds({ viewer, project });
  const out = await loadVisionImages(ids, owners);
  if (out.length !== ids.length) {
    console.log(`[containerDocAccess] visionImages: asked=${val(ids.length)} found=${val(out.length)}`);
  }
  return out;
}

/**
 * 결과물에 붙일 프로젝트 태그. 실행자가 읽을 수 있는 프로젝트의 tagId 만 돌려준다.
 * 예전 `Project.findOne({ _id, userId })` 는 공유 프로젝트 독자에게 항상 null 이었다.
 * @returns {import('mongoose').Types.ObjectId|null}
 */
function resolveProjectTag({ viewer, project }) {
  if (!project || !userHasProjectAccess(viewer, project)) return null;
  return project.tagId || null;
}

/**
 * 작업 절차 컨텍스트 문서 다중 로드 (#952). 순서는 프로젝트 문서와 같은 createdAt 순.
 * 빠진 id 는 전부 not_found — 참조 중인 문서는 삭제가 막히므로, 여기 걸리면 정합성 문제다.
 */
async function loadSequenceContextDocs({ docIds, label = 'sequenceContextDocs' }) {
  const ids = (Array.isArray(docIds) ? docIds : []).filter(Boolean).map(String);
  if (ids.length === 0) return [];
  const docs = await SequenceDoc.find({ _id: { $in: ids } }).sort({ createdAt: 1 }).lean();
  const foundIds = new Set(docs.map((d) => String(d._id)));
  const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, reason: 'not_found' }));
  logResult(label, ids.length, docs.length, skipped);
  return docs;
}

/**
 * 작업 절차 시스템 프롬프트 문서 단일 로드 (#952).
 * @returns {Promise<Object|null>}
 */
async function loadSequenceSystemPromptDoc({ docId, label = 'sequenceSystemPromptDoc' }) {
  if (!docId) return null;
  const doc = await SequenceDoc.findOne({ _id: docId }).lean();
  logResult(label, 1, doc ? 1 : 0, doc ? [] : [{ id: String(docId), reason: 'not_found' }]);
  return doc;
}

/**
 * 파이프라인 단계용 로더 묶음 — 프로젝트(컨테이너) 기준 UploadedText.
 * **정의에 적힌 식별자에만 쓴다.** 요청으로 받은 식별자는 loadRequester* 로 푼다 (#1428).
 */
function createProjectDocSource({ viewer, project }) {
  return {
    loadSystemPrompt: ({ docId, label }) => loadSystemPromptDocWithin(allowedOwnerIds({ viewer, project }), { docId, label }),
    loadContext: ({ docIds, label }) => loadContextDocsWithin(allowedOwnerIds({ viewer, project }), { docIds, label }),
    loadVisionImages: ({ imageIds }) => loadVisionImagesForContainer({ imageIds, viewer, project }),
    // 이미지 단계 첨부를 쓸 수 있는 소유자 (#959) — 문서·비전 이미지와 같은 컨테이너 규칙
    attachmentOwnerIds: () => allowedOwnerIds({ viewer, project }),
  };
}

/**
 * 작업 절차 단계용 로더 묶음 (#952) — 문서는 SequenceDoc, 비전 이미지는 실행자 본인 것만.
 * 앞 단계 산출물은 실행자 소유이고, 운영자 파일은 사전 입력에 저장되지 않는다 (utils/sequenceSteps).
 */
function createSequenceDocSource({ viewer }) {
  return {
    loadSystemPrompt: ({ docId, label }) => loadSequenceSystemPromptDoc({ docId, label }),
    loadContext: ({ docIds, label }) => loadSequenceContextDocs({ docIds, label }),
    loadVisionImages: ({ imageIds }) => loadVisionImagesForContainer({ imageIds, viewer, project: null }),
    attachmentOwnerIds: () => allowedOwnerIds({ viewer, project: null }),
  };
}

module.exports = {
  allowedOwnerIds,
  loadRequesterContextDocs,
  loadRequesterSystemPromptDoc,
  loadVisionImagesForContainer,
  resolveProjectTag,
  loadSequenceContextDocs,
  loadSequenceSystemPromptDoc,
  createProjectDocSource,
  createSequenceDocSource,
};
