import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// 보낸 직후의 말풍선 (#1483).
//
// 말풍선은 첨부를 id 로 다시 읽어 그린다 (#1419). 채팅 화면은 보낸 직후에 붙여 둘 때 받은 주소를 그 id 묶음의 조회 자리에
// 미리보기로 넣어 둔다 (primeAttachedMedia). 말풍선은 첫 답이 오기 전에는 미리보기를, 답이 오면 답을 그린다.
// 보낸 직후의 줄과 저장본의 줄은 같은 자리를 읽으니, 줄이 바뀌어도 그림이 이어진다.

vi.mock('../services/api', () => ({ imageAPI: { getAttachments: vi.fn() } }));

import { imageAPI } from '../services/api';
import ChatBubble from '../components/common/chat/ChatBubble';
import { attachedMediaKey, primeAttachedMedia, dropPrimedAttachedMedia } from './useAttachedMedia';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const live = (id) => `/api/files/reference/${id}.png?expires=9999999999&sig=live`;
const preview = (id) => `/api/files/reference/${id}.png?expires=1&sig=preview`;
const stored = (id) => ({ imageId: id, url: `/uploads/reference/STORED-${id}.png` });
const sent = (id) => ({ id, url: preview(id) });

// 앱과 같은 묵힘 시간(5분)으로 — 넣어 둔 미리보기가 그 시간 동안 답을 막지 않는지 본다
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } } });
const pending = () => {
  const box = { calls: 0 };
  imageAPI.getAttachments.mockImplementation(() => new Promise((resolve, reject) => { box.calls += 1; box.resolve = resolve; box.reject = reject; }));
  return box;
};
const answerWith = (box, known) => box.resolve({
  data: { success: true, data: { type: 'image', items: known.map((id) => ({ _id: id, url: live(id) })) } },
});
const bubble = (qc, attachments) => (
  <QueryClientProvider client={qc}><ChatBubble role="user" content="본문" attachments={attachments} /></QueryClientProvider>
);
const drawn = () => screen.queryAllByAltText('첨부 이미지').map((el) => el.getAttribute('src'));

beforeEach(() => { vi.clearAllMocks(); });

describe('attachedMediaKey — 같은 id 묶음은 같은 키', () => {
  test('순서 · 대소문자 · 겹침 · 빈 값과 무관하다', () => {
    expect(attachedMediaKey('image', [B, A.toUpperCase(), A, null, ''])).toEqual(['attachedMedia', 'image', [A, B]]);
    expect(attachedMediaKey('image', undefined)).toEqual(['attachedMedia', 'image', []]);
  });
});

describe('primeAttachedMedia — 보낸 첨부의 미리보기를 조회 자리에 넣어 둔다 (#1483)', () => {
  test('키는 보낸 첨부 전부의 id 로, 미리보기는 주소가 있는 것만', () => {
    const qc = newClient();
    const primed = primeAttachedMedia(qc, 'image', [sent(B), { id: A.toUpperCase() }, null, { url: '/x' }]);
    expect(primed.queryKey).toEqual(attachedMediaKey('image', [A, B]));
    const data = qc.getQueryData(attachedMediaKey('image', [A, B]));
    expect(data).toBe(primed.previews);
    expect([...data.entries()]).toEqual([[B, { _id: B, url: preview(B) }]]);
  });

  test('그 자리에 이미 값이 있으면 넣지 않는다', () => {
    const qc = newClient();
    const answer = new Map([[A, { _id: A, url: live(A) }]]);
    qc.setQueryData(attachedMediaKey('image', [A]), answer);
    expect(primeAttachedMedia(qc, 'image', [sent(A)])).toBeNull();
    expect(qc.getQueryData(attachedMediaKey('image', [A]))).toBe(answer);
  });

  test.each([[[]], [undefined], [[{ id: A }]], [[{ id: A, url: '' }]], [[{ id: A, url: 7 }]]])('주소가 하나도 없으면(%j) 넣지 않는다', (entries) => {
    const qc = newClient();
    expect(primeAttachedMedia(qc, 'image', entries)).toBeNull();
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
  });
});

