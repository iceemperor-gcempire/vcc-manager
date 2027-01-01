/**
 * 미디어 주소의 서명 (#1419) — src/utils/mediaAddress.js
 *
 * 서명 주소는 그 글을 가진 사람이 로그인 없이 파일을 받는 값이다. 여기서 고정하는 것:
 *   1. 서명이 붙는 칸은 미디어 문서(여섯 모델)의 `url` · `thumbnailUrl` 이다
 *   2. 서명이 붙는 때는 응답 본문을 만드는 동안이다 — `signedResponses` 를 건 길의 `res.json` 이 본문을 글로 바꾸는 호출,
 *      그리고 `forResponse` 로 감싼 호출. 그 밖에서 글로 바꾼 문서에는 저장된 경로가 나온다
 *   3. 그 두 칸이 아닌 글은 받은 그대로 나간다 — 메모 같은 글, 다른 문서에 적힌 주소 사본, 저장돼 있던 서명 주소
 *   4. lean 으로 읽은 값 안의 미디어는 경로를 적어 바꾼다 (`signedMediaAt`)
 * 라우트를 지난 응답은 mediaAddressRoutes.test.js(미디어 문서를 싣는 길) · mediaByIdRoutes.test.js(id 로 풀어 싣는 길)가,
 * 소스에 적힌 자리는 mediaAddressGuard.test.js 가 본다.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

const { GENERATED_MEDIA_MODELS, UPLOADED_MEDIA_MODELS } = require('../constants/mediaTypes');
const { BY_NAME } = require('../models/mediaModels');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const {
  ADDRESS_FIELDS, forResponse, signedAddressJSON, signedMediaAt, addressOf, signedResponses,
} = require('../utils/mediaAddress');

const { liveFor } = require('./setup/signedAddress');

const MEDIA_MODELS = [...UPLOADED_MEDIA_MODELS, ...GENERATED_MEDIA_MODELS];
const oid = () => new mongoose.Types.ObjectId();

const STORED = '/uploads/reference/stored-file.png';
const STORED_THUMB = '/uploads/reference/stored-file.thumb.jpg';
// 저장돼 있던 서명 주소 — 기한이 지난 것
const STALE = '/api/files/reference/other-file.png?expires=1700000000&sig=00000000';

/** 미디어 문서 하나 — 주소 칸에 저장 경로를, 다른 글 칸에도 같은 꼴의 글을 넣어 둔다 */
function mediaDoc(modelName, extra = {}) {
  const Model = BY_NAME[modelName];
  const hasThumb = !!Model.schema.path('thumbnailUrl');
  return new Model({
    filename: 'stored-file.png',
    originalName: STORED,              // 주소 칸이 아닌 글 칸에 든 같은 꼴의 글
    mimeType: 'image/png',
    size: 10,
    path: STORED,
    url: STORED,
    ...(hasThumb ? { thumbnailUrl: STORED_THUMB } : {}),
    userId: oid(),
    ...extra,
  });
}

