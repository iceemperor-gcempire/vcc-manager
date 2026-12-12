/**
 * 채팅의 새 대화가 쓸 모델 (#1385)
 *
 * 고른 모델은 그 판의 모델 선택 목록에 실제로 나오는 것만 받는다 — 판 밖 모델이 서버로 가지 않게 한다.
 * 목록 판정은 실제 searchServerModels 를 돌린다 (모델 캐시만 가짜).
 */

jest.mock('../models/ServerModelCache', () => ({ findOne: jest.fn() }));
const ServerModelCache = require('../models/ServerModelCache');
const { resolveChatModel, hasModelPicker, MAX_MODEL_NAME_CHARS } = require('../services/chatModelChoice');

const text = (filename) => ({ filename, provider: { found: true, outputFormats: ['text'] } });
const CACHE = [
  text('board-model'), text('other-model'), text('other-model-mini'),
  { filename: 'image-model', provider: { found: true, outputFormats: ['image'] } },
  { filename: 'unknown-kind-model', provider: { found: true, outputFormats: [] } },
];

const board = (extra = {}) => ({
  _id: 'wb', outputFormat: 'text',
  serverId: { _id: 'srv', serverType: 'OpenAI' },
  additionalInputFields: [{ name: 'base_model', type: 'baseModel', defaultValue: 'board-model' }],
  ...extra,
});
const log = jest.fn();
const resolve = (wb, requested, def = 'board-model') => resolveChatModel(wb, requested, def, { log });

beforeEach(() => {
  jest.clearAllMocks();
  ServerModelCache.findOne.mockImplementation(async ({ serverId }) => (serverId === 'srv' ? { models: CACHE } : null));
});

describe('고르지 않았을 때', () => {
  test.each([[undefined], [null], ['']])('%p 이면 판의 기본 모델 — 목록을 읽지 않는다', async (requested) => {
    expect(await resolve(board(), requested)).toEqual({ model: 'board-model' });
    expect(ServerModelCache.findOne).not.toHaveBeenCalled();
  });

  test('기본 모델도 없으면 시작하지 못한다 — 고를 수 있는 판이면 고르라고 안내한다', async () => {
    expect((await resolve(board(), undefined, '')).error).toContain('모델을 골라 주세요');
    const noPicker = board({ additionalInputFields: [] });
    expect((await resolve(noPicker, undefined, '')).error).toBe('작업판에 기본 모델이 정해져 있지 않습니다.');
  });

  test('기본 모델 이름을 그대로 보내면 기본 모델 (목록에 없어도 판이 정한 값이다)', async () => {
    expect(await resolve(board(), 'old-default-model', 'old-default-model')).toEqual({ model: 'old-default-model' });
    expect(ServerModelCache.findOne).not.toHaveBeenCalled();
  });
});

