/**
 * 저장된 첨부를 id 로 다시 읽는 규칙 (#1419)
 *
 * 작업 입력 · 대화 메시지에 적힌 첨부에는 그때의 주소가 함께 들어 있다. 화면은 그 주소를 그리지 않고,
 * 적힌 id 로 지금 읽은 미디어만 그린다. 여기서 고정하는 것:
 *   - 값에서 id 를 읽는 규칙이 서버와 같다 (같은 사례 표를 읽는다)
 *   - 조회는 서버의 한도(50)로 나눠 청하고, 찾지 못한 id 는 결과에 없다
 *   - 폼에 넣는 값은 찾아 온 문서로만 만든다 — 저장된 값에서는 id 밖에 읽지 않는다
 *   - 조회가 실패한 것과 찾지 못한 것은 다르게 끝난다
 * 화면이 실제로 그리는 것과 보내는 것은 pages/ImageGeneration.continueAttachments.test.js 가 본다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('../services/api', () => ({ imageAPI: { getAttachments: vi.fn() } }));

import { imageAPI } from '../services/api';
import {
  LOOKUP_LIMIT, isAttachmentType, attachmentIdOf, storedAttachmentIds,
  lookupAttachedMedia, attachmentEntries, restoreStoredAttachments, attachmentRestoreNotice,
} from './attachedMedia';

const idOf = (n) => n.toString(16).padStart(24, '0');
const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const C = 'c'.repeat(24);
const doc = (id, extra = {}) => ({ _id: id, url: `/api/files/reference/${id}.png?expires=9999999999&sig=live`, originalName: `${id.slice(0, 3)}.png`, ...extra });
// 서버 응답의 꼴 — 찾은 것만, 청한 순서로
const answerWith = (known) => (type, ids) => Promise.resolve({ data: { success: true, data: { type, items: ids.filter((id) => known[id]).map((id) => known[id]) } } });

beforeEach(() => { vi.clearAllMocks(); });

describe('값에서 id 를 읽는 규칙 — 서버와 같은 사례 표', () => {
  const cases = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../src/tests/fixtures/attachmentIdCases.json'), 'utf8'));

  test('표가 비어 있지 않다', () => { expect(cases.length).toBeGreaterThan(20); });

  test.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    expect(attachmentIdOf(c.entry, c.type)).toBe(c.id);
  });

  test('없는 값(undefined)은 첨부가 아니다', () => {
    expect(attachmentIdOf(undefined, 'image')).toBeNull();
  });
});

describe('isAttachmentType', () => {
  test.each(['image', 'video', 'audio'])('%s 는 첨부 칸이다', (type) => { expect(isAttachmentType(type)).toBe(true); });
  test.each(['string', 'number', 'select', 'baseModel', 'boolean', undefined, null, ''])('%s 는 첨부 칸이 아니다', (type) => {
    expect(isAttachmentType(type)).toBe(false);
  });
});

describe('storedAttachmentIds — 칸에 저장된 값의 id 들', () => {
  test.each([
    ['목록', [{ imageId: A }, { imageId: B }], [A, B]],
    ['하나(목록이 아님)', { imageId: A }, [A]],
    ['글 하나', A, [A]],
    ['같은 id 가 두 번이면 두 번', [{ imageId: A }, { imageId: A }], [A, A]],
    ['읽을 수 없는 원소는 뺀다', [{ imageId: A }, null, {}, 7, [B]], [A]],
    ['빈 목록', [], []],
    ['null', null, []],
    ['undefined', undefined, []],
    ['빈 글', '', []],
    ['0', 0, []],
  ])('%s', (_label, raw, ids) => {
    expect(storedAttachmentIds(raw, 'image')).toEqual(ids);
  });

  test('칸의 종류에 따라 읽는 칸이 다르다', () => {
    const raw = [{ videoId: A }, { audioId: B }, { imageId: C }];
    expect(storedAttachmentIds(raw, 'image')).toEqual([C]);
    expect(storedAttachmentIds(raw, 'video')).toEqual([A, C]);
    expect(storedAttachmentIds(raw, 'audio')).toEqual([B, C]);
  });
});

describe('lookupAttachedMedia — id 로 미디어를 찾는다', () => {
  test('찾은 것만 id → 문서로 돌려준다. 찾지 못한 id 는 없다', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({ [A]: doc(A), [C]: doc(C) }));
    const found = await lookupAttachedMedia('image', [A, B, C]);
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A, B, C]]]);
    expect([...found.keys()]).toEqual([A, C]);
    expect(found.get(A)).toEqual(doc(A));
    expect(found.has(B)).toBe(false);
  });

  test('같은 id 는 한 번만 청하고, 대문자로 적힌 id 는 소문자로 청한다', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({ [A]: doc(A) }));
    const found = await lookupAttachedMedia('image', [A, A.toUpperCase(), A]);
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
    expect(found.get(A)).toEqual(doc(A));
  });

  test('id 꼴이 아닌 값은 청하지 않는다 — 한 개 때문에 요청 전체가 거절되지 않게', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({ [A]: doc(A) }));
    await lookupAttachedMedia('image', [A, 'not-an-id', '[object Object]', '', `${A}0`, 12345]);
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
  });

  test.each([[[]], [undefined], [['x', '']]])('청할 id 가 없으면 요청하지 않는다 — %j', async (ids) => {
    const found = await lookupAttachedMedia('image', ids);
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(found.size).toBe(0);
  });

  test('서버의 한도(50)로 나눠 청한다', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => idOf(i + 1));
    const known = Object.fromEntries(ids.map((id) => [id, doc(id)]));
    imageAPI.getAttachments.mockImplementation(answerWith(known));
    const found = await lookupAttachedMedia('image', ids);
    expect(LOOKUP_LIMIT).toBe(50);
    expect(imageAPI.getAttachments.mock.calls.map(([, asked]) => asked.length)).toEqual([50, 50, 20]);
    expect(imageAPI.getAttachments.mock.calls.flatMap(([, asked]) => asked)).toEqual(ids);
    expect(found.size).toBe(120);
  });

  test('종류를 그대로 넘긴다', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({}));
    await lookupAttachedMedia('video', [A]);
    await lookupAttachedMedia('audio', [B]);
    expect(imageAPI.getAttachments.mock.calls).toEqual([['video', [A]], ['audio', [B]]]);
  });

  test('요청이 실패하면 던진다 — 빈 결과로 바꾸지 않는다', async () => {
    imageAPI.getAttachments.mockRejectedValue(new Error('network'));
    await expect(lookupAttachedMedia('image', [A])).rejects.toThrow('network');
  });

  test('나눠 청하다 뒤의 요청이 실패해도 던진다', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => idOf(i + 1));
    imageAPI.getAttachments
      .mockImplementationOnce(answerWith(Object.fromEntries(ids.map((id) => [id, doc(id)]))))
      .mockRejectedValueOnce(new Error('second'));
    await expect(lookupAttachedMedia('image', ids)).rejects.toThrow('second');
  });

  test('응답에 목록이 없으면 찾은 것이 없는 것이다', async () => {
    imageAPI.getAttachments.mockResolvedValue({ data: { success: true, data: {} } });
    expect((await lookupAttachedMedia('image', [A])).size).toBe(0);
  });
});

describe('attachmentEntries — 찾아 온 문서로 첨부 칸의 값을 만든다', () => {
  const found = new Map([[A, doc(A)], [C, doc(C, { thumbnailUrl: '/api/files/videos/c.jpg?expires=9999999999&sig=live' })]]);

  test.each([
    ['image', { imageId: A, image: doc(A) }],
    ['video', { videoId: A, video: doc(A) }],
    ['audio', { audioId: A, audio: doc(A) }],
  ])('%s 칸의 값은 폼의 그 칸이 쓰는 꼴이다', (type, entry) => {
    expect(attachmentEntries(type, [A], found)).toEqual([entry]);
  });

  test('적힌 순서대로, 찾지 못한 id 는 뺀다', () => {
    expect(attachmentEntries('image', [C, B, A], found).map((e) => e.imageId)).toEqual([C, A]);
  });

  test('같은 id 가 두 번 적혀 있으면 두 번 넣는다', () => {
    expect(attachmentEntries('image', [A, A], found).map((e) => e.imageId)).toEqual([A, A]);
  });

  test('대문자로 적힌 id 도 찾는다 — 값에는 문서의 id 가 들어간다', () => {
    expect(attachmentEntries('image', [A.toUpperCase()], found)).toEqual([{ imageId: A, image: doc(A) }]);
  });

  test('값에 든 문서는 찾아 온 그 문서다', () => {
    expect(attachmentEntries('video', [C], found)[0].video).toBe(found.get(C));
  });

  test('찾은 것이 없으면 빈 목록', () => {
    expect(attachmentEntries('image', [B], found)).toEqual([]);
    expect(attachmentEntries('image', [], found)).toEqual([]);
    expect(attachmentEntries('image', undefined, found)).toEqual([]);
  });
});

describe('restoreStoredAttachments — 계속하기의 첨부를 지금 읽은 문서로 되살린다', () => {
  const stored = {
    start_image: { type: 'image', ids: [A, B] },
    end_image: { type: 'image', ids: [C] },
    clip: { type: 'video', ids: [idOf(1)] },
    voice: { type: 'audio', ids: [idOf(2)] },
  };

  test('종류마다 한 번 청하고, 칸마다 찾은 것으로 값을 만든다', async () => {
    const known = { [A]: doc(A), [C]: doc(C), [idOf(1)]: doc(idOf(1)) };
    imageAPI.getAttachments.mockImplementation(answerWith(known));
    const out = await restoreStoredAttachments(stored);
    expect(imageAPI.getAttachments.mock.calls).toEqual([
      ['image', [A, B, C]],
      ['video', [idOf(1)]],
      ['audio', [idOf(2)]],
    ]);
    expect(out.values).toEqual({
      start_image: [{ imageId: A, image: doc(A) }],
      end_image: [{ imageId: C, image: doc(C) }],
      clip: [{ videoId: idOf(1), video: doc(idOf(1)) }],
    });   // voice 는 찾은 것이 없어 값이 없다
    expect(out.missing).toBe(2);   // start_image 의 B, voice 의 오디오
  });

  test('다 찾으면 빠진 것이 0 이다', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({ [A]: doc(A), [B]: doc(B) }));
    const out = await restoreStoredAttachments({ start_image: { type: 'image', ids: [A, B] } });
    expect(out).toEqual({ values: { start_image: [{ imageId: A, image: doc(A) }, { imageId: B, image: doc(B) }] }, missing: 0 });
  });

  test('이미지 id 가 영상 칸에 적혀 있으면 영상으로 청한다 — 종류는 칸의 것이다', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({}));
    const out = await restoreStoredAttachments({ clip: { type: 'video', ids: [A] } });
    expect(imageAPI.getAttachments.mock.calls).toEqual([['video', [A]]]);
    expect(out).toEqual({ values: {}, missing: 1 });
  });

  test('id 꼴이 아닌 값은 찾지 못한 것으로 센다', async () => {
    imageAPI.getAttachments.mockImplementation(answerWith({ [A]: doc(A) }));
    const out = await restoreStoredAttachments({ start_image: { type: 'image', ids: [A, 'not-an-id'] } });
    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A]]]);
    expect(out.missing).toBe(1);
  });

  test('되살릴 첨부가 없으면 요청하지 않는다', async () => {
    expect(await restoreStoredAttachments({})).toEqual({ values: {}, missing: 0 });
    expect(await restoreStoredAttachments(undefined)).toEqual({ values: {}, missing: 0 });
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
  });

  test('조회가 실패하면 던진다 — "모두 찾지 못함"으로 끝나지 않는다', async () => {
    imageAPI.getAttachments.mockRejectedValue(new Error('down'));
    await expect(restoreStoredAttachments(stored)).rejects.toThrow('down');
  });

  test('한 종류의 조회만 실패해도 던진다', async () => {
    imageAPI.getAttachments
      .mockImplementationOnce(answerWith({ [A]: doc(A) }))
      .mockRejectedValueOnce(new Error('video down'));
    await expect(restoreStoredAttachments(stored)).rejects.toThrow('video down');
  });
});

describe('attachmentRestoreNotice — 다 옮기지 못했을 때의 알림', () => {
  test('다 옮겼으면 알리지 않는다', () => {
    expect(attachmentRestoreNotice({ failed: false, missing: 0 })).toBeNull();
    expect(attachmentRestoreNotice({ failed: false })).toBeNull();
    expect(attachmentRestoreNotice({ failed: false, missing: undefined })).toBeNull();
  });

  test('찾지 못한 첨부는 개수와 함께 알린다', () => {
    expect(attachmentRestoreNotice({ failed: false, missing: 2 }))
      .toBe('이전 작업의 첨부 2개는 찾지 못해 옮기지 않았습니다. 필요하면 다시 골라 주세요.');
  });

  test('조회가 실패한 것은 다른 말로 알린다 — 찾지 못한 것으로 적지 않는다', () => {
    const failed = attachmentRestoreNotice({ failed: true, missing: undefined });
    expect(failed).toBe('이전 작업의 첨부를 불러오지 못했습니다. 첨부는 다시 골라 주세요.');
    expect(attachmentRestoreNotice({ failed: true, missing: 3 })).toBe(failed);
  });
});
