import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  chunkIds, bulkDeleteInChunks, describeInterruptedDelete, JOB_BULK_DELETE_MAX,
  chunkHistoryItems, bulkDeleteHistoryInChunks, HISTORY_BULK_DELETE_MAX,
} from './bulkDeleteChunks';

const ids = (n, prefix = 'j') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const ok = (chunk) => ({ data: { deleted: chunk.length, skipped: 0, deletedImagesCount: chunk.length, deletedVideosCount: 0, deletedAudiosCount: 0, results: chunk.map((id) => ({ id, status: 'deleted' })) } });

describe('서버 상한과 같은 값을 쓴다', () => {
  it('JOB_BULK_DELETE_MAX 는 서버의 BULK_DELETE_MAX 와 같다', () => {
    const server = fs.readFileSync(path.resolve(__dirname, '../../../src/routes/jobs.js'), 'utf8');
    const m = server.match(/const BULK_DELETE_MAX = (\d+);/);
    expect(m).not.toBeNull();
    expect(JOB_BULK_DELETE_MAX).toBe(Number(m[1]));
  });
});

describe('chunkIds', () => {
  it('상한 이하면 한 묶음', () => {
    expect(chunkIds(ids(200))).toHaveLength(1);
    expect(chunkIds(ids(1))).toEqual([['j0']]);
  });
  it('상한을 넘으면 나눈다 — 어느 묶음도 상한을 넘지 않는다', () => {
    const chunks = chunkIds(ids(201));
    expect(chunks.map((c) => c.length)).toEqual([200, 1]);
    expect(chunkIds(ids(450)).map((c) => c.length)).toEqual([200, 200, 50]);
  });
  it('순서를 지키고, 빠지거나 겹치는 id 가 없다', () => {
    const all = ids(450);
    expect(chunkIds(all).flat()).toEqual(all);
  });
  it('같은 id 가 두 번 있으면 한 번만 보낸다', () => {
    expect(chunkIds(['a', 'b', 'a', 'c', 'b'])).toEqual([['a', 'b', 'c']]);
  });
  it.each([undefined, null, [], [null, undefined, '']])('지울 것이 없으면(%j) 묶음도 없다', (input) => {
    expect(chunkIds(input)).toEqual([]);
  });
  it.each([0, -1, 1.5, NaN, '200'])('묶음 크기가 %p 면 던진다 (무한 반복 · 전부 한 묶음 방지)', (size) => {
    expect(() => chunkIds(ids(3), size)).toThrow();
  });
});