describe('서명이 붙는 칸 — 미디어 문서의 url · thumbnailUrl', () => {
  test('주소 칸은 그 둘이다', () => {
    expect([...ADDRESS_FIELDS]).toEqual(['url', 'thumbnailUrl']);
  });

  test('그 설정을 쓰는 스키마는 미디어 여섯 모델이다 — 모델 파일 전체에서', () => {
    const dir = path.join(__dirname, '..', 'models');
    const withSetting = [];
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.js')).sort()) {
      const loaded = require(path.join(dir, file)); // eslint-disable-line global-require, import/no-dynamic-require
      const setting = loaded && loaded.schema ? loaded.schema.get('toJSON') : null;
      if (setting && setting.transform === signedAddressJSON.transform) withSetting.push(loaded.modelName);
    }
    expect(withSetting.sort()).toEqual([...MEDIA_MODELS].sort());
  });

  test.each(MEDIA_MODELS)('%s — 응답 본문을 만드는 동안 글로 바뀌면 주소 칸만 서명 주소다', (modelName) => {
    const doc = mediaDoc(modelName);
    const outside = doc.toJSON();
    const inside = forResponse(() => doc.toJSON());

    expect(liveFor(inside.url, STORED)).toBe(true);
    if ('thumbnailUrl' in outside) expect(liveFor(inside.thumbnailUrl, STORED_THUMB)).toBe(true);
    // 달라진 칸은 주소 칸뿐이다 — 같은 꼴의 글이 든 다른 칸(path · originalName)은 그대로다
    const changed = Object.keys(outside).filter((key) => JSON.stringify(outside[key]) !== JSON.stringify(inside[key]));
    expect(changed.sort()).toEqual(ADDRESS_FIELDS.filter((name) => name in outside).sort());
    expect(inside.path).toBe(STORED);
    expect(inside.originalName).toBe(STORED);
  });

  test.each(MEDIA_MODELS)('%s — 그 밖에서는 저장된 경로다: toJSON · JSON.stringify · toObject · 문서의 칸', (modelName) => {
    const doc = mediaDoc(modelName);
    expect(doc.toJSON().url).toBe(STORED);
    expect(JSON.stringify(doc)).not.toContain('sig=');
    expect(JSON.stringify({ list: [doc], nested: { doc } })).not.toContain('sig=');
    expect(doc.url).toBe(STORED);
    // toObject() 는 응답 본문을 만드는 동안에도 저장된 경로다 (백업 · 대기열이 읽는 꼴)
    expect(forResponse(() => doc.toObject()).url).toBe(STORED);
    expect(forResponse(() => JSON.stringify(doc.toObject()))).not.toContain('sig=');
  });

  test('미디어 문서 안에 적힌 주소 사본은 그대로다 — 생성물이 적어 둔 입력값', () => {
    const copy = { imageId: String(oid()), image: { _id: String(oid()), url: STORED, thumbnailUrl: STORED_THUMB } };
    const doc = mediaDoc('GeneratedImage', { generationParams: { prompt: STORED, additionalParams: { input_image: [copy], stale: STALE } } });
    const inside = forResponse(() => doc.toJSON());
    expect(liveFor(inside.url, STORED)).toBe(true);
    expect(inside.generationParams.additionalParams.input_image[0].image).toEqual(copy.image);
    expect(inside.generationParams.additionalParams.stale).toBe(STALE);
    expect(inside.generationParams.prompt).toBe(STORED);
  });

  test('다른 문서에 붙어 실리는 미디어 문서도 같은 변환을 지난다 — 작업의 결과물', () => {
    const image = mediaDoc('GeneratedImage');
    const copy = { imageId: String(oid()), image: { url: STORED } };
    const job = new ImageGenerationJob({ userId: oid(), workboardId: oid(), memo: STORED, inputData: { prompt: STORED, additionalParams: { input_image: [copy] } } });
    job.resultImages = [image];
    expect(job.populated('resultImages')).toBeTruthy();

    const inside = forResponse(() => job.toJSON());
    expect(liveFor(inside.resultImages[0].url, STORED)).toBe(true);
    // 작업 자신의 글과 입력에 든 사본은 그대로다
    expect(inside.memo).toBe(STORED);
    expect(inside.inputData.prompt).toBe(STORED);
    expect(inside.inputData.additionalParams.input_image[0].image.url).toBe(STORED);

    expect(job.toJSON().resultImages[0].url).toBe(STORED);
    expect(JSON.stringify(job)).not.toContain('sig=');
  });
});

describe('forResponse — 감싼 호출 동안만', () => {
  const doc = mediaDoc('UploadedImage');

  test('겹쳐 불러도, 안에서 던져도 끝나면 밖이다', () => {
    const nested = forResponse(() => forResponse(() => doc.toJSON()).url + '|' + doc.toJSON().url);
    expect(nested.split('|').every((value) => liveFor(value, STORED))).toBe(true);
    expect(doc.toJSON().url).toBe(STORED);

    expect(() => forResponse(() => { throw new Error('안에서 난 오류'); })).toThrow('안에서 난 오류');
    expect(doc.toJSON().url).toBe(STORED);
  });

  test('기다리는 함수는 받지 않는다 — 던지고, 끝나면 밖이다', async () => {
    let resolveLater;
    const later = new Promise((resolve) => { resolveLater = resolve; });
    expect(() => forResponse(() => later)).toThrow(/기다리는 함수/);
    expect(() => forResponse(async () => doc.toJSON())).toThrow(/기다리는 함수/);
    expect(doc.toJSON().url).toBe(STORED);
    resolveLater();
    await later;
    expect(doc.toJSON().url).toBe(STORED);
  });
});

