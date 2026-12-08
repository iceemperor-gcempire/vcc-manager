import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// 작업 상세의 "참조 이미지" 자리 (#1447).
//
// 작업 입력 최상위의 참조 이미지는 v5 에서 없앤 입력이다 (#1422). 옛 작업의 응답에는 { _id, imageId, method, strength } 로 실려 온다 —
// `_id` 는 목록 항목 자신의 것이고, 이미지의 id 는 `imageId` 칸이다 (작업 스키마가 내는 꼴).
// 상세는 적힌 imageId 로 지금 읽은 이미지를 그린다 (#1419 — 말풍선의 첨부와 같은 조회).
// 읽어 오지 못한 이미지는 그리지 않고, 그릴 것이 없으면 "참조 이미지" 제목도 그리지 않는다.

vi.mock('../../services/api', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, imageAPI: { ...real.imageAPI, getAttachments: vi.fn() } };
});

import { imageAPI } from '../../services/api';
import { JobDetailDialog } from './JobHistoryPanel';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const ENTRY_1 = '1'.repeat(24);   // 목록 항목 자신의 _id — 이미지의 id 가 아니다
const ENTRY_2 = '2'.repeat(24);
const PROMPT = '옛 작업의 프롬프트';
const live = (id) => `/api/files/reference/${id}.png?expires=9999999999&sig=live`;
const serve = (known) => imageAPI.getAttachments.mockImplementation((type, ids) => Promise.resolve({
  data: { success: true, data: { type, items: ids.filter((id) => known.includes(id)).map((id) => ({ _id: id, url: live(id) })) } },
}));
const jobWith = (referenceImages) => ({
  _id: 'f'.repeat(24),
  status: 'completed',
  createdAt: '2026-01-01T00:00:00.000Z',
  inputData: { prompt: PROMPT, ...(referenceImages === undefined ? {} : { referenceImages }) },
});

function renderDetail(job, props = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <JobDetailDialog job={job} open onClose={() => {}} onImageView={() => {}} {...props} />
    </QueryClientProvider>
  );
  return qc;
}
const drawn = () => screen.queryAllByAltText('Reference').map((el) => el.getAttribute('src'));
const heading = () => screen.queryByText('참조 이미지');
const settled = (qc) => waitFor(() => expect(qc.isFetching()).toBe(0));

beforeEach(() => { vi.clearAllMocks(); });

describe('작업 상세의 참조 이미지 — 적힌 imageId 로 지금 읽은 이미지를 그린다 (#1447)', () => {
  test('찾은 이미지를 적힌 순서대로, 방법 글과 함께 그린다', async () => {
    serve([A, B]);
    renderDetail(jobWith([
      { _id: ENTRY_1, imageId: B, method: 'style', strength: 0.5 },
      { _id: ENTRY_2, imageId: A, method: 'pose', strength: 1 },
    ]));
    await waitFor(() => expect(drawn()).toEqual([live(B), live(A)]));
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A, B]]]);   // 한 번에 청한다
    expect(heading()).toBeInTheDocument();
    expect(screen.getByText('style')).toBeInTheDocument();
    expect(screen.getByText('pose')).toBeInTheDocument();
  });

  test('읽어 오기 전에는 이 자리를 그리지 않는다 — 상세의 다른 내용은 보인다', async () => {
    let answer;
    imageAPI.getAttachments.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    renderDetail(jobWith([{ _id: ENTRY_1, imageId: A, method: 'style' }]));
    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    expect(heading()).toBeNull();
    expect(drawn()).toEqual([]);
    expect(screen.getByText(PROMPT)).toBeInTheDocument();

    answer({ data: { success: true, data: { type: 'image', items: [{ _id: A, url: live(A) }] } } });
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(heading()).toBeInTheDocument();
  });

  test('찾지 못한 이미지(지워졌다 · 내가 첨부할 수 있는 것이 아니다)는 방법 글까지 그리지 않는다', async () => {
    serve([A]);
    renderDetail(jobWith([
      { _id: ENTRY_1, imageId: A, method: 'style' },
      { _id: ENTRY_2, imageId: B, method: 'pose' },
    ]));
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(screen.getByText('style')).toBeInTheDocument();
    expect(screen.queryByText('pose')).toBeNull();
  });

  test('하나도 찾지 못하면 제목도 그리지 않는다', async () => {
    serve([]);
    const qc = renderDetail(jobWith([{ _id: ENTRY_1, imageId: A, method: 'style' }]));
    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    await settled(qc);
    expect(heading()).toBeNull();
    expect(drawn()).toEqual([]);
    expect(screen.queryByText('style')).toBeNull();
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
  });

  test('조회가 실패하면 그리지 않는다', async () => {
    imageAPI.getAttachments.mockRejectedValue(new Error('network'));
    const qc = renderDetail(jobWith([{ _id: ENTRY_1, imageId: A, method: 'style' }]));
    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    await settled(qc);
    expect(heading()).toBeNull();
    expect(drawn()).toEqual([]);
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
  });

  test('imageId 가 없는 항목은 청하지 않는다 — 목록 항목 자신의 _id 를 이미지의 id 로 읽지 않는다', async () => {
    serve([A, ENTRY_1]);   // 청하면 내줄 것이다
    renderDetail(jobWith([
      { _id: ENTRY_1, method: 'style' },
      { _id: ENTRY_2, imageId: A, method: 'pose' },
    ]));
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
    expect(screen.queryByText('style')).toBeNull();
  });

  test.each([
    ['id 꼴이 아닌 글', 'not-an-id'],
    ['객체', { _id: A, url: '/uploads/reference/STORED.png' }],
  ])('imageId 가 %s 이면 청하지도 그리지도 않는다', async (_label, imageId) => {
    serve([A]);
    const qc = renderDetail(jobWith([{ _id: ENTRY_1, imageId, method: 'style' }]));
    await settled(qc);
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(heading()).toBeNull();
    expect(document.body.innerHTML).not.toContain('STORED');
  });

  test.each([[undefined], [null], [[]]])('참조 이미지가 없는 작업(%j)은 청하지 않는다', (referenceImages) => {
    renderDetail(jobWith(referenceImages));
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(heading()).toBeNull();
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
  });

  test('닫혀 있는 상세는 청하지 않는다', () => {
    renderDetail(jobWith([{ _id: ENTRY_1, imageId: A, method: 'style' }]), { open: false });
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
  });

  test('같은 이미지가 두 번 적혀 있으면 두 번 그린다', async () => {
    serve([A]);
    renderDetail(jobWith([
      { _id: ENTRY_1, imageId: A, method: 'style' },
      { _id: ENTRY_2, imageId: A, method: 'pose' },
    ]));
    await waitFor(() => expect(drawn()).toEqual([live(A), live(A)]));
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
  });
});