describe('bulkDeleteInChunks', () => {
  it('200건 이하면 요청 한 번', async () => {
    const send = vi.fn(async (chunk) => ok(chunk));
    const r = await bulkDeleteInChunks(ids(200), send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(r.deleted).toBe(200);
  });

  it('201건이면 두 번에 나눠 보내고 결과를 합친다', async () => {
    const send = vi.fn(async (chunk) => ok(chunk));
    const r = await bulkDeleteInChunks(ids(201), send);
    expect(send.mock.calls.map(([c]) => c.length)).toEqual([200, 1]);
    expect(r).toMatchObject({ deleted: 201, skipped: 0, deletedImagesCount: 201 });
    expect(r.results).toHaveLength(201);
  });

  it('고른 것만 보낸다 — 보낸 id 를 모두 모으면 고른 것과 같다', async () => {
    const all = ids(450);
    const sent = [];
    await bulkDeleteInChunks(all, async (chunk) => { sent.push(...chunk); return ok(chunk); });
    expect(sent).toEqual(all);
  });

  it('차례로 보낸다 — 앞 묶음이 끝나기 전에 다음을 보내지 않는다', async () => {
    const events = [];
    await bulkDeleteInChunks(ids(401), async (chunk) => {
      events.push(`start:${chunk[0]}`);
      await new Promise((r) => setTimeout(r, 1));
      events.push(`end:${chunk[0]}`);
      return ok(chunk);
    });
    expect(events).toEqual(['start:j0', 'end:j0', 'start:j200', 'end:j200', 'start:j400', 'end:j400']);
  });

  it('건너뛴 것과 콘텐츠 건수도 합친다', async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ data: { deleted: 198, skipped: 2, deletedImagesCount: 10, deletedVideosCount: 3, deletedAudiosCount: 1 } })
      .mockResolvedValueOnce({ data: { deleted: 1, skipped: 0, deletedImagesCount: 0, deletedVideosCount: 1, deletedAudiosCount: 0 } });
    const r = await bulkDeleteInChunks(ids(201), send);
    expect(r).toMatchObject({ deleted: 199, skipped: 2, deletedImagesCount: 10, deletedVideosCount: 4, deletedAudiosCount: 1 });
  });

  it('중간에 실패하면 거기서 멈추고, 그때까지 지운 수와 남은 수를 알린다', async () => {
    const send = vi.fn()
      .mockImplementationOnce(async (chunk) => ok(chunk))
      .mockRejectedValueOnce(new Error('network'));
    const err = await bulkDeleteInChunks(ids(450), send).catch((e) => e);
    expect(err.message).toBe('network');
    expect(send).toHaveBeenCalledTimes(2);          // 세 번째 묶음은 보내지 않는다
    expect(err.partial.deleted).toBe(200);
    // 실패한 둘째 묶음(200건)은 지워졌는지 모른다. 셋째 묶음(50건)은 보내지 않았다
    expect(err.unknown).toBe(200);
    expect(err.remaining).toBe(50);
  });

  it('확인된 수 + 모르는 수 + 안 보낸 수 = 고른 수 (앞 묶음에 건너뜀이 있어도)', async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ data: { deleted: 198, skipped: 2 } })
      .mockRejectedValueOnce(new Error('network'));
    const err = await bulkDeleteInChunks(ids(450), send).catch((e) => e);
    expect(err.partial.deleted + err.partial.skipped + err.unknown + err.remaining).toBe(450);
    expect(err.partial).toMatchObject({ deleted: 198, skipped: 2 });
  });

  it('첫 묶음에서 실패하면 지운 것 0, 남은 것 전부', async () => {
    const err = await bulkDeleteInChunks(ids(250), async () => { throw new Error('boom'); }).catch((e) => e);
    expect(err.partial.deleted).toBe(0);
    expect(err.unknown).toBe(200);     // 첫 묶음도 서버에서 일부가 지워졌을 수 있다
    expect(err.remaining).toBe(50);
  });

  it('지울 것이 없으면 요청을 보내지 않는다', async () => {
    const send = vi.fn();
    expect((await bulkDeleteInChunks([], send)).deleted).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('응답에 숫자가 없어도 합계가 깨지지 않는다', async () => {
    const r = await bulkDeleteInChunks(ids(2), async () => ({ data: { deleted: 'x' } }));
    expect(r.deleted).toBe(0);
    expect(await bulkDeleteInChunks(ids(2), async () => undefined)).toMatchObject({ deleted: 0, skipped: 0 });
  });
});