describe('고른 모델', () => {
  test('그 판의 선택 목록에 있는 모델은 받는다', async () => {
    expect(await resolve(board(), 'other-model')).toEqual({ model: 'other-model' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('listed=true'));
  });

  test('기본 모델이 없는 판도 목록의 모델을 고르면 시작된다', async () => {
    expect(await resolve(board(), 'other-model', '')).toEqual({ model: 'other-model' });
  });

  test.each([
    ['서버에 없는 이름', 'no-such-model'],
    ['이름의 일부만 맞는 것', 'other'],
    ['대소문자가 다른 것', 'Other-Model'],
    ['앞뒤에 공백이 붙은 것', ' other-model '],
    ['공백만', '   '],
    ['다른 출력 형식의 모델', 'image-model'],
    ['형식을 모르는 모델 (공식 서버에서는 목록에 안 나온다)', 'unknown-kind-model'],
  ])('목록에 없는 모델은 거절한다: %s', async (_, requested) => {
    const r = await resolve(board(), requested);
    expect(r).toEqual({ error: '이 작업판에서 고를 수 없는 모델입니다. 모델 선택 목록에서 다시 골라 주세요.' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('listed=false'));
  });

  test('형식을 모르는 모델은 호환 서버에서는 목록에 나오므로 받는다 (선택 목록과 같은 판정)', async () => {
    const compatible = board({ serverId: { _id: 'srv', serverType: 'OpenAI Compatible' } });
    expect(await resolve(compatible, 'unknown-kind-model')).toEqual({ model: 'unknown-kind-model' });
  });

  test('판이 노출 목록을 쓰면 목록 밖 모델은 거절한다 — 서버에 있는 모델이어도', async () => {
    const limited = board({ modelExposurePolicy: 'whitelist', modelWhitelist: ['board-model'] });
    expect((await resolve(limited, 'other-model')).error).toContain('정해 둔 모델만');
    expect(ServerModelCache.findOne).not.toHaveBeenCalled();
    expect(await resolve(board({ modelExposurePolicy: 'whitelist', modelWhitelist: ['other-model'] }), 'other-model')).toEqual({ model: 'other-model' });
    // 노출 목록이 비었으면 아무것도 고를 수 없다
    expect((await resolve(board({ modelExposurePolicy: 'whitelist', modelWhitelist: [] }), 'other-model')).error).toContain('정해 둔 모델만');
  });

  test('채팅이 쓰지 않는 다른 모델 칸의 기본값은 따지지 않는다 — 고른 모델만 판의 제한으로 본다', async () => {
    // 둘째 모델 칸의 기본값이 노출 목록 밖이다. 채팅은 첫 모델 칸만 쓰므로, 목록에 있는 모델을 고르면 받는다
    const twoFields = board({
      modelExposurePolicy: 'whitelist',
      modelWhitelist: ['board-model', 'other-model'],
      additionalInputFields: [
        { name: 'base_model', type: 'baseModel', defaultValue: 'board-model' },
        { name: 'refiner_model', type: 'baseModel', defaultValue: 'unlisted-refiner' },
      ],
    });
    expect(await resolve(twoFields, 'other-model')).toEqual({ model: 'other-model' });
    // 고른 모델이 목록 밖이면 그대로 거절한다
    expect((await resolve(twoFields, 'other-model-mini')).error).toContain('정해 둔 모델만');
  });

  test('다른 서버의 모델은 못 고른다 — 그 판의 서버 목록만 본다', async () => {
    const other = board({ serverId: { _id: 'other-srv', serverType: 'OpenAI' } });
    expect((await resolve(other, 'other-model')).error).toContain('고를 수 없는 모델');
    expect(ServerModelCache.findOne).toHaveBeenCalledWith({ serverId: 'other-srv' });
  });

  test('서버 모델 목록이 아직 없으면(동기화 전) 기본 모델 말고는 못 고른다', async () => {
    ServerModelCache.findOne.mockResolvedValue(null);
    expect((await resolve(board(), 'other-model')).error).toContain('고를 수 없는 모델');
  });

  test('모델을 고르는 칸이 없는 판은 기본 모델만', async () => {
    const fixed = board({ additionalInputFields: [{ name: 'base_model', type: 'select', role: 'model', defaultValue: 'board-model', options: [{ value: 'board-model' }, { value: 'other-model' }] }] });
    expect(hasModelPicker(fixed)).toBe(false);
    expect((await resolve(fixed, 'other-model')).error).toContain('모델을 고를 수 없습니다');
    expect(await resolve(fixed, 'board-model')).toEqual({ model: 'board-model' });
  });

  test('같은 이름이 목록의 뒤쪽 쪽에 있어도 찾는다', async () => {
    const many = Array.from({ length: 620 }, (_, i) => text(`other-model-${i}`));
    ServerModelCache.findOne.mockResolvedValue({ models: [...many, text('other-model')] });
    expect(await resolve(board(), 'other-model')).toEqual({ model: 'other-model' });
  });
});

describe('형식이 틀린 값', () => {
  test.each([
    ['배열', ['other-model']],
    ['객체', { value: 'other-model' }],
    ['숫자', 5],
    ['불리언', true],
    ['너무 긴 이름', 'm'.repeat(MAX_MODEL_NAME_CHARS + 1)],
  ])('%s 은(는) 거절한다 — 기본 모델로 조용히 바꾸지 않는다', async (_, requested) => {
    const r = await resolve(board(), requested);
    expect(r.error).toContain('형식이 올바르지 않습니다');
    expect(ServerModelCache.findOne).not.toHaveBeenCalled();
  });
});
