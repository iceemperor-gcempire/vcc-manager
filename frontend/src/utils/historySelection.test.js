import { describe, test, expect } from 'vitest';
import { isSelectable, selectableIds, selectionKey, pickSelected, toggleId, toggleAll, pruneSelection } from './historySelection';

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
    expect(selectableIds(items)).toEqual(['job:a', 'job:b', 'conv:d', 'run:e', 'seqrun:g', 'job:j']);
    expect(isSelectable(null)).toBe(false);
  });

  test('toggleId 는 새 Set 을 돌려준다', () => {
    const s0 = new Set();
    const s1 = toggleId(s0, 'a'); expect([...s1]).toEqual(['a']); expect(s0.size).toBe(0);
    expect(toggleId(s1, 'a').size).toBe(0);
  });

  test('toggleAll: 일부/없음 → 전부, 전부 → 없음', () => {
    const all = ['job:a', 'job:b', 'conv:d', 'run:e', 'seqrun:g', 'job:j'];
    expect([...toggleAll(new Set(), items)]).toEqual(all);
    expect([...toggleAll(new Set(['job:a']), items)]).toEqual(all);
    expect(toggleAll(new Set(all), items).size).toBe(0);
  });

  test('pruneSelection: 사라진 항목 제거, 변화 없으면 같은 Set', () => {
    const s = new Set(['job:a', 'job:b', 'job:zzz']);
    const p = pruneSelection(s, items);
    expect([...p]).toEqual(['job:a', 'job:b']);
    expect(pruneSelection(p, items)).toBe(p);
  });

  // 종류가 다른 두 항목의 id 가 같을 때 (#1388) — 하나를 골랐다고 다른 하나가 딸려 가면 안 된다
  describe('같은 id, 다른 종류', () => {
    const twins = [
      { id: 'same', kind: 'job', type: 'image', status: 'done' },
      { id: 'same', kind: 'seqrun', type: 'pipeline', status: 'done' },
      { id: 'same', kind: 'run', type: 'pipeline', status: 'running' }, // 진행 중 — 체크가 막혀 있다
      { id: 'other', kind: 'conv', type: 'text', status: 'done' },
    ];

    test('하나만 고르면 그 하나만 나간다', () => {
      const picked = pickSelected(toggleId(new Set(), selectionKey(twins[0])), twins);
      expect(picked).toEqual([twins[0]]);
    });

    test('전체 선택에도 진행 중인 것은 들어가지 않는다 — 같은 id 의 다른 것이 골라져 있어도', () => {
      const all = toggleAll(new Set(), twins);
      expect(pickSelected(all, twins)).toEqual([twins[0], twins[1], twins[3]]);
      expect(all.has(selectionKey(twins[2]))).toBe(false);
    });

    test('옛 방식의 열쇠(id 만)로는 아무것도 골라지지 않는다', () => {
      expect(pickSelected(new Set(['same', 'other']), twins)).toEqual([]);
    });

    test('골라 둔 것이 진행 중으로 바뀌면 요청에서 빠진다', () => {
      const sel = new Set([selectionKey(twins[0])]);
      expect(pickSelected(sel, [{ ...twins[0], status: 'running' }, twins[3]])).toEqual([]);
    });

    test('프롬프트 대화를 고른 뒤 같은 id 가 채팅으로 바뀌면 체크가 넘어가지 않는다 (화면 종류는 둘 다 conv)', () => {
      const prompt = { id: 'c1', kind: 'conv', historyKind: 'conversation', type: 'text', status: 'done' };
      const chat = { ...prompt, historyKind: 'chat' };
      const sel = toggleId(new Set(), selectionKey(prompt));
      expect(pickSelected(sel, [prompt])).toEqual([prompt]);
      expect(pickSelected(sel, [chat])).toEqual([]);
      expect(pruneSelection(sel, [chat]).size).toBe(0);
    });

    test('목록에 없는 것 · 빈 선택은 아무것도 내보내지 않는다', () => {
      expect(pickSelected(new Set(['job:gone']), twins)).toEqual([]);
      expect(pickSelected(new Set(), twins)).toEqual([]);
      expect(pickSelected(new Set(['job:same']), null)).toEqual([]);
    });
  });
});
