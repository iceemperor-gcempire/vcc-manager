/**
 * 쓰이고 있는 것은 지우지 않는다 (#1316).
 *
 * 휴지통이 없다. 다른 것이 가리키고 있는 것을 지우면 그쪽이 조용히 망가진다.
 * 여기서는 (1) 누가 쓰는지 찾는 조건, (2) 막아야 할 때 아무것도 지우지 않는지,
 * (3) 막지 않아야 할 때는 지우는지, (4) 태그를 지울 때 모든 종류에서 떼는지를 고정한다.
 */
const express = require('express');
const request = require('supertest');

let mockUser;
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => { req.user = mockUser; next(); },
  requireAdmin: (req, res, next) => { req.user = mockUser; next(); },
  requireNonApiKeyAuth: (req, res, next) => next(),
  userHasWorkboardAccess: jest.fn().mockResolvedValue(true),
}));

/** find().select().sort().limit().lean() 과 countDocuments 를 가진 가짜 모델 */
const mockListModel = () => {
  const m = { rows: [], filters: [] };
  m.countDocuments = jest.fn(async (filter) => { m.filters.push(filter); return m.rows.length; });
  m.find = jest.fn((filter) => {
    m.filters.push(filter);
    const chain = { select: () => chain, sort: () => chain, limit: (n) => { chain.n = n; return chain; }, lean: async () => m.rows.slice(0, chain.n ?? m.rows.length) };
    return chain;
  });
  return m;
};
jest.mock('../models/Pipeline', () => mockListModel());
jest.mock('../models/Project', () => {
  const m = { alive: null };   // null 이면 물어본 프로젝트가 전부 살아 있다
  m.find = jest.fn((filter) => ({ select: () => ({ lean: async () => filter._id.$in.filter((id) => !m.alive || m.alive.includes(id)).map((_id) => ({ _id })) }) }));
  return m;
});
jest.mock('../models/Workboard', () => ({ updateMany: jest.fn(async () => ({ modifiedCount: 0 })) }));
jest.mock('../models/Sequence', () => mockListModel());

const mockTagged = () => ({ updateMany: jest.fn(async () => ({ modifiedCount: 1 })), find: jest.fn(), countDocuments: jest.fn() });
jest.mock('../models/GeneratedImage', () => mockTagged());
jest.mock('../models/GeneratedVideo', () => mockTagged());
jest.mock('../models/GeneratedAudio', () => mockTagged());
jest.mock('../models/UploadedImage', () => mockTagged());
jest.mock('../models/UploadedVideo', () => mockTagged());
jest.mock('../models/UploadedAudio', () => mockTagged());
jest.mock('../models/GeneratedText', () => mockTagged());
jest.mock('../models/PromptData', () => mockTagged());
jest.mock('../models/ConversationJob', () => mockTagged());
jest.mock('../models/ImageGenerationJob', () => mockTagged());
jest.mock('../models/UploadedText', () => ({ ...mockTagged(), findById: jest.fn() }));
jest.mock('../models/Tag', () => ({ findOne: jest.fn(), findByIdAndDelete: jest.fn(async () => ({})), find: jest.fn(), create: jest.fn() }));

const Pipeline = require('../models/Pipeline');
const Sequence = require('../models/Sequence');
const Project = require('../models/Project');
const Workboard = require('../models/Workboard');
const Tag = require('../models/Tag');
const UploadedText = require('../models/UploadedText');
const { isBuiltinTagName, findWorkboardUsers, findUploadedTextUsers, describeUsers, NAME_LIMIT } = require('../services/deletionGuards');
const { removeTagFromOwnedItems, removeTagFromAllItems, TAGGED_MODELS, UNOWNED_TAGGED_MODELS } = require('../services/tagCleanup');