describe('dropPrimedAttachedMedia — 받아들여지지 않은 전송의 미리보기를 걷는다 (#1483)', () => {
  test('그 자리가 아직 넣어 둔 미리보기면 걷는다 — 그 이미지를 그리는 다른 화면은 답이 올 때까지 그리지 않는다', async () => {
    const qc = newClient();
    const primed = primeAttachedMedia(qc, 'image', [sent(A)]);
    expect(dropPrimedAttachedMedia(qc, primed)).toBe(true);
    expect(qc.getQueryData(attachedMediaKey('image', [A]))).toBeUndefined();
    // 읽는 화면이 없으면 자리를 지운다 — 빈 자리가 캐시에 남지 않는다
    expect(qc.getQueryCache().find({ queryKey: attachedMediaKey('image', [A]), exact: true })).toBeUndefined();
    const box = pending();
    render(bubble(qc, [stored(A)]));
    expect(drawn()).toEqual([]);
    await waitFor(() => expect(box.calls).toBe(1));
  });

  test('미리보기를 그리고 있던 말풍선도 곧바로 내리고 다시 읽는다', async () => {
    const box = pending();
    const qc = newClient();
    const primed = primeAttachedMedia(qc, 'image', [sent(A)]);
    render(bubble(qc, [stored(A)]));
    expect(drawn()).toEqual([preview(A)]);
    await waitFor(() => expect(box.calls).toBe(1));
    expect(dropPrimedAttachedMedia(qc, primed)).toBe(true);
    await waitFor(() => expect(drawn()).toEqual([]));
    await waitFor(() => expect(box.calls).toBe(2));
    answerWith(box, [A]);
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('답이 와서 바뀌었으면 답을 둔다', async () => {
    const box = pending();
    const qc = newClient();
    const primed = primeAttachedMedia(qc, 'image', [sent(A)]);
    render(bubble(qc, [stored(A)]));
    await waitFor(() => expect(box.calls).toBe(1));
    answerWith(box, [A]);
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(dropPrimedAttachedMedia(qc, primed)).toBe(false);
    expect(qc.getQueryData(attachedMediaKey('image', [A])).get(A).url).toBe(live(A));
  });

  test('넣지 않았으면(null) 아무것도 하지 않는다 — 앞서 있던 답을 걷지 않는다', () => {
    const qc = newClient();
    const answer = new Map([[A, { _id: A, url: live(A) }]]);
    qc.setQueryData(attachedMediaKey('image', [A]), answer);
    const primed = primeAttachedMedia(qc, 'image', [sent(A)]);
    expect(dropPrimedAttachedMedia(qc, primed)).toBe(false);
    expect(qc.getQueryData(attachedMediaKey('image', [A]))).toBe(answer);
  });
});

describe('말풍선 — 넣어 둔 미리보기를 첫 답이 올 때까지 그린다 (#1483)', () => {
  test('바로 미리보기를 그리고, 묵힘 시간 안이어도 곧바로 다시 읽어 답으로 바꾼다', async () => {
    const box = pending();
    const qc = newClient();
    primeAttachedMedia(qc, 'image', [sent(A), sent(B)]);
    render(bubble(qc, [stored(B), stored(A)]));
    expect(drawn()).toEqual([preview(B), preview(A)]);
    await waitFor(() => expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A, B]]]));
    answerWith(box, [A, B]);
    await waitFor(() => expect(drawn()).toEqual([live(B), live(A)]));
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('보낸 직후의 줄이 저장본의 줄로 바뀌어도(같은 id, 다른 첨부 값) 미리보기가 이어진다', async () => {
    const box = pending();
    const qc = newClient();
    primeAttachedMedia(qc, 'image', [sent(A)]);
    const view = render(bubble(qc, [{ imageId: A, url: preview(A) }]));
    expect(drawn()).toEqual([preview(A)]);
    view.rerender(bubble(qc, [stored(A)]));
    expect(drawn()).toEqual([preview(A)]);
    await waitFor(() => expect(box.calls).toBe(1));
    answerWith(box, [A]);
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(box.calls).toBe(1);
  });

  test('답에 없는 이미지는 답이 오면 사라진다', async () => {
    const box = pending();
    const qc = newClient();
    primeAttachedMedia(qc, 'image', [sent(A), sent(B)]);
    render(bubble(qc, [stored(A), stored(B)]));
    expect(drawn()).toEqual([preview(A), preview(B)]);
    await waitFor(() => expect(box.calls).toBe(1));
    answerWith(box, [A]);
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
  });

  test('다시 읽기가 실패하면 미리보기가 남는다 — 메시지에 적힌 주소로는 가지 않는다', async () => {
    const box = pending();
    const qc = newClient();
    primeAttachedMedia(qc, 'image', [sent(A)]);
    render(bubble(qc, [stored(A)]));
    await waitFor(() => expect(box.calls).toBe(1));
    box.reject(new Error('network'));
    await waitFor(() => expect(qc.getQueryState(attachedMediaKey('image', [A])).status).toBe('error'));
    expect(drawn()).toEqual([preview(A)]);
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('조회 자리가 캐시에서 걷힌 뒤에는 미리보기도 없다 — 다시 뜬 말풍선은 답이 올 때까지 그리지 않는다', async () => {
    const box = pending();
    const qc = newClient();
    primeAttachedMedia(qc, 'image', [sent(A), sent(B)]);
    const view = render(bubble(qc, [stored(A), stored(B)]));
    await waitFor(() => expect(box.calls).toBe(1));
    answerWith(box, [B]);   // A 는 찾지 못했다
    await waitFor(() => expect(drawn()).toEqual([live(B)]));
    view.unmount();
    qc.removeQueries({ queryKey: ['attachedMedia'] });   // 아무도 읽지 않은 채 시간이 지나 걷힌 것과 같다

    const again = pending();
    render(bubble(qc, [stored(A), stored(B)]));
    expect(drawn()).toEqual([]);
    await waitFor(() => expect(again.calls).toBe(1));
    answerWith(again, [B]);
    await waitFor(() => expect(drawn()).toEqual([live(B)]));
    expect(document.body.innerHTML).not.toContain(preview(A));
  });

  test('같은 묶음의 답이 이미 있으면 미리보기 대신 그 답을 그린다', async () => {
    const qc = newClient();
    qc.setQueryData(attachedMediaKey('image', [A]), new Map([[A, { _id: A, url: live(A) }]]));
    primeAttachedMedia(qc, 'image', [sent(A)]);
    render(bubble(qc, [stored(A)]));
    expect(drawn()).toEqual([live(A)]);
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();   // 묵힘 시간 안의 답 — 다시 읽지 않는다
  });

  test('미리보기를 넣지 않은 첨부는 지금처럼 답이 올 때까지 그리지 않는다', async () => {
    const box = pending();
    const qc = newClient();
    render(bubble(qc, [stored(A)]));
    expect(drawn()).toEqual([]);
    await waitFor(() => expect(box.calls).toBe(1));
    answerWith(box, [A]);
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(document.body.innerHTML).not.toContain('STORED-');
  });
});