describe('signedResponses — res.json 이 본문을 글로 바꾸는 호출 동안', () => {
  const doc = mediaDoc('GeneratedVideo');
  const bodyOf = () => ({
    doc,
    list: [doc],
    memo: STORED,                                   // 사용자가 적은 글
    copy: { url: STORED, thumbnailUrl: STORED_THUMB },   // 다른 문서에 적힌 주소 사본 (일반 객체)
    stale: STALE,                                   // 저장돼 있던 서명 주소
    plain: doc.toObject(),                          // 일반 객체로 바꾼 미디어
  });

  let app;
  let seenOutside;
  beforeAll(() => {
    app = express();
    app.use('/api', signedResponses);
    app.get('/api/body', (req, res) => res.json(bodyOf()));
    app.get('/api/created', (req, res) => res.status(201).json({ doc }));
    app.get('/api/send', (req, res) => res.send({ doc }));
    app.get('/api/empty', (req, res) => res.json());
    app.get('/api/null', (req, res) => res.json(null));
    // 응답을 만들기 전 · 뒤에 직접 글로 바꾼 것
    app.get('/api/outside', async (req, res) => {
      const before = JSON.stringify(doc);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const afterWait = doc.toJSON().url;
      res.json({ before, afterWait });
      seenOutside = JSON.stringify(doc);
    });
    // 글로 바꾸다 던지는 본문 — 그 뒤의 응답과 그 밖의 값
    app.get('/api/throws', (req, res) => {
      const loop = {}; loop.self = loop;
      try { res.json(loop); } catch (error) { res.status(500).json({ doc, after: doc.toJSON().url }); }
    });
    app.get('/open/body', (req, res) => res.json(bodyOf()));
  });

  test('미디어 문서의 주소 칸은 서명 주소이고, 그 밖의 글은 받은 그대로다', async () => {
    const res = await request(app).get('/api/body');
    expect(res.status).toBe(200);
    expect(liveFor(res.body.doc.url, STORED)).toBe(true);
    expect(liveFor(res.body.doc.thumbnailUrl, STORED_THUMB)).toBe(true);
    expect(liveFor(res.body.list[0].url, STORED)).toBe(true);
    expect(res.body.memo).toBe(STORED);
    expect(res.body.copy).toEqual({ url: STORED, thumbnailUrl: STORED_THUMB });
    expect(res.body.stale).toBe(STALE);
    expect(res.body.plain.url).toBe(STORED);
    expect(res.body.plain.thumbnailUrl).toBe(STORED_THUMB);
    // 서명은 주소 칸에만 있다 — 문서 하나와 목록의 그 문서, 칸 둘씩
    expect(res.text.split('sig=').length - 1).toBe(4 + 1); // 넷 + 저장돼 있던 서명 주소 하나
  });

  test('상태 코드 · res.send · 빈 본문', async () => {
    const created = await request(app).get('/api/created');
    expect(created.status).toBe(201);
    expect(liveFor(created.body.doc.url, STORED)).toBe(true);
    const viaSend = await request(app).get('/api/send');
    expect(liveFor(viaSend.body.doc.url, STORED)).toBe(true);
    expect((await request(app).get('/api/empty')).status).toBe(200);
    expect((await request(app).get('/api/null')).body).toBeNull();
  });

  test('응답을 만드는 호출 밖에서 글로 바꾼 것은 저장된 경로다 — 그 요청 안에서도, 다른 요청이 응답하는 사이에도', async () => {
    const [slow, fast] = await Promise.all([request(app).get('/api/outside'), request(app).get('/api/body')]);
    expect(liveFor(fast.body.doc.url, STORED)).toBe(true);
    expect(slow.body.before).not.toContain('sig=');
    expect(slow.body.afterWait).toBe(STORED);
    expect(seenOutside).not.toContain('sig=');
  });

  test('본문을 글로 바꾸다 던져도 그 뒤는 밖이다', async () => {
    const res = await request(app).get('/api/throws');
    expect(res.status).toBe(500);
    expect(liveFor(res.body.doc.url, STORED)).toBe(true);
    expect(res.body.after).toBe(STORED);
    expect(doc.toJSON().url).toBe(STORED);
  });

  test('그 미들웨어를 걸지 않은 길의 응답에는 저장된 경로가 나온다', async () => {
    const res = await request(app).get('/open/body');
    expect(res.body.doc.url).toBe(STORED);
    expect(res.text.split('sig=').length - 1).toBe(1); // 저장돼 있던 서명 주소 하나
  });
});

