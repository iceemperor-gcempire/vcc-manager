import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { chunkIds, bulkDeleteInChunks, JOB_BULK_DELETE_MAX } from './bulkDeleteChunks';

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
    expect(err.remaining).toBe(250);
  });

  it('첫 묶음에서 실패하면 지운 것 0, 남은 것 전부', async () => {
    const err = await bulkDeleteInChunks(ids(250), async () => { throw new Error('boom'); }).catch((e) => e);
    expect(err.partial.deleted).toBe(0);
    expect(err.remaining).toBe(250);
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
