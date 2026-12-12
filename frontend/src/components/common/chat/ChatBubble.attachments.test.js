import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// 말풍선의 첨부 이미지 (#1419).
//
// 대화 메시지의 첨부에는 이미지의 id 와 그때의 주소가 함께 적혀 있다 ({ imageId, url }). 말풍선은 그 주소를 그리지 않고,
// 적힌 id 로 지금 읽은 이미지의 주소를 그린다. 읽어 오지 못한 이미지는 그리지 않는다.
// 세 화면이 이 말풍선을 쓴다 (글 작업판의 대화 · 대화 이어가기 · 채팅) — 고치는 곳은 여기 하나다.

vi.mock('../../../services/api', () => ({ imageAPI: { getAttachments: vi.fn() } }));

import { imageAPI } from '../../../services/api';
import ChatBubble from './ChatBubble';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const C = 'c'.repeat(24);
const live = (id) => `/api/files/reference/${id}.png?expires=9999999999&sig=live`;
const stored = (id) => ({ imageId: id, url: `/uploads/reference/STORED-${id}.png` });
const serve = (known) => imageAPI.getAttachments.mockImplementation((type, ids) => Promise.resolve({
  data: { success: true, data: { type, items: ids.filter((id) => known.includes(id)).map((id) => ({ _id: id, url: live(id) })) } },
}));

function renderBubble(props) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ChatBubble role="user" content="본문" {...props} />
    </QueryClientProvider>
  );
}
const drawn = () => screen.queryAllByAltText('첨부 이미지').map((el) => el.getAttribute('src'));

beforeEach(() => { vi.clearAllMocks(); });

describe('말풍선의 첨부 이미지 — 적힌 id 로 지금 읽은 이미지를 그린다 (#1419)', () => {
  test('찾은 이미지를 적힌 순서대로 그린다 — 메시지에 적힌 주소는 그리지 않는다', async () => {
    serve([A, B]);
    renderBubble({ attachments: [stored(B), stored(A)] });
    await waitFor(() => expect(drawn()).toEqual([live(B), live(A)]));
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A, B]]]);   // 한 번에 청한다
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('읽어 오기 전에는 첨부를 그리지 않는다 (미리보기를 넣어 두지 않았을 때 — #1483) — 본문은 그대로 보인다', async () => {
    let answer;
    imageAPI.getAttachments.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    renderBubble({ attachments: [stored(A)] });
    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    expect(drawn()).toEqual([]);
    expect(screen.getByText('본문')).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('STORED-');

    answer({ data: { success: true, data: { type: 'image', items: [{ _id: A, url: live(A) }] } } });
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
  });

  test('찾지 못한 이미지(지워졌다 · 내가 첨부할 수 있는 것이 아니다)는 그리지 않는다', async () => {
    serve([A]);
    renderBubble({ attachments: [stored(A), stored(B), stored(C)] });
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('하나도 찾지 못하면 첨부 자리 자체를 그리지 않는다', async () => {
    serve([]);
    renderBubble({ attachments: [stored(A)] });
    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(drawn()).toEqual([]));
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('조회가 실패하면 그리지 않는다 — 적힌 주소로 돌아가지 않는다', async () => {
    imageAPI.getAttachments.mockRejectedValue(new Error('network'));
    renderBubble({ attachments: [stored(A)] });
    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    expect(drawn()).toEqual([]);
    expect(document.body.innerHTML).not.toContain('STORED-');
    expect(screen.getByText('본문')).toBeInTheDocument();
  });

  test('id 가 없는 첨부는 청하지도 그리지도 않는다', async () => {
    serve([A]);
    renderBubble({ attachments: [{ url: '/uploads/reference/STORED-x.png' }, null, stored(A)] });
    await waitFor(() => expect(drawn()).toEqual([live(A)]));
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test('id 가 하나도 없으면 청하지 않는다', () => {
    renderBubble({ attachments: [{ url: '/uploads/reference/STORED-x.png' }] });
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(drawn()).toEqual([]);
    expect(document.body.innerHTML).not.toContain('STORED-');
  });

  test.each([[undefined], [[]]])('첨부가 없는 메시지(%j)는 청하지 않는다', (attachments) => {
    renderBubble({ attachments });
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(screen.getByText('본문')).toBeInTheDocument();
  });

  test('같은 이미지가 두 번 적혀 있으면 두 번 그린다', async () => {
    serve([A]);
    renderBubble({ attachments: [stored(A), stored(A)] });
    await waitFor(() => expect(drawn()).toEqual([live(A), live(A)]));
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
  });

  test('시스템 메시지는 첨부를 청하지 않는다', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ChatBubble role="system" content="안내" attachments={[stored(A)]} /></QueryClientProvider>);
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(screen.getByText('안내')).toBeInTheDocument();
  });
});
