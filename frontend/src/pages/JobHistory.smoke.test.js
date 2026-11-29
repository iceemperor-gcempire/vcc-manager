import React from 'react';
import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '../components/common/ConfirmDialog';

// 페이지 렌더 스모크 (#902). 유닛 테스트는 순수 로직만 보기 때문에 "state 선언보다 위에서 참조"
// 같은 렌더 시 ReferenceError 를 못 잡았고, 그게 알파에서 두 번(#900 #902) 빈 화면으로 나타났다.
// 실제 데이터 모양으로 한 번 그려 보고, 선택 모드까지 켜 본다.

vi.mock('../services/api', () => {
  const job = {
    _id: 'job-1', status: 'completed', createdAt: '2026-08-30T10:00:00.000Z', actualTime: 22000, memo: '테스트 메모',
    workboardId: { _id: 'wb-1', name: 'Text to Image - Z-Image' },
    inputData: { prompt: 'a cat', aiModel: 'Z-Image\\z_image_turbo_bf16.safetensors', imageSize: '1216x832', tags: [] },
    resultImages: [{ _id: 'img-1', url: '/api/files/generated/a.png', metadata: { width: 1216, height: 832 } }],
    resultVideos: [], resultAudios: [],
  };
  const conv = { _id: 'conv-1', status: 'completed', createdAt: '2026-08-30T09:00:00.000Z', model: 'gpt', messages: [{ role: 'assistant', content: 'hi' }], workboardId: { _id: 'wb-2', name: 'GPT' } };
  return {
    jobAPI: { getById: vi.fn(), bulkDelete: vi.fn(), delete: vi.fn(), retry: vi.fn(), cancel: vi.fn(), updateMemo: vi.fn() },
    // 통합 목록 (#1348) — 서버가 한 목록으로 준다. 실패한 영상 작업은 결과물이 없어도 영상이다
    historyAPI: {
      list: vi.fn(async (params) => {
        const all = [
          { kind: 'generation', mediaType: 'image', occurredAt: job.createdAt, item: job },
          { kind: 'conversation', mediaType: 'text', occurredAt: conv.createdAt, item: conv },
          { kind: 'generation', mediaType: 'video', occurredAt: '2026-08-30T08:00:00.000Z', item: { _id: 'job-2', status: 'failed', createdAt: '2026-08-30T08:00:00.000Z', workboardId: { _id: 'wb-3', name: '영상 판' }, inputData: { prompt: 'v', tags: [] }, resultImages: [], resultVideos: [], resultAudios: [] } },
          { kind: 'sequenceRun', mediaType: 'pipeline', occurredAt: '2026-08-30T07:00:00.000Z', item: { _id: 'seq-1', status: 'completed' } },
        ];
        const items = all.filter((e) => !params.type || e.mediaType === params.type);
        return { data: { success: true, data: { items, hasMore: false, nextBefore: null } } };
      }),
      counts: vi.fn().mockResolvedValue({ data: { success: true, data: { counts: { all: 41, image: 30, video: 7, audio: 0, text: 4, pipeline: 0 } } } }),
    },
    promptDataAPI: { create: vi.fn() },
    userAPI: { getProfile: vi.fn().mockResolvedValue({ data: { user: { preferences: {} } } }) },
    workboardAPI: { getById: vi.fn() },
    tagAPI: { getAll: vi.fn().mockResolvedValue({ data: { tags: [] } }) },
    default: {},
  };
});
vi.mock('../config', () => ({ default: { monitoring: { recentJobsInterval: false }, version: { major: 4, minor: 0 } } }));

import JobHistory from './JobHistory';

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <MemoryRouter initialEntries={['/jobs']}>
          <JobHistory />
        </MemoryRouter>
      </ConfirmProvider>
    </QueryClientProvider>
  );
}

describe('JobHistory 페이지 렌더 스모크 (#902)', () => {
  test('통합 목록 (#1348): 한 번의 요청으로 받고, 탭의 수는 서버가 준 건수다', async () => {
    const { historyAPI } = await import('../services/api');
    historyAPI.list.mockClear();
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    expect(historyAPI.list).toHaveBeenCalledTimes(1);
    expect(historyAPI.list).toHaveBeenCalledWith({ limit: 20 });
    // 받아 온 것은 3건인데 탭에는 실제 건수가 보인다
    expect(await screen.findByText('41')).toBeInTheDocument();
    expect(screen.getByText('30')).toBeInTheDocument();
    // 실패한 영상 작업도 그려지고, 화면이 모르는 종류(작업 절차 실행)는 조용히 빠진다
    expect(screen.getByText('영상 판')).toBeInTheDocument();
  });

  test('통합 목록 (#1348): 탭을 바꾸면 서버에 그 종류를 묻는다', async () => {
    const { historyAPI } = await import('../services/api');
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    historyAPI.list.mockClear();
    fireEvent.click(screen.getByRole('tab', { name: /영상/ }));
    await waitFor(() => expect(historyAPI.list).toHaveBeenCalledWith({ limit: 20, type: 'video' }));
    await waitFor(() => expect(screen.queryByText('Text to Image - Z-Image')).not.toBeInTheDocument());
    expect(screen.getByText('영상 판')).toBeInTheDocument();
  });

  test('작업·대화가 그려지고, 메모·소요 시간이 보인다', async () => {
    renderPage();
    expect(await screen.findByText('Text to Image - Z-Image')).toBeInTheDocument();
    expect(screen.getByText('테스트 메모')).toBeInTheDocument();
    expect(screen.getByText(/22초/)).toBeInTheDocument();
    expect(screen.getByText('GPT')).toBeInTheDocument();
  });

  test('대화 행에 삭제 버튼이 있다 (#1188)', async () => {
    renderPage();
    await screen.findByText('GPT');
    expect(screen.getByRole('button', { name: '대화 삭제' })).toBeInTheDocument();
  });

  test('선택 모드: 미디어 작업과 대화를 체크할 수 있고, 선택 삭제 버튼에 개수', async () => {
    renderPage();
    await screen.findByText('Text to Image - Z-Image');
    fireEvent.click(screen.getByRole('button', { name: '선택' }));
    const cb = screen.getByLabelText('Text to Image - Z-Image 선택');
    expect(cb).not.toBeDisabled();
    const convCb = screen.getByLabelText('GPT 선택');
    expect(convCb).not.toBeDisabled();                                  // 대화도 선택 가능 (#1188)
    expect(screen.queryByRole('button', { name: '대화 삭제' })).not.toBeInTheDocument();   // 선택 모드에선 행 삭제 숨김
    fireEvent.click(cb);
    expect(screen.getByRole('button', { name: /선택 삭제 \(1\)/ })).toBeInTheDocument();
    fireEvent.click(convCb);
    expect(screen.getByRole('button', { name: /선택 삭제 \(2\)/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('전체 선택')).not.toBeInTheDocument());
  });
});
