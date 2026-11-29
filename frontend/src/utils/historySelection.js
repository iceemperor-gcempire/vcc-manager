// 작업 히스토리 멀티셀렉트 (#902) — 순수 로직. 화면은 Set 을 들고 여기 함수로만 바꾼다.
//
// 선택 대상은 "지울 수 있는 항목"이다: 생성 작업 · 대화 · 실행(파이프라인 · 작업 절차) 가운데 진행 중이 아닌 것.
// 진행 중인 것은 서버가 건너뛴다. 실행은 대기 중이어도 지울 수 없다 (곧 돌기 시작한다).
// 일괄 삭제는 종류가 섞여도 한 API 로 간다 (#1378 — 그전에는 실행을 히스토리에서 지우는 경로가 없어 뺐었다).

import { MEDIA_ITEM_TYPES } from './historyItems';

const RUN_KINDS = ['run', 'seqrun'];

export function isSelectable(item) {
  if (!item || item.status === 'running') return false;
  if (item.kind === 'job') return MEDIA_ITEM_TYPES.includes(item.type);
  if (RUN_KINDS.includes(item.kind)) return item.status !== 'queued';
  return item.kind === 'conv';
}

/**
 * 선택을 가리키는 열쇠 — 종류와 id 를 함께 쓴다. id 만 쓰면 다른 종류의 같은 id 가 한 번의 체크로 함께 골라져,
 * 고르지 않은 것(진행 중이라 체크가 막힌 것까지)이 삭제 요청에 들어간다 (#1388)
 */
// 서버의 종류(historyKind)가 있으면 그것으로 — 화면의 종류는 프롬프트 대화와 채팅이 같아(conv), 목록이 갱신되며
// 같은 id 가 다른 종류로 바뀌었을 때 체크가 넘어간다
export const selectionKey = (item) => `${item.historyKind || item.kind}:${item.id}`;

export function selectableIds(items) {
  return (items || []).filter(isSelectable).map(selectionKey);
}

/** 고른 것 가운데 지금 보이고 지울 수 있는 항목만 — 삭제 요청은 이것으로만 만든다 */
export function pickSelected(selected, items) {
  return (items || []).filter((i) => isSelectable(i) && selected.has(selectionKey(i)));
}

/** id 자리에는 selectionKey 를 넣는다 */
export function toggleId(selected, id) {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/** 보이는 항목이 전부 선택돼 있으면 해제, 아니면 전부 선택 */
export function toggleAll(selected, items) {
  const ids = selectableIds(items);
  const allOn = ids.length > 0 && ids.every((id) => selected.has(id));
  return allOn ? new Set() : new Set(ids);
}

/** 목록이 바뀌면(필터·삭제·새로고침) 사라진 항목을 선택에서 뺀다 */
export function pruneSelection(selected, items) {
  const ids = new Set(selectableIds(items));
  const next = new Set([...selected].filter((id) => ids.has(id)));
  return next.size === selected.size ? selected : next;
}