const TAGGED = ['GeneratedImage', 'GeneratedVideo', 'GeneratedAudio', 'UploadedImage', 'UploadedVideo', 'UploadedAudio', 'GeneratedText', 'UploadedText', 'PromptData', 'ConversationJob', 'ImageGenerationJob'];
const model = (name) => require(`../models/${name}`);

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { _id: 'user-1', isAdmin: false };
  Pipeline.rows = []; Pipeline.filters = [];
  Sequence.rows = []; Sequence.filters = [];
  Project.alive = null;
  Workboard.updateMany.mockResolvedValue({ modifiedCount: 0 });
  for (const name of TAGGED) model(name).updateMany.mockImplementation(async () => ({ modifiedCount: 1 }));
});

/** 파이프라인 한 줄 — 프로젝트와 만든 사람을 가진다 */
const pl = (name, over = {}) => ({ name, projectId: 'proj-1', userId: 'user-1', ...over });

describe('isBuiltinTagName', () => {
  test.each(['세계관', '시스템 프롬프트', ' 세계관 ', '시스템 프롬프트 '])('%p 는 기본 태그다', (name) => {
    expect(isBuiltinTagName(name)).toBe(true);
  });
  test.each(['세계', '세계관2', '프롬프트', '', '  ', undefined, null, 0, {}, ['세계관']])('%p 는 기본 태그가 아니다', (name) => {
    expect(isBuiltinTagName(name)).toBe(false);
  });
});

describe('findWorkboardUsers — 이 작업판을 단계로 쓰는 곳', () => {
  test('파이프라인은 단계의 작업판과, 켜져 있는 "AI 프롬프트로 늘려 쓰기"의 텍스트 판을 본다', async () => {
    await findWorkboardUsers('wb-1');
    expect(Pipeline.filters).toEqual([{ $or: [
      { 'steps.workboardId': 'wb-1' },
      { steps: { $elemMatch: { 'promptEnhance.enabled': true, 'promptEnhance.workboardId': 'wb-1' } } },
    ] }]);
  });

  test('꺼 둔 늘려 쓰기 설정에 남은 id 는 조건에 걸리지 않는다 (같은 단계에서 켜져 있어야 한다)', async () => {
    await findWorkboardUsers('wb-1');
    const enhance = Pipeline.filters[0].$or[1];
    expect(enhance.steps.$elemMatch['promptEnhance.enabled']).toBe(true);
    expect(JSON.stringify(Pipeline.filters[0])).not.toContain('"steps.promptEnhance.workboardId"');
  });

  test('작업 절차는 단계의 작업판을 본다', async () => {
    await findWorkboardUsers('wb-1');
    for (const filter of Sequence.filters) expect(filter).toEqual({ 'steps.workboardId': 'wb-1' });
    expect(Sequence.filters.length).toBeGreaterThan(0);
  });

  test('아무도 안 쓰면 inUse: false', async () => {
    expect(await findWorkboardUsers('wb-1')).toEqual({ inUse: false, pipelines: { count: 0, names: [] }, sequences: { count: 0, names: [] } });
  });

  test.each([
    ['파이프라인만', [pl('P1')], []],
    ['작업 절차만', [], [{ name: 'S1' }]],
    ['둘 다', [pl('P1')], [{ name: 'S1' }, { name: 'S2' }]],
  ])('%s 쓰면 inUse: true', async (_n, pipelines, sequences) => {
    Pipeline.rows = pipelines; Sequence.rows = sequences;
    const r = await findWorkboardUsers('wb-1');
    expect(r.inUse).toBe(true);
    expect(r.pipelines.count).toBe(pipelines.length);
    expect(r.sequences.names).toEqual(sequences.map((s) => s.name));
  });

  test('이름은 정해진 개수까지만 싣고 개수는 전체를 센다', async () => {
    Pipeline.rows = Array.from({ length: NAME_LIMIT + 4 }, (_, i) => pl(`P${i}`));
    const r = await findWorkboardUsers('wb-1');
    expect(r.pipelines.count).toBe(NAME_LIMIT + 4);
    expect(r.pipelines.names).toHaveLength(NAME_LIMIT);
  });

  test('프로젝트가 지워진 파이프라인은 쓰는 것으로 치지 않는다 — 실행될 길이 없는 것이 삭제를 영영 막지 않게', async () => {
    Pipeline.rows = [pl('고아', { projectId: 'gone' }), pl('살아 있음', { projectId: 'proj-1' })];
    Project.alive = ['proj-1'];
    const r = await findWorkboardUsers('wb-1');
    expect(r.pipelines).toEqual({ count: 1, names: ['살아 있음'] });
  });

  test('남은 것이 전부 고아면 지울 수 있다', async () => {
    Pipeline.rows = [pl('고아1', { projectId: 'gone-1' }), pl('고아2', { projectId: 'gone-2' })];
    Project.alive = [];
    expect((await findWorkboardUsers('wb-1')).inUse).toBe(false);
  });

  test('프로젝트 id 가 없는 파이프라인도 고아로 본다', async () => {
    Pipeline.rows = [pl('이상한 것', { projectId: undefined })];
    expect((await findWorkboardUsers('wb-1')).inUse).toBe(false);
  });

  test('찾다가 실패하면 던진다 — "안 쓴다"고 답하지 않는다', async () => {
    Pipeline.find.mockImplementationOnce(() => { throw new Error('db down'); });
    await expect(findWorkboardUsers('wb-1')).rejects.toThrow('db down');
  });

  test('프로젝트가 살아 있는지 확인하다 실패해도 던진다', async () => {
    Pipeline.rows = [pl('P')];
    Project.find.mockImplementationOnce(() => { throw new Error('db down'); });
    await expect(findWorkboardUsers('wb-1')).rejects.toThrow('db down');
  });
});

