/**
 * download_result 가 백엔드의 어느 주소를 어떤 메서드로 부르는지 (#1420).
 *
 * 서명 주소를 쓰지 못할 때(stdio 모드 · HTTP 모드에서 VCC_BASE_URL_FOR_MCP 미설정) 파일을 직접 받는다.
 * 그 주소가 MCP 키 허용 목록에 빠져 있었는데, 경로를 도구 안에서 조립해 대조 검사가 보지 못했다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMediaTools } from '../../src/tools/media.js';

const ID = '5f0000000000000000000001';
const KINDS = [
  ['image', 'generated', 'image', 'a.png'],
  ['video', 'videos', 'video', 'a.mp4'],
  ['audio', 'audios', 'audio', 'a.mp3'],
];

/** 도구를 등록해 download_result 의 처리 함수와, 백엔드 호출 기록을 돌려준다 */
function setup(transport) {
  const tools = {};
  const calls = [];
  const server = { tool: (name, ...rest) => { tools[name] = rest[rest.length - 1]; } };
  const apiRequest = async (path, options) => {
    calls.push([path, options]);
    // 파일은 POST 로 물었을 때만 준다. 조회는 GET(옵션 없음)이어야 한다 — 메서드가 바뀌면 여기서 깨진다
    if (path.endsWith('/download')) {
      assert.equal(options?.method, 'POST');
      return { buffer: Buffer.from('bytes') };
    }
    assert.equal(options, undefined);
    const key = path.includes('/videos/') ? 'video' : path.includes('/audios/') ? 'audio' : 'image';
    const name = KINDS.find((k) => k[2] === key)[3];
    // 조회가 알려 주는 크기(99)와 실제로 받은 파일의 크기(5)를 다르게 둔다 — 어느 쪽을 돌려주는지 가린다
    return { [key]: { originalName: name, size: 99, url: `/api/files/x/${name}?expires=1&sig=s` } };
  };
  registerMediaTools(server, apiRequest, { transport });
  return { download: tools.download_result, calls };
}

const withBaseUrl = async (value, run) => {
  const before = process.env.VCC_BASE_URL_FOR_MCP;
  if (value === undefined) delete process.env.VCC_BASE_URL_FOR_MCP; else process.env.VCC_BASE_URL_FOR_MCP = value;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.VCC_BASE_URL_FOR_MCP; else process.env.VCC_BASE_URL_FOR_MCP = before;
  }
};

for (const [mediaType, segment, , filename] of KINDS) {
  test(`stdio — ${mediaType}: 조회는 GET, 파일은 POST …/${segment}/:id/download 로 받아 디스크에 쓴다`, async () => {
    const dir = await mkdtemp(join(tmpdir(), `vcc-mcp-dl-${process.pid}-`));
    try {
      const { download, calls } = setup('stdio');
      const result = await download({ mediaId: ID, mediaType, downloadDir: dir });
      assert.deepEqual(calls, [
        [`/images/${segment}/${ID}`, undefined],
        [`/images/${segment}/${ID}/download`, { method: 'POST', responseType: 'buffer' }],
      ]);
      const body = JSON.parse(result.content[0].text);
      assert.equal(body.responseType, 'file');
      assert.equal(body.size, 5);   // 받은 파일의 크기 (조회가 알려 준 99 가 아니다)
      assert.equal((await readFile(join(dir, filename))).toString(), 'bytes');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test('http · 기준 주소 없음 — 이미지는 POST …/download 로 받아 base64 로 돌려준다', async () => {
  await withBaseUrl(undefined, async () => {
    const { download, calls } = setup('http');
    const result = await download({ mediaId: ID, mediaType: 'image' });
    assert.deepEqual(calls.map((c) => c[0]), [`/images/generated/${ID}`, `/images/generated/${ID}/download`]);
    assert.equal(calls[0][1], undefined);
    assert.deepEqual(calls[1][1], { method: 'POST', responseType: 'buffer' });
    assert.equal(result.content.find((c) => c.type === 'image').data, Buffer.from('bytes').toString('base64'));
    assert.equal(JSON.parse(result.content.find((c) => c.type === 'text').text).size, 5);
  });
});

test('http · 기준 주소 없음 — 영상 · 오디오는 파일을 받지 않고 정보만 돌려준다', async () => {
  await withBaseUrl(undefined, async () => {
    for (const mediaType of ['video', 'audio']) {
      const { download, calls } = setup('http');
      const result = await download({ mediaId: ID, mediaType });
      assert.deepEqual(calls, [[`/images/${mediaType === 'video' ? 'videos' : 'audios'}/${ID}`, undefined]]);
      const body = JSON.parse(result.content[0].text);
      assert.equal(body.responseType, 'metadata');
      assert.equal(body.size, 99);   // 파일을 받지 않았으니 조회가 알려 준 크기다
    }
  });
});

test('http · 기준 주소 있음 — 파일을 받지 않고 서명 주소를 돌려준다', async () => {
  await withBaseUrl('https://vcc.example.com', async () => {
    const { download, calls } = setup('http');
    const result = await download({ mediaId: ID, mediaType: 'video' });
    assert.deepEqual(calls, [[`/images/videos/${ID}`, undefined]]);
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.responseType, 'signedUrl');
    assert.equal(body.signedUrl, 'https://vcc.example.com/api/files/x/a.mp4?expires=1&sig=s');
  });
});
