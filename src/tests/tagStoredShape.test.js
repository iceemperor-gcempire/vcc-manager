/**
 * 태그 칸에 저장될 수 있는 원소 (#1428) — 실제 스키마로 본다.
 *
 * 푸는 곳(services/tagAccess)은 요청 값만이 아니라 **문서에 저장돼 있던 목록**도 읽는다. 재시도 · 계속하기는 저장된 작업의 태그를
 * 그대로 다시 보내고, 태그 고치기는 지금 달린 태그와 견주고, 삭제는 달려 있던 태그의 횟수를 내린다. 저장될 수 있는 값이
 * 그 자리에서 거절되면 그 문서는 다시 쓸 수도 고칠 수도 없게 된다.
 *
 *   1. 스키마를 지나 저장될 수 있는 원소는 식별자(ObjectId)와 빈 값(null)뿐이다 — 꼴마다 표로 고정한다
 *   2. 그렇게 저장된 목록은 푸는 곳과 횟수를 내리는 곳이 전부 읽는다
 *
 * Mongoose 를 올려 저장되는 꼴이 달라지면 1 의 표가 깨진다. 태그 칸이 새로 생기면 칸 목록이 깨진다 — 그 칸에 값을 넣는 자리가
 * 푸는 곳을 지나는지 보고(requestIdsGuard.test.js 의 "태그 칸 이름이 나오는 자리"), 목록에 한 줄 더한다.
 *
 * 보는 범위: 표는 **문서를 만들 때** 스키마가 원소를 어떻게 바꾸는지다 (`doc.set` → 검증 → 저장 직렬화). 조건 갱신(`$set`)이 값을 바꾸는
 * 길, 스키마를 지나지 않는 쓰기(백업 복원이 새 문서를 넣을 때)는 여기서 보지 않는다 — 조건 갱신으로 쓰는 자리(기동 때 도는 이관)는
 * 알파의 실제 DB 에서 저장된 원소의 종류를 본다. 칸 목록은 **스키마가 태그를 가리킨다고 적어 둔 칸**이다: 하위 스키마 · 하위 문서 목록 ·
 * discriminator 까지 내려가고, 무엇을 가리키는지 스키마만으로 알 수 없는 칸(함수로 준 ref · refPath)은 따로 적는다.
 * 꼴을 정하지 않은 칸(Mixed) 안에 든 값은 찾지 못한다.
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Tag = require('../models/Tag');
const { resolveTagChange, usableTagIdsForUserId } = require('../services/tagAccess');
const { applyTagCountChange, decrementTagCounts } = require('../utils/tagUsage');

const MODELS_DIR = path.join(__dirname, '..', 'models');
const hex = (pair) => pair.repeat(12);
const isId = (value) => value instanceof mongoose.Types.ObjectId;

// 한 모델에서 태그를 가리키는 칸을 찾는다 (`모델.칸`) — 목록 칸 · 값 하나짜리 칸 · 무엇을 가리키는지 스키마만으로 알 수 없는 칸으로 나눈다
function collectTagRefs(Model, found) {
  const walk = (schema, modelName, prefix) => {
    schema.eachPath((slot, type) => {
      const at = `${modelName}.${prefix}${slot}`;
      const element = type.caster || type.$embeddedSchemaType;
      const refOf = (schemaType) => schemaType?.options?.ref;
      const unknown = (schemaType) => typeof refOf(schemaType) === 'function' || Boolean(schemaType?.options?.refPath);
      if (type.schema) walk(type.schema, modelName, `${prefix}${slot}.`);   // 하위 문서 · 하위 문서 목록
      if (unknown(type) || unknown(element)) found.unknown.push(at);
      else if (type.instance === 'Array' && refOf(element) === 'Tag') found.lists.push(at);
      else if (refOf(type) === 'Tag') found.singles.push(at);
    });
  };
  walk(Model.schema, Model.modelName, '');
  for (const Sub of Object.values(Model.discriminators || {})) walk(Sub.schema, Sub.modelName, '');
  return found;
}
// 모델 파일을 전부 읽어 찾는다
function tagRefs() {
  const found = { lists: [], singles: [], unknown: [] };
  let models = 0;
  for (const file of fs.readdirSync(MODELS_DIR).filter((name) => name.endsWith('.js')).sort()) {
    const Model = require(path.join(MODELS_DIR, file));
    if (!Model?.schema) continue;   // 모델이 아닌 파일 (공용 스키마 조각 · 모델 표)
    models += 1;
    collectTagRefs(Model, found);
  }
  return { ...found, models };
}
// 파일을 읽을 때 한 번 찾는다 — 모델이 이때 등록되므로 아래 테스트는 어느 것 하나만 골라 돌려도 된다
const REFS = tagRefs();

const SLOTS = [
  'ConversationJob.tags',
  'GeneratedAudio.tags',
  'GeneratedImage.tags',
  'GeneratedText.tags',
  'GeneratedVideo.tags',
  'ImageGenerationJob.inputData.tags',
  'PromptData.tags',
  'UploadedAudio.tags',
  'UploadedImage.tags',
  'UploadedText.tags',
  'UploadedVideo.tags',
  'Workboard.tags',
];

/**
 * 원소 하나를 목록에 넣어 스키마에 통과시킨다.
 * @returns {'거절' | Array} 받지 않으면 '거절', 받으면 **저장 직렬화(BSON)를 지난** 목록
 */