describe('findUploadedTextUsers — 이 문서를 단계에 붙인 파이프라인', () => {
  test('배경 문서와 작업 지침 문서 두 곳을 본다', async () => {
    await findUploadedTextUsers('doc-1');
    for (const filter of Pipeline.filters) {
      expect(filter).toEqual({ $or: [{ 'steps.contextDocIds': 'doc-1' }, { 'steps.systemPromptDocId': 'doc-1' }] });
    }
  });
  test('이름은 보는 사람이 만든 파이프라인의 것만 싣는다 — 남의 비공개 프로젝트 이름을 알려 주지 않는다', async () => {
    Pipeline.rows = [pl('내 것'), pl('남의 것', { userId: 'user-2' })];
    const r = await findUploadedTextUsers('doc-1', { viewerId: 'user-1' });
    expect(r.pipelines).toEqual({ count: 2, names: ['내 것'] });
    expect(r.inUse).toBe(true);
  });

  test('전부 남의 것이면 개수만 알린다', async () => {
    Pipeline.rows = [pl('남의 것', { userId: 'user-2' })];
    const r = await findUploadedTextUsers('doc-1', { viewerId: 'user-1' });
    expect(r.pipelines).toEqual({ count: 1, names: [] });
    expect(describeUsers('파이프라인', r.pipelines)).toBe('파이프라인 1개');
  });

  test('작업 절차는 보지 않는다 — 자기 문서를 따로 가진다', async () => {
    await findUploadedTextUsers('doc-1');
    expect(Sequence.find).not.toHaveBeenCalled();
    expect(Sequence.countDocuments).not.toHaveBeenCalled();
  });
});

describe('describeUsers', () => {
  test('없으면 빈 문자열', () => expect(describeUsers('파이프라인', { count: 0, names: [] })).toBe(''));
  test('개수와 이름', () => expect(describeUsers('파이프라인', { count: 2, names: ['A', 'B'] })).toBe('파이프라인 2개 ("A", "B")'));
  test('이름보다 많으면 나머지를 개수로', () => expect(describeUsers('작업 절차', { count: 7, names: ['A', 'B'] })).toBe('작업 절차 7개 ("A", "B" 외 5개)'));
  test('이름을 못 구했어도 개수는 알린다', () => expect(describeUsers('파이프라인', { count: 3, names: [] })).toBe('파이프라인 3개'));
});