describe('signedMediaAt — lean 으로 읽은 값 안의 미디어', () => {
  const media = (name) => ({ _id: oid(), url: `/uploads/generated/${name}.png`, thumbnailUrl: `/uploads/generated/${name}.jpg`, originalName: STORED });
  const run = () => ({
    _id: oid(),
    note: STORED,
    steps: [
      { status: 'completed', imageGenerationJobId: { _id: oid(), status: 'completed', inputData: { copy: { url: STORED } }, resultImages: [media('a'), media('b')], resultVideos: [media('v')] } },
      { status: 'failed', imageGenerationJobId: oid() },           // 붙여 읽지 않은 식별자
      { status: 'pending', imageGenerationJobId: null },
      { status: 'skipped' },                                       // 그 칸이 없다
    ],
  });

  test('적은 경로의 미디어만 주소 칸이 서명 주소인 사본이 된다', () => {
    const read = run();
    const shown = signedMediaAt(read, ['steps.imageGenerationJobId.resultImages']);
    const [first, second] = shown.steps[0].imageGenerationJobId.resultImages;
    expect(liveFor(first.url, '/uploads/generated/a.png')).toBe(true);
    expect(liveFor(first.thumbnailUrl, '/uploads/generated/a.jpg')).toBe(true);
    expect(liveFor(second.url, '/uploads/generated/b.png')).toBe(true);
    expect(first.originalName).toBe(STORED);
    // 적지 않은 경로 · 다른 글은 그대로다
    expect(shown.steps[0].imageGenerationJobId.resultVideos[0].url).toBe('/uploads/generated/v.png');
    expect(shown.steps[0].imageGenerationJobId.inputData.copy.url).toBe(STORED);
    expect(shown.note).toBe(STORED);
  });

  test('받은 값은 고치지 않는다', () => {
    const read = run();
    const before = JSON.stringify(read);
    signedMediaAt(read, ['steps.imageGenerationJobId.resultImages', 'steps.imageGenerationJobId.resultVideos']);
    expect(JSON.stringify(read)).toBe(before);
  });

  test('경로가 닿지 않는 자리는 받은 값 그대로다 — 식별자 · null · 없는 칸 · 없는 목록', () => {
    const read = run();
    const shown = signedMediaAt(read, ['steps.imageGenerationJobId.resultAudios', 'steps.imageGenerationJobId.resultImages']);
    expect(shown.steps[1].imageGenerationJobId).toBe(read.steps[1].imageGenerationJobId);
    expect(shown.steps[2].imageGenerationJobId).toBeNull();
    expect(shown.steps[3]).toEqual({ status: 'skipped' });
    expect('resultAudios' in shown.steps[0].imageGenerationJobId).toBe(false);
    expect(signedMediaAt(null, ['steps.x'])).toBeNull();
    expect(signedMediaAt([read], ['steps.imageGenerationJobId.resultImages'])[0].steps[0].imageGenerationJobId.resultImages).toHaveLength(2);
  });

  test('일반 객체가 아닌 값은 바꾸지 않는다 — 문서 · 식별자', () => {
    const id = oid();
    const doc = mediaDoc('UploadedImage');
    const shown = signedMediaAt({ items: [id, doc, null, 'text'] }, ['items']);
    expect(shown.items[0]).toBe(id);
    expect(shown.items[1]).toBe(doc);
    expect(shown.items[2]).toBeNull();
    expect(shown.items[3]).toBe('text');
  });
});

describe('addressOf — 찾은 미디어 한 건의 서명 주소', () => {
  test('문서 · lean 객체의 저장 경로에 서명한다', () => {
    expect(liveFor(addressOf(mediaDoc('UploadedImage')), STORED)).toBe(true);
    expect(liveFor(addressOf({ url: STORED }), STORED)).toBe(true);
  });

  test('저장 경로가 아닌 값에는 null 이다 — 없는 미디어 · 저장돼 있던 서명 주소 · 밖의 주소 · 글이 아닌 값', () => {
    for (const media of [null, undefined, {}, { url: STALE }, { url: 'https://example.com/a.png' }, { url: 7 }, { url: '' }]) {
      expect(addressOf(media)).toBeNull();
    }
  });
});