function storedAs(slot, element) {
  const [modelName, ...rest] = slot.split('.');
  const field = rest.join('.');
  const doc = new (mongoose.model(modelName))({});
  doc.set(field, [element]);
  const invalid = doc.validateSync([field]);
  if (Object.keys(invalid?.errors || {}).some((key) => key === field || key.startsWith(`${field}.`))) return '거절';
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize({ list: [...doc.get(field)] })).list;
}

beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterAll(() => jest.restoreAllMocks());

test('태그를 가리키는 목록 칸은 열둘이다', () => {
  expect(REFS.models).toBeGreaterThan(20);
  expect(REFS.lists).toEqual(SLOTS);
});

test('값 하나로 태그를 가리키는 칸은 프로젝트의 태그 칸뿐이다', () => {
  expect(REFS.singles).toEqual(['Project.tagId']);
});

test('무엇을 가리키는지 스키마만으로 알 수 없는 칸은 하나다 — 태그를 가리키지 않는다', () => {
  // 프롬프트 데이터의 대표 이미지 — 가리키는 모델을 옆 칸(imageType)이 정한다
  expect(REFS.unknown).toEqual(['PromptData.representativeImage.imageId']);
  const kinds = mongoose.model('PromptData').schema.path('representativeImage.imageType').enumValues;
  expect(kinds.length).toBeGreaterThan(0);
  expect(kinds).not.toContain('Tag');
});

test('칸을 찾는 방법이 하위 스키마 · 값 하나짜리 칸 · 알 수 없는 칸을 실제로 가른다', () => {
  const { Schema } = mongoose;
  const id = Schema.Types.ObjectId;
  const Probe = mongoose.model('TagRefProbe', new Schema({
    plain: [{ type: id, ref: 'Tag' }],
    one: { type: id, ref: 'Tag' },
    other: [{ type: id, ref: 'User' }],
    nested: { deep: { list: [{ type: id, ref: 'Tag' }] } },
    sub: new Schema({ list: [{ type: id, ref: 'Tag' }], one: { type: id, ref: 'Tag' } }),
    rows: [new Schema({ list: [{ type: id, ref: 'Tag' }] })],
    byFunction: [{ type: id, ref: () => 'Tag' }],
    byPath: { type: id, refPath: 'kind' },
    kind: String,
  }));
  expect(collectTagRefs(Probe, { lists: [], singles: [], unknown: [] })).toEqual({
    lists: ['TagRefProbe.plain', 'TagRefProbe.nested.deep.list', 'TagRefProbe.sub.list', 'TagRefProbe.rows.list'],
    singles: ['TagRefProbe.one', 'TagRefProbe.sub.one'],
    unknown: ['TagRefProbe.byFunction', 'TagRefProbe.byPath'],
  });
  mongoose.deleteModel('TagRefProbe');
});

describe.each(SLOTS)('%s 에 저장될 수 있는 원소', (slot) => {
  test.each([
    ['ObjectId', new mongoose.Types.ObjectId(hex('0a')), hex('0a')],
    ['24글자 16진 글', hex('0b'), hex('0b')],
    ['대문자 16진 글', hex('0C'), hex('0c')],
    ['태그 문서 { _id, name }', { _id: hex('0d'), name: 'x', color: '#000' }, hex('0d')],
    ['원소가 하나인 목록', [hex('0e')], hex('0e')],
  ])('%s → 식별자(ObjectId)로 저장된다', (name, element, id) => {
    const stored = storedAs(slot, element);
    expect(stored).toHaveLength(1);
    expect(isId(stored[0])).toBe(true);
    expect(String(stored[0])).toBe(id);
  });

  test.each([['null', null], ['undefined', undefined]])('%s → 빈 값(null)으로 저장된다', (name, element) => {
    expect(storedAs(slot, element)).toEqual([null]);
  });

  test.each([
    ['빈 글', ''], ['태그 이름', 'not-an-id'], ['12글자 글', 'abcdefghijkl'], ['숫자', 7], ['참', true], ['빈 객체', {}],
    ['_id 가 식별자가 아닌 문서', { _id: 'nope' }], ['원소가 둘인 목록', [hex('0e'), hex('0f')]], ['조건 객체', { $ne: null }],
  ])('%s → 받지 않는다', (name, element) => {
    expect(storedAs(slot, element)).toBe('거절');
  });
});

