import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// 삭제 확인창은 화면 바깥에 떠 있다. 열어 둔 채 탭 · 검색어를 바꾸거나 다른 화면으로 가면,
// 확인을 눌러도 지우지 않아야 한다 (#1348) — 눈에 보이는 목록과 지우는 대상이 달라졌다.

const mockConfirm = vi.fn();
vi.mock('../components/common/ConfirmDialog', () => ({ useConfirm: () => mockConfirm }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../services/api', () => ({
  jobAPI: { delete: vi.fn().mockResolvedValue({ data: {} }), bulkDelete: vi.fn().mockResolvedValue({ data: { deleted: 1, skipped: 0, results: [] } }), retry: vi.fn(), cancel: vi.fn(), updateMemo: vi.fn() },
  conversationAPI: { delete: vi.fn().mockResolvedValue({ data: {} }) },
  historyAPI: { bulkDelete: vi.fn(async (items) => ({ data: { success: true, data: { deleted: items.length, skipped: 0, results: [] } } })) },
  userAPI: { getProfile: vi.fn().mockResolvedValue({ data: { user: { preferences: {} } } }) },
}));

import toast from 'react-hot-toast';
import { jobAPI, conversationAPI, historyAPI } from '../services/api';
import { useJobActions } from './useJobActions';

const wrapper = ({ children }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);
const job = { _id: 'job-1', resultImages: [], resultVideos: [], resultAudios: [] };
const conv = { _id: 'conv-1' };
const picked = [{ kind: 'generation', id: 'job-1', raw: job }, { kind: 'chat', id: 'conv-1', raw: conv }, { kind: 'sequenceRun', id: 'run-1', raw: {} }];
let view;
const setup = (withStamp = true) => renderHook(() => useJobActions({ invalidateKeys: ['history'], ...(withStamp ? { viewStamp: () => view } : {}) }), { wrapper }).result;

beforeEach(() => {
  vi.clearAllMocks();
  view = 'all|';
  mockConfirm.mockResolvedValue(true);
});

describe('확인창을 연 때와 누른 때의 화면이 같을 때만 지운다', () => {
  test('화면이 그대로면 지운다 — 한 건 · 대화 · 여러 건', async () => {
    const actions = setup();
    await act(async () => { await actions.current.remove(job); });
    await act(async () => { await actions.current.removeMany(picked); });
    expect(jobAPI.delete).toHaveBeenCalledTimes(1);
    expect(conversationAPI.delete).not.toHaveBeenCalled(); // 대화는 id 만 받는 API 로 지우지 않는다 (#1390)
    // 여러 건은 종류가 섞여도 통합 API 한 번이다 (#1378) — 종류와 id 만 보낸다
    expect(historyAPI.bulkDelete).toHaveBeenCalledTimes(1);
    expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'generation', id: 'job-1' }, { kind: 'chat', id: 'conv-1' }, { kind: 'sequenceRun', id: 'run-1' }], false);
    expect(jobAPI.bulkDelete).not.toHaveBeenCalled();
  });

  test.each([
    ['탭을 바꿨다', 'video|'],
    ['검색어를 바꿨다', 'all|cat'],
    ['화면을 떠났다', null],
  ])('확인창이 떠 있는 동안 %s → 확인을 눌러도 지우지 않는다', async (_label, changed) => {
    const actions = setup();
    mockConfirm.mockImplementation(async () => { view = changed; return true; });
    // 매번 확인창을 열 때는 처음 화면이다
    await act(async () => { view = 'all|'; await actions.current.remove(job); });
    let done;
    await act(async () => { view = 'all|'; done = await actions.current.removeMany(picked); });
    expect(done).toBe(false);
    expect(jobAPI.delete).not.toHaveBeenCalled();
    expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
    expect(conversationAPI.delete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('지우지 않았습니다'));
  });

  test('취소를 누르면 지우지 않고, 알림도 띄우지 않는다', async () => {
    const actions = setup();
    mockConfirm.mockResolvedValue(false);
    await act(async () => { await actions.current.remove(job); });
    await act(async () => { await actions.current.removeMany(picked); });
    expect(jobAPI.delete).not.toHaveBeenCalled();
    expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test('화면 값을 주지 않는 곳(프로젝트 패널)은 지금처럼 확인만으로 지운다', async () => {
    const actions = setup(false);
    await act(async () => { await actions.current.remove(job); });
    expect(jobAPI.delete).toHaveBeenCalledTimes(1);
  });
});