describe('removeTagFromOwnedItems — 태그를 달 수 있는 모든 종류에서 뗀다', () => {
  test('열한 종류 모두에서, 그 사용자의 것에서만 뗀다', async () => {
    await removeTagFromOwnedItems('user-1', 'tag-1');
    for (const name of TAGGED) {
      const calls = model(name).updateMany.mock.calls;
      expect(calls).toHaveLength(1);
      const [filter, update] = calls[0];
      const owner = name === 'PromptData' ? 'createdBy' : 'userId';
      const field = name === 'ImageGenerationJob' ? 'inputData.tags' : 'tags';
      expect(filter).toEqual({ [owner]: 'user-1', [field]: 'tag-1' });
      expect(update).toEqual({ $pull: { [field]: 'tag-1' } });
    }
    expect(TAGGED_MODELS.map((m) => m.model).sort()).toEqual([...TAGGED].sort());
  });

  test('뗀 문서 수를 합쳐 돌려준다', async () => {
    Workboard.updateMany.mockResolvedValue({ modifiedCount: 2 });
    expect(await removeTagFromOwnedItems('user-1', 'tag-1')).toBe(TAGGED.length + 2);
  });

  test.each([[undefined, 'tag-1'], [null, 'tag-1'], ['user-1', undefined], ['user-1', null], ['', 'tag-1'], ['user-1', '']])(
    '주인(%p)이나 태그(%p)가 없으면 아무것도 건드리지 않는다 — 조건이 비어 전부가 대상이 되지 않게',
    async (userId, tagId) => {
      expect(await removeTagFromOwnedItems(userId, tagId)).toBe(0);
      for (const name of TAGGED) expect(model(name).updateMany).not.toHaveBeenCalled();
    }
  );

  test('작업판(주인 없는 공유 자산)에서는 태그 id 로 뗀다', async () => {
    await removeTagFromOwnedItems('user-1', 'tag-1');
    expect(Workboard.updateMany.mock.calls).toEqual([[{ tags: 'tag-1' }, { $pull: { tags: 'tag-1' } }]]);
    expect(UNOWNED_TAGGED_MODELS).toEqual(['Workboard']);
  });

  test('태그를 가진 모델은 전부 정리 목록에 있다 — 새 모델에 tags 를 달면 여기서 걸린다', () => {
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, '..', 'models');
    const withTagRef = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.js'))
      .filter((f) => /ref:\s*'Tag'/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
      .map((f) => f.replace(/\.js$/, ''))
      // Project 는 태그 목록이 아니라 자기 전용 태그 하나(tagId)를 가리킨다 — 프로젝트를 지울 때 그 태그와 함께 사라진다
      .filter((name) => name !== 'Project')
      .sort();
    const listed = [...TAGGED_MODELS.map((m) => m.model), ...UNOWNED_TAGGED_MODELS].sort();
    expect(listed).toEqual(withTagRef);
  });

  test('조건에는 언제나 주인과 태그가 둘 다 들어 있다', async () => {
    await removeTagFromOwnedItems('user-1', 'tag-1');
    for (const name of TAGGED) {
      const [filter] = model(name).updateMany.mock.calls[0];
      expect(Object.keys(filter)).toHaveLength(2);
      expect(Object.values(filter)).toEqual(['user-1', 'tag-1']);
    }
  });
});

