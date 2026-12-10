import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

// 같은 작업판에서 계속하기는 작업판을 조회한 뒤에 입력을 저장한다 (#1417).
// 조회하는 사이 계정이 바뀌면(로그아웃 뒤 다른 계정으로 로그인) 앞 사람의 입력을 새 계정의 것으로 저장하면 안 된다.
vi.mock('../services/api', () => ({ workboardAPI: { getById: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { workboardAPI } from '../services/api';
import { useContinueJob } from './useContinueJob';
import { setContinueJobOwner, readContinueJobData } from '../utils/continueJob';

let where = null;
const Probe = () => { where = useLocation().pathname; return null; };
const wrapper = ({ children }) => <MemoryRouter initialEntries={['/history']}><Probe />{children}</MemoryRouter>;
const job = { workboardId: '6a7c42b40a94566eb3c3e842', inputData: { prompt: 'from A' } };
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); setContinueJobOwner(null); where = null; });

describe('같은 작업판에서 계속하기 — 조회하는 사이 계정이 바뀌었을 때', () => {
  test('계정이 그대로면 입력을 저장하고 생성 화면으로 간다', async () => {
    setContinueJobOwner('A');
    workboardAPI.getById.mockResolvedValue({ data: { workboard: { _id: '6a7c42b40a94566eb3c3e842', isActive: true, outputFormat: 'image' } } });
    const { result } = renderHook(() => useContinueJob(), { wrapper });
    await act(async () => { await result.current.continueSameWorkboard(job); });
    expect(where).toBe('/generate/6a7c42b40a94566eb3c3e842');
    expect(readContinueJobData().inputData).toEqual({ prompt: 'from A' });
  });

  test('조회가 끝나기 전에 다른 계정이 됐으면 저장하지도 옮겨 가지도 않는다', async () => {
    setContinueJobOwner('A');
    const slow = deferred();
    workboardAPI.getById.mockReturnValue(slow.promise);
    const { result } = renderHook(() => useContinueJob(), { wrapper });
    let done;
    act(() => { done = result.current.continueSameWorkboard(job); });
    setContinueJobOwner('B');
    await act(async () => { slow.resolve({ data: { workboard: { _id: '6a7c42b40a94566eb3c3e842', isActive: true, outputFormat: 'image' } } }); await done; });
    expect(where).toBe('/history');
    expect(sessionStorage.getItem('continueJobData')).toBeNull();
  });

  test('조회가 실패로 끝났을 때도 같다 — 작업판 선택 화면으로 보내며 저장하지 않는다', async () => {
    setContinueJobOwner('A');
    const slow = deferred();
    workboardAPI.getById.mockReturnValue(slow.promise);
    const { result } = renderHook(() => useContinueJob(), { wrapper });
    let done;
    act(() => { done = result.current.continueSameWorkboard(job); });
    setContinueJobOwner(null);   // 로그아웃
    setContinueJobOwner('B');
    await act(async () => { slow.reject({ response: { status: 404 } }); await done; });
    expect(where).toBe('/history');
    expect(sessionStorage.getItem('continueJobData')).toBeNull();
  });
});
