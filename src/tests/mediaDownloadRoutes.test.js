/**
 * 생성물 내려받기 (POST /images/{generated,videos,audios}/:id/download) — 실제 라우터와 실제 모델 인스턴스로 돌린다 (#1420).
 *
 * MCP 의 download_result 가 서명 주소를 쓰지 못할 때(stdio 모드 등) 이 경로로 파일을 받는다.
 * 오디오 쪽은 모델에 없는 메서드를 불러 소유자에게도 500 이었는데, 이 경로를 부르는 테스트가 없어 아무도 몰랐다.
 * 세 종류를 같은 표로 돌려, 한 종류만 어긋나는 일이 다시 생기면 여기서 깨지게 한다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');

const OWNER = new mongoose.Types.ObjectId();
const OTHER = new mongoose.Types.ObjectId();
const BYTES = Buffer.from('vcc-download-test-bytes');

let dir;
let file;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), `vcc-download-${process.pid}-`));
  file = path.join(dir, 'result.bin');
  fs.writeFileSync(file, BYTES);
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
afterEach(() => jest.restoreAllMocks());

/** 로그인한 사용자를 넣고 실제 이미지 라우터를 단다 */
const appAs = (userId) => {
  const app = express();
  app.use((req, res, next) => { req.user = { _id: userId, isAdmin: false }; next(); });
  // eslint-disable-next-line global-require
  app.use('/images', require('../routes/images'));
  return app;
};

/**
 * 실제 모델 인스턴스 — 라우트가 부르는 메서드가 모델에 정말 있는지까지 본다. 저장만 흉내 낸다.
 * 조회는 그 문서의 id 로 물었을 때만 문서를 준다 (라우트가 주소의 id 로 찾는지 본다).
 */
const stored = (Model, fields) => {
  const doc = new Model({
    userId: OWNER, path: file, originalName: 'result.bin', filename: 'result.bin', isPublic: false,
    url: '/uploads/generated/result.bin', mimeType: 'application/octet-stream', size: BYTES.length, ...fields,
  });
  doc.save = jest.fn().mockResolvedValue(doc);
  jest.spyOn(Model, 'findById').mockImplementation(async (id) => (String(id) === String(doc._id) ? doc : null));
  return doc;
};
const urlOf = (segment, doc) => `/images/${segment}/${doc._id}/download`;

describe.each([
  ['이미지', 'generated', GeneratedImage],
  ['영상', 'videos', GeneratedVideo],
  ['오디오', 'audios', GeneratedAudio],
])('%s 내려받기', (label, segment, Model) => {
  test('라우트가 부르는 메서드가 모델에 있다', () => {
    expect(typeof Model.schema.methods.incrementDownloadCount).toBe('function');
  });

  test('소유자 — 파일을 그대로 받고, 내려받은 횟수가 하나 오른다', async () => {
    const doc = stored(Model, { downloadCount: 2 });
    const res = await request(appAs(OWNER)).post(urlOf(segment, doc)).buffer(true).parse((r, cb) => { const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, BYTES)).toBe(0);
    expect(doc.downloadCount).toBe(3);
    expect(doc.save).toHaveBeenCalledTimes(1);
  });

  test('남의 비공개 생성물 — 403, 횟수도 오르지 않는다', async () => {
    const doc = stored(Model, {});
    const res = await request(appAs(OTHER)).post(urlOf(segment, doc));
    expect(res.status).toBe(403);
    expect(doc.save).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('result.bin');
  });

  test('남이 공개로 표시한 생성물 — 로그인한 사용자는 받는다 (지금의 규칙)', async () => {
    const doc = stored(Model, { isPublic: true });
    const res = await request(appAs(OTHER)).post(urlOf(segment, doc));
    expect(res.status).toBe(200);
  });

  test('다른 id 로 물으면 그 문서를 주지 않는다 — 404', async () => {
    stored(Model, {});
    const res = await request(appAs(OWNER)).post(`/images/${segment}/${new mongoose.Types.ObjectId()}/download`);
    expect(res.status).toBe(404);
  });

  test('테스트가 쓰는 문서는 모델의 검증을 통과하는 꼴이다 — 저장을 흉내 내도 실제와 어긋나지 않게', () => {
    const doc = stored(Model, {});
    const problems = doc.validateSync();
    expect(problems ? Object.keys(problems.errors) : []).toEqual([]);
  });
});