describe('DELETE /api/tags/:id', () => {
  let app;
  beforeAll(() => { app = express(); app.use(express.json()); app.use('/api/tags', require('../routes/tags')); });
  const tag = (over = {}) => ({ _id: 'tag-1', userId: 'user-1', name: '풍경', isProjectTag: false, ...over });
  const noWrites = () => { for (const name of TAGGED) expect(model(name).updateMany).not.toHaveBeenCalled(); expect(Tag.findByIdAndDelete).not.toHaveBeenCalled(); };

  test.each(['세계관', '시스템 프롬프트'])('기본 태그 "%s" 는 지우지 않는다 — 태그도, 붙어 있던 것도 그대로', async (name) => {
    Tag.findOne.mockResolvedValue(tag({ name }));
    const res = await request(app).delete('/api/tags/tag-1');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/기본 태그/);
    noWrites();
  });

  test('프로젝트 태그는 지우지 않는다 (기존 동작)', async () => {
    Tag.findOne.mockResolvedValue(tag({ isProjectTag: true }));
    expect((await request(app).delete('/api/tags/tag-1')).status).toBe(400);
    noWrites();
  });

  test('남의 태그 · 없는 태그는 404 이고 아무것도 건드리지 않는다', async () => {
    Tag.findOne.mockResolvedValue(null);
    expect((await request(app).delete('/api/tags/tag-1')).status).toBe(404);
    expect(Tag.findOne).toHaveBeenCalledWith({ _id: 'tag-1', userId: 'user-1' });
    noWrites();
  });

  test('일반 태그는 모든 종류에서 뗀 뒤에 지운다', async () => {
    const order = [];
    Tag.findOne.mockResolvedValue(tag());
    for (const name of TAGGED) model(name).updateMany.mockImplementation(async () => { order.push('pull'); return { modifiedCount: 0 }; });
    Tag.findByIdAndDelete.mockImplementation(async () => { order.push('delete'); });
    const res = await request(app).delete('/api/tags/tag-1');
    expect(res.status).toBe(200);
    expect(order.filter((x) => x === 'pull')).toHaveLength(TAGGED.length);
    expect(order.at(-1)).toBe('delete');
    expect(Tag.findByIdAndDelete).toHaveBeenCalledWith('tag-1');
  });

  test('떼다가 실패하면 태그를 지우지 않는다', async () => {
    Tag.findOne.mockResolvedValue(tag());
    model('GeneratedVideo').updateMany.mockRejectedValueOnce(new Error('db down'));
    expect((await request(app).delete('/api/tags/tag-1')).status).toBe(500);
    expect(Tag.findByIdAndDelete).not.toHaveBeenCalled();
  });
});

describe('PUT /api/tags/:id — 기본 태그의 이름', () => {
  let app;
  beforeAll(() => { app = express(); app.use(express.json()); app.use('/api/tags', require('../routes/tags')); });
  const builtin = () => ({ _id: 'tag-1', userId: 'user-1', name: '세계관', color: '#111111', isProjectTag: false, save: jest.fn(async function save() { return this; }) });

  test('이름은 바꿀 수 없다', async () => {
    const t = builtin(); Tag.findOne.mockResolvedValue(t);
    const res = await request(app).put('/api/tags/tag-1').send({ name: '설정' });
    expect(res.status).toBe(400);
    expect(t.save).not.toHaveBeenCalled();
    expect(t.name).toBe('세계관');
  });

  test('색은 바꿀 수 있다', async () => {
    const t = builtin(); Tag.findOne.mockResolvedValue(t);
    const res = await request(app).put('/api/tags/tag-1').send({ color: '#abcdef' });
    expect(res.status).toBe(200);
    expect(t.color).toBe('#abcdef');
    expect(t.name).toBe('세계관');
  });

  test('같은 이름을 다시 보내는 것은 바꾸는 것이 아니다', async () => {
    const t = builtin(); Tag.findOne.mockResolvedValue(t);
    expect((await request(app).put('/api/tags/tag-1').send({ name: '세계관', color: '#abcdef' })).status).toBe(200);
  });
});

