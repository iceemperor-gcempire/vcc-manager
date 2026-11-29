import { describe, test, expect } from 'vitest';
import { isSelectable, selectableIds, toggleId, toggleAll, pruneSelection } from './historySelection';

const items = [
  { id: 'a', kind: 'job', type: 'image', status: 'done' },
  { id: 'b', kind: 'job', type: 'video', status: 'error' },
  { id: 'c', kind: 'job', type: 'audio', status: 'running' },   // 처리 중 — 제외
  { id: 'd', kind: 'conv', type: 'text', status: 'done' },      // 대화 — 포함 (#1188)
  { id: 'e', kind: 'run', type: 'pipeline', status: 'done' },   // 끝난 파이프라인 실행 — 포함 (#1378)
  { id: 'f', kind: 'conv', type: 'text', status: 'running' },   // 응답 중인 대화 — 제외
  { id: 'g', kind: 'seqrun', type: 'pipeline', status: 'error' },   // 끝난 작업 절차 실행 — 포함 (#1378)
  { id: 'h', kind: 'run', type: 'pipeline', status: 'running' },    // 도는 실행 — 제외
  { id: 'i', kind: 'seqrun', type: 'pipeline', status: 'queued' },  // 대기 중인 실행 — 제외 (곧 돈다)
  { id: 'j', kind: 'job', type: 'image', status: 'queued' },        // 대기 중인 작업 — 포함 (지우면 먼저 취소된다)
  { id: 'k', kind: 'somethingNew', type: 'image', status: 'done' }, // 모르는 종류 — 제외
];

describe('historySelection (#902, #1188)', () => {
  test('선택 가능: 진행 중이 아닌 작업 · 대화 · 실행', () => {
    expect(selectableIds(items)).toEqual(['a', 'b', 'd', 'e', 'g', 'j']);
    expect(isSelectable(null)).toBe(false);
  });

  test('toggleId 는 새 Set 을 돌려준다', () => {
    const s0 = new Set();
    const s1 = toggleId(s0, 'a'); expect([...s1]).toEqual(['a']); expect(s0.size).toBe(0);
    expect(toggleId(s1, 'a').size).toBe(0);
  });

  test('toggleAll: 일부/없음 → 전부, 전부 → 없음', () => {
    const all = ['a', 'b', 'd', 'e', 'g', 'j'];
    expect([...toggleAll(new Set(), items)]).toEqual(all);
    expect([...toggleAll(new Set(['a']), items)]).toEqual(all);
    expect(toggleAll(new Set(all), items).size).toBe(0);
  });

  test('pruneSelection: 사라진 항목 제거, 변화 없으면 같은 Set', () => {
    const s = new Set(['a', 'b', 'zzz']);
    const p = pruneSelection(s, items);
    expect([...p]).toEqual(['a', 'b']);
    expect(pruneSelection(p, items)).toBe(p);
  });
});