describe('저장된 목록은 푸는 곳이 전부 읽는다 — 식별자와 빈 값이 섞여 있어도', () => {
  const IDS = [hex('0a'), hex('0b'), hex('0c')];
  // 스키마와 저장 직렬화를 지난 목록: [null, 식별자, null, 식별자, 식별자]
  const storedList = () => {
    const doc = new (mongoose.model('GeneratedImage'))({});
    doc.set('tags', [null, IDS[0], undefined, IDS[1].toUpperCase(), new mongoose.Types.ObjectId(IDS[2])]);
    const { BSON } = mongoose.mongo;
    return BSON.deserialize(BSON.serialize({ list: [...doc.get('tags')] })).list;
  };

  test('견줄 목록이 그 꼴이다', () => {
    expect(storedList().map((tag) => (tag === null ? null : isId(tag) && String(tag)))).toEqual([null, IDS[0], null, IDS[1], IDS[2]]);
  });

  // 아래 호출들은 새로 다는 태그가 없어 조회가 일어나지 않는다 — DB 없이 끝나야 한다
  test('태그 고치기: 달려 있던 것을 그대로 다시 보내면 그대로 남는다', async () => {
    expect(await resolveTagChange(null, storedList(), storedList(), 'test')).toEqual({ next: IDS, added: [], removed: [] });
  });

  test('태그 고치기: 일부만 보내면 나머지가 떨어진다 — 빈 값은 떨어지는 태그로 세지 않는다', async () => {
    expect(await resolveTagChange(null, storedList(), [IDS[1]], 'test')).toEqual({ next: [IDS[1]], added: [], removed: [IDS[0], IDS[2]] });
    expect(await resolveTagChange(null, storedList(), [], 'test')).toEqual({ next: [], added: [], removed: IDS });
    expect(await resolveTagChange(null, [null], [], 'test')).toEqual({ next: [], added: [], removed: [] });
  });

  test('재시도 · 계속하기: 빈 값뿐인 목록은 태그 없음이다', async () => {
    expect(await usableTagIdsForUserId(hex('a1'), storedAs('ImageGenerationJob.inputData.tags', null), 'test')).toEqual([]);
  });

  describe('횟수를 내리는 곳', () => {
    let updateOne;
    let updateMany;
    beforeEach(() => {
      updateOne = jest.spyOn(Tag, 'updateOne').mockResolvedValue({});
      updateMany = jest.spyOn(Tag, 'updateMany').mockResolvedValue({});
    });
    afterEach(() => { updateOne.mockRestore(); updateMany.mockRestore(); });

    test('여러 문서를 지울 때: 식별자만 세고, 빈 값 때문에 멈추지 않는다', async () => {
      await decrementTagCounts([{ tags: storedList() }, { tags: [null] }, { tags: [new mongoose.Types.ObjectId(IDS[0]), 'null', undefined] }, {}]);
      const calls = Object.fromEntries(updateOne.mock.calls.map(([filter, update]) => [String(filter._id), update.$inc.usageCount]));
      expect(calls).toEqual({ [IDS[0]]: -2, [IDS[1]]: -1, [IDS[2]]: -1 });
    });

    test('문서 하나를 지울 때: 달려 있던 목록을 그대로 넘겨도 태그 스키마가 그 조건을 받는다', async () => {
      await applyTagCountChange({ removed: storedList() });
      expect(updateMany).toHaveBeenCalledTimes(1);
      const cast = Tag.find(updateMany.mock.calls[0][0]).cast();
      expect(cast._id.$in.map((id) => (id === null ? null : String(id)))).toEqual([null, IDS[0], null, IDS[1], IDS[2]]);
    });

    // 빈 값을 글자로 바꾼 'null' 은 식별자가 아니다 — 조건에 실리면 갱신 전체가 실패한다. 그래서 푸는 곳이 빈 값을 건너뛴다
    test("글자 'null' 은 태그 스키마가 조건으로 받지 않는다", () => {
      expect(() => Tag.find({ _id: { $in: ['null'] } }).cast()).toThrow(/Cast to ObjectId failed/);
    });
  });
});