describe('한 건도 지워지지 않았을 때 (#1390)', () => {
  test('건너뛴 사유를 오류로 알린다 — 성공이라고 알리지 않는다', async () => {
    const actions = setup();
    historyAPI.bulkDelete.mockResolvedValueOnce({ data: { success: true, data: { deleted: 0, skipped: 1, results: [{ kind: 'chat', id: 'conv-1', status: 'skipped', reason: '응답을 받는 중인 대화는 지울 수 없습니다.' }] } } });
    let done;
    await act(async () => { done = await actions.current.removeMany([{ kind: 'chat', id: 'conv-1', raw: conv }]); });
    expect(done).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('응답을 받는 중인 대화'));
  });

  test('하나라도 지워졌으면 지금처럼 건수와 건너뛴 사유를 함께 알린다', async () => {
    const actions = setup();
    historyAPI.bulkDelete.mockResolvedValueOnce({ data: { success: true, data: { deleted: 1, skipped: 1, results: [{ kind: 'chat', id: 'conv-1', status: 'skipped', reason: '사유' }] } } });
    await act(async () => { await actions.current.removeMany(picked); });
    expect(toast.success).toHaveBeenCalledTimes(1);
    const message = toast.success.mock.calls[0][0];
    expect(message).toContain('1개 삭제');
    expect(message).toContain('1개 건너뜀');
    expect(message).toContain('사유');
    expect(toast.error).not.toHaveBeenCalled();
  });

  test('지운 뒤 히스토리 목록 · 건수는 한 번만 다시 읽게 한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, 'invalidateQueries');
    const own = ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const actions = renderHook(() => useJobActions({ invalidateKeys: ['history'], viewStamp: () => view }), { wrapper: own }).result;
    await act(async () => { await actions.current.removeMany([{ kind: 'chat', id: 'conv-1', raw: conv }]); });
    const keys = spy.mock.calls.map(([arg]) => JSON.stringify(arg.queryKey));
    expect(keys.filter((k) => k === '["history"]')).toHaveLength(1);
    // 대화 · 실행을 보여 주는 다른 화면도 다시 읽는다
    for (const key of ['["conversations"]', '["pipelineRuns"]', '["sequenceRuns"]']) expect(keys).toContain(key);
  });
});

describe('여러 건 삭제의 결과 (#1378)', () => {
  test('전부 지워졌을 때만 true — 건너뛴 것이 있으면 false (화면이 선택을 유지한다)', async () => {
    const actions = setup();
    let done;
    await act(async () => { done = await actions.current.removeMany(picked); });
    expect(done).toBe(true);
    historyAPI.bulkDelete.mockResolvedValueOnce({ data: { success: true, data: { deleted: 2, skipped: 1, results: [] } } });
    await act(async () => { done = await actions.current.removeMany(picked); });
    expect(done).toBe(false);
  });

  test('요청이 실패하면 false 이고 오류를 알린다', async () => {
    const actions = setup();
    historyAPI.bulkDelete.mockRejectedValueOnce(Object.assign(new Error('boom'), { response: { data: { message: '서버 오류' } } }));
    let done;
    await act(async () => { done = await actions.current.removeMany(picked); });
    expect(done).toBe(false);
    expect(toast.error).toHaveBeenCalled();
  });

  test('종류나 id 가 없는 항목은 보내지 않는다. 고른 것이 없으면 확인도 묻지 않는다', async () => {
    const actions = setup();
    await act(async () => { await actions.current.removeMany([{ kind: 'generation', id: 'job-1', raw: job }, { id: 'x' }, { kind: 'chat' }, null]); });
    expect(historyAPI.bulkDelete).toHaveBeenCalledWith([{ kind: 'generation', id: 'job-1' }], false);
    mockConfirm.mockClear(); historyAPI.bulkDelete.mockClear();
    let done;
    await act(async () => { done = await actions.current.removeMany([]); });
    expect(done).toBe(false);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(historyAPI.bulkDelete).not.toHaveBeenCalled();
  });

  test('콘텐츠 함께 삭제는 설정이 켜져 있고 지울 콘텐츠가 있을 때만 보낸다', async () => {
    const { userAPI } = await import('../services/api');
    userAPI.getProfile.mockResolvedValue({ data: { user: { preferences: { deleteContentWithHistory: true } } } });
    const actions = setup();
    // 설정(프로필)이 훅에 들어올 때까지 기다린다 — 한 박자만 기다리면 전체 실행에서 가끔 모자랐다
    await act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); });
    const withImages = { kind: 'generation', id: 'job-2', raw: { resultImages: ['a', 'b'] } };
    await act(async () => { await actions.current.removeMany([withImages]); });
    expect(historyAPI.bulkDelete).toHaveBeenLastCalledWith([{ kind: 'generation', id: 'job-2' }], true);
    expect(mockConfirm.mock.calls.at(-1)[0]).toMatchObject({ danger: true });
    // 결과가 있는 작업과 없는 작업(대기 중 등)을 함께 고르면 — 콘텐츠 삭제는 확인창에서 센 작업에만 건다.
    // 확인창이 떠 있는 사이 뒤의 작업에 결과가 생겨도, 세지 않은 콘텐츠를 지우지 않는다
    historyAPI.bulkDelete.mockClear();
    const pending = { kind: 'generation', id: 'job-3', raw: { resultImages: [], resultVideos: [], resultAudios: [] } };
    await act(async () => { await actions.current.removeMany([withImages, pending, { kind: 'chat', id: 'conv-1', raw: conv }]); });
    expect(historyAPI.bulkDelete.mock.calls).toEqual([
      [[{ kind: 'generation', id: 'job-2' }], true],
      [[{ kind: 'generation', id: 'job-3' }, { kind: 'chat', id: 'conv-1' }], false],
    ]);
    // 콘텐츠가 없는 것만 고르면 켜져 있어도 보내지 않는다
    await act(async () => { await actions.current.removeMany([{ kind: 'chat', id: 'conv-1', raw: conv }]); });
    expect(historyAPI.bulkDelete).toHaveBeenLastCalledWith([{ kind: 'chat', id: 'conv-1' }], false);
    userAPI.getProfile.mockResolvedValue({ data: { user: { preferences: {} } } });
  });
});