describe('describeInterruptedDelete — 무엇이 지워졌고 무엇을 모르는지 나눠 말한다', () => {
  it('지워진 것 · 모르는 것 · 안 보낸 것을 모두 적는다', () => {
    const msg = describeInterruptedDelete({ partial: { deleted: 198, skipped: 2 }, unknown: 200, remaining: 50 }, 'network');
    expect(msg).toContain('198개는 지워졌습니다');
    expect(msg).toContain('2개는 건너뛰었습니다');
    expect(msg).toContain('200개는 지워졌는지 확인하지 못했습니다');
    expect(msg).toContain('50개는 보내지 않았습니다');
    expect(msg).toContain('(network)');
  });

  it('첫 묶음에서 실패해도 "안 지워졌다"고 말하지 않는다', () => {
    const msg = describeInterruptedDelete({ partial: { deleted: 0, skipped: 0 }, unknown: 37, remaining: 0 }, 'boom');
    expect(msg).toContain('37개는 지워졌는지 확인하지 못했습니다');
    expect(msg).not.toContain('지워졌습니다,');
    expect(msg).not.toContain('보내지 않았습니다');
  });

  it('값이 비어 있어도 던지지 않는다', () => {
    // 한 건 삭제도 이 문구를 쓴다 (#1390) — '선택 삭제'라고 하지 않고, 목록을 이미 읽었다고도 하지 않는다
    expect(describeInterruptedDelete(undefined).startsWith('삭제가 중간에 멈췄습니다')).toBe(true);
    expect(describeInterruptedDelete({})).toContain('목록을 다시 읽습니다');
    expect(describeInterruptedDelete({})).not.toContain('읽었으니');
  });
});

describe('히스토리 일괄 삭제 — 종류가 섞인 항목 (#1378)', () => {
  const items = (n, kind = 'generation') => Array.from({ length: n }, (_, i) => ({ kind, id: `${kind}-${i}` }));
  const okItems = (chunk) => ({ data: { deleted: chunk.length, skipped: 0, results: chunk.map((it) => ({ ...it, status: 'deleted' })) } });

  it('HISTORY_BULK_DELETE_MAX 는 서버의 상한과 같다', () => {
    const server = fs.readFileSync(path.resolve(__dirname, '../../../src/services/historyDeletion.js'), 'utf8');
    const m = server.match(/const BULK_DELETE_MAX = (\d+);/);
    expect(m).not.toBeNull();
    expect(HISTORY_BULK_DELETE_MAX).toBe(Number(m[1]));
  });

  it('상한씩 나누고, 같은 항목은 한 번만 — 종류가 다르면 id 가 같아도 다른 항목이다', () => {
    const list = [...items(250), { kind: 'generation', id: 'generation-0' }, { kind: 'chat', id: 'generation-0' }];
    const chunks = chunkHistoryItems(list);
    expect(chunks.map((c) => c.length)).toEqual([200, 51]);
    expect(chunks[1].at(-1)).toEqual({ kind: 'chat', id: 'generation-0' });
  });

  it('종류와 id 만 보낸다 — 원본 문서 같은 덤은 떼고, 모양이 틀린 것은 버린다', () => {
    expect(chunkHistoryItems([{ kind: 'chat', id: 7, raw: { big: true } }, null, {}, { kind: 'chat' }, { id: 'x' }, 'nope'])).toEqual([[{ kind: 'chat', id: '7' }]]);
    expect(chunkHistoryItems(undefined)).toEqual([]);
    expect(() => chunkHistoryItems(items(3), 0)).toThrow();
  });

  it('차례로 보내고 결과를 합친다', async () => {
    const send = vi.fn(async (chunk) => okItems(chunk));
    const totals = await bulkDeleteHistoryInChunks(items(450), send);
    expect(send.mock.calls.map(([c]) => c.length)).toEqual([200, 200, 50]);
    expect(totals.deleted).toBe(450);
    expect(totals.results).toHaveLength(450);
  });

  it('중간에 실패하면 멈추고, 지워진 수 · 모르는 수 · 보내지 않은 수를 오류에 싣는다', async () => {
    const send = vi.fn().mockImplementationOnce(async (chunk) => okItems(chunk)).mockRejectedValueOnce(new Error('boom'));
    const error = await bulkDeleteHistoryInChunks(items(450), send).catch((e) => e);
    expect(send).toHaveBeenCalledTimes(2);
    expect(error.partial.deleted).toBe(200);
    expect(error.unknown).toBe(200);
    expect(error.remaining).toBe(50);
  });

  it('고른 것이 없으면 아무것도 보내지 않는다', async () => {
    const send = vi.fn();
    expect((await bulkDeleteHistoryInChunks([], send)).deleted).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });
});
