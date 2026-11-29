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
  userAPI: { getProfile: vi.fn().mockResolvedValue({ data: { user: { preferences: {} } } }) },
}));

import toast from 'react-hot-toast';
import { jobAPI, conversationAPI } from '../services/api';
import { useJobActions } from './useJobActions';

const wrapper = ({ children }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);
const job = { _id: 'job-1', resultImages: [], resultVideos: [], resultAudios: [] };
const conv = { _id: 'conv-1' };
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
    await act(async () => { await actions.current.removeConversation(conv); });
    await act(async () => { await actions.current.removeMany([job], [conv]); });
    expect(jobAPI.delete).toHaveBeenCalledTimes(1);
    expect(conversationAPI.delete).toHaveBeenCalledTimes(2);
    expect(jobAPI.bulkDelete).toHaveBeenCalledTimes(1);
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
    await act(async () => { view = 'all|'; await actions.current.removeConversation(conv); });
    let done;
    await act(async () => { view = 'all|'; done = await actions.current.removeMany([job], [conv]); });
    expect(done).toBe(false);
    expect(jobAPI.delete).not.toHaveBeenCalled();
    expect(jobAPI.bulkDelete).not.toHaveBeenCalled();
    expect(conversationAPI.delete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('지우지 않았습니다'));
  });

  test('취소를 누르면 지우지 않고, 알림도 띄우지 않는다', async () => {
    const actions = setup();
    mockConfirm.mockResolvedValue(false);
    await act(async () => { await actions.current.remove(job); });
    await act(async () => { await actions.current.removeMany([job], [conv]); });
    expect(jobAPI.delete).not.toHaveBeenCalled();
    expect(jobAPI.bulkDelete).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test('화면 값을 주지 않는 곳(프로젝트 패널)은 지금처럼 확인만으로 지운다', async () => {
    const actions = setup(false);
    await act(async () => { await actions.current.remove(job); });
    expect(jobAPI.delete).toHaveBeenCalledTimes(1);
  });
});
