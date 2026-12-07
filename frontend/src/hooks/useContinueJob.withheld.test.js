import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

// 같은 작업판에서 계속하기 — 작업에 붙어 온 판의 상태로 가른다 (#1437).
// 식별자만 붙어 온 판은 지금 접근할 수 없는 판이다. 그 판의 상세를 청하지 않고(거절된다) 작업판 선택 화면으로 보낸다 —
// 지워진 판과 같은 결말이고, 히스토리의 입력은 들려 보낸다. 판이 붙어 오지 않은 작업은 예전처럼 서버에 묻는다.
vi.mock('../services/api', () => ({ workboardAPI: { getById: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import toast from 'react-hot-toast';
import { workboardAPI } from '../services/api';
import { useContinueJob } from './useContinueJob';
import { setContinueJobOwner, readContinueJobData } from '../utils/continueJob';

const BOARD = '6a7c42b40a94566eb3c3e842';
let where = null;
const Probe = () => { where = useLocation().pathname; return null; };
const wrapper = ({ children }) => <MemoryRouter initialEntries={['/history']}><Probe />{children}</MemoryRouter>;
const jobOn = (workboardId) => ({ _id: 'job-1', workboardId, inputData: { prompt: '이어 갈 입력' } });
const detail = { data: { workboard: { _id: BOARD, name: '그림 판', isActive: true, outputFormat: 'image' } } };

const press = async (job) => {
  const { result } = renderHook(() => useContinueJob(), { wrapper });
  await act(async () => { await result.current.continueSameWorkboard(job); });
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  setContinueJobOwner('A');
  where = null;
  workboardAPI.getById.mockResolvedValue(detail);
});

describe('같은 작업판에서 계속하기 — 붙어 온 판의 상태', () => {
  test.each([
    ['식별자만 붙어 온 판', { _id: BOARD }],
    ['식별자만 붙어 온 판 (이름 칸이 없는 다른 꼴)', { id: BOARD }],
  ])('%s — 상세를 청하지 않고 선택 화면으로 보낸다', async (_label, board) => {
    await press(jobOn(board));
    expect(workboardAPI.getById).not.toHaveBeenCalled();
    expect(where).toBe('/workboards');
    expect(toast.error).toHaveBeenCalledWith('작업판 접근 권한이 없습니다. 작업판 선택 페이지로 이동합니다.');
    // 히스토리의 입력은 들려 보낸다 — 다른 판을 골라 이어 갈 수 있다
    expect(readContinueJobData()).toEqual({ inputData: { prompt: '이어 갈 입력' }, fromJobHistory: true });
  });

  test('지워진 판 (null) — 예전처럼 조회 없이 선택 화면으로 보낸다. 문구는 접근 권한의 것과 다르다', async () => {
    await press(jobOn(null));
    expect(workboardAPI.getById).not.toHaveBeenCalled();
    expect(where).toBe('/workboards');
    expect(toast.error).toHaveBeenCalledWith('작업판 정보를 찾을 수 없습니다. 작업판 선택 페이지로 이동합니다.');
  });

  test.each([
    ['표시가 실린 판', { _id: BOARD, name: '그림 판', workboardType: 'image', outputFormat: 'image' }],
    ['이름이 빈 글로 실린 판', { _id: BOARD, name: '' }],
    ['붙어 오지 않은 값 (식별자만 적힌 글)', BOARD],
  ])('%s — 상세를 읽고 그 판의 생성 화면으로 간다', async (_label, board) => {
    await press(jobOn(board));
    expect(workboardAPI.getById.mock.calls).toEqual([[BOARD]]);
    expect(where).toBe(`/generate/${BOARD}`);
    expect(toast.error).not.toHaveBeenCalled();
    expect(readContinueJobData()).toMatchObject({ workboardId: BOARD, sameWorkboard: true, inputData: { prompt: '이어 갈 입력' } });
  });

  test('표시가 실렸어도 그 사이 접근이 막혔으면(403) 같은 문구로 선택 화면에 보낸다', async () => {
    workboardAPI.getById.mockRejectedValue({ response: { status: 403 } });
    await press(jobOn({ _id: BOARD, name: '그림 판' }));
    expect(workboardAPI.getById).toHaveBeenCalledTimes(1);
    expect(where).toBe('/workboards');
    expect(toast.error).toHaveBeenCalledWith('작업판 접근 권한이 없습니다. 작업판 선택 페이지로 이동합니다.');
  });
});