describe('DELETE /api/texts/uploaded/:id — 단계에 붙은 문서', () => {
  let app;
  beforeAll(() => { app = express(); app.use(express.json()); app.use('/api/texts', require('../routes/texts')); });
  const doc = (over = {}) => ({ _id: 'doc-1', userId: 'user-1', deleteOne: jest.fn(async () => {}), ...over });

  test('파이프라인 단계에 붙어 있으면 지우지 않고 어디서 쓰는지 알린다', async () => {
    const d = doc(); UploadedText.findById.mockResolvedValue(d);
    Pipeline.rows = [pl('소설 쓰기')];
    const res = await request(app).delete('/api/texts/uploaded/doc-1');
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/소설 쓰기/);
    expect(res.body.inUse.pipelines.count).toBe(1);
    expect(d.deleteOne).not.toHaveBeenCalled();
  });

  test('관리자가 지워도 쓰이는 문서는 지우지 않는다', async () => {
    mockUser = { _id: 'admin', isAdmin: true };
    const d = doc(); UploadedText.findById.mockResolvedValue(d);
    Pipeline.rows = [pl('P')];
    expect((await request(app).delete('/api/texts/uploaded/doc-1')).status).toBe(409);
    expect(d.deleteOne).not.toHaveBeenCalled();
  });

  test('아무도 안 쓰면 지운다', async () => {
    const d = doc(); UploadedText.findById.mockResolvedValue(d);
    expect((await request(app).delete('/api/texts/uploaded/doc-1')).status).toBe(200);
    expect(d.deleteOne).toHaveBeenCalledTimes(1);
  });

  test('남의 문서는 쓰는 곳을 찾기도 전에 403 이다', async () => {
    const d = doc({ userId: 'user-2' }); UploadedText.findById.mockResolvedValue(d);
    expect((await request(app).delete('/api/texts/uploaded/doc-1')).status).toBe(403);
    expect(Pipeline.find).not.toHaveBeenCalled();
    expect(d.deleteOne).not.toHaveBeenCalled();
  });

  test('쓰는 곳을 찾다가 실패하면 지우지 않는다', async () => {
    const d = doc(); UploadedText.findById.mockResolvedValue(d);
    Pipeline.find.mockImplementationOnce(() => { throw new Error('db down'); });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await request(app).delete('/api/texts/uploaded/doc-1')).status).toBe(500);
    console.error.mockRestore();
    expect(d.deleteOne).not.toHaveBeenCalled();
  });
});

describe('removeTagFromAllItems — 프로젝트 태그가 통째로 없어질 때', () => {
  test('누구 것이든 그 태그를 뗀다 — 조건은 태그 id 하나다', async () => {
    await removeTagFromAllItems('tag-1');
    for (const name of TAGGED) {
      const field = name === 'ImageGenerationJob' ? 'inputData.tags' : 'tags';
      expect(model(name).updateMany.mock.calls).toEqual([[{ [field]: 'tag-1' }, { $pull: { [field]: 'tag-1' } }]]);
    }
    expect(Workboard.updateMany.mock.calls).toEqual([[{ tags: 'tag-1' }, { $pull: { tags: 'tag-1' } }]]);
  });

  test.each([undefined, null, '', 0])('태그 id 가 %p 면 아무것도 건드리지 않는다 — 조건이 비어 전부가 대상이 되지 않게', async (tagId) => {
    expect(await removeTagFromAllItems(tagId)).toBe(0);
    for (const name of TAGGED) expect(model(name).updateMany).not.toHaveBeenCalled();
    expect(Workboard.updateMany).not.toHaveBeenCalled();
  });

  test('떼는 것은 그 태그뿐이다 — 다른 태그 · 다른 필드를 바꾸지 않는다', async () => {
    await removeTagFromAllItems('tag-1');
    for (const name of TAGGED) {
      const [, update] = model(name).updateMany.mock.calls[0];
      expect(Object.keys(update)).toEqual(['$pull']);
      expect(Object.values(update.$pull)).toEqual(['tag-1']);
    }
  });
});

describe('기본 태그 이름 — 한글 정규화', () => {
  test('풀어 쓴 한글(NFD)로 와도 기본 태그로 본다', () => {
    expect(isBuiltinTagName('세계관'.normalize('NFD'))).toBe(true);
    expect('세계관'.normalize('NFD')).not.toBe('세계관');
  });
});
