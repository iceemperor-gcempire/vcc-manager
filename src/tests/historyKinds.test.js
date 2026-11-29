// 히스토리 종류 등록표 (#1348)
const { KINDS, LISTED_KINDS, kindsOfModel, kindOfDoc, joinSearchText, SEARCH_TEXT_MAX } = require('../services/historyKinds');
const { HISTORY_KINDS, HISTORY_MEDIA_TYPES } = require('../models/HistoryEntry');

const kind = (name) => KINDS.find((k) => k.kind === name);

test('등록된 종류는 모델의 kind 목록과 같다', () => {
  expect(KINDS.map((k) => k.kind).sort()).toEqual([...HISTORY_KINDS].sort());
});

test('종류마다 줄을 만드는 데 필요한 것이 다 있다', () => {
  for (const k of KINDS) {
    expect(typeof k.load).toBe('function');
    expect(typeof k.matches).toBe('function');
    expect(typeof k.describe).toBe('function');
    expect(k.select.split(' ')).toEqual(expect.arrayContaining(['userId', 'createdAt']));
  }
});

test('한 모델을 나눠 쓰는 종류는 문서 하나를 한 종류로만 본다', () => {
  for (const doc of [{ kind: 'chat' }, { kind: 'prompt' }, {}, { kind: undefined }]) {
    expect(kindsOfModel('ConversationJob').filter((k) => k.matches(doc))).toHaveLength(1);
  }
  expect(kindOfDoc('ConversationJob', { kind: 'chat' }).kind).toBe('chat');
  expect(kindOfDoc('ConversationJob', {}).kind).toBe('conversation');
  expect(kindOfDoc('Workboard', {})).toBeNull();
});

test('종류가 내는 mediaType 은 모델이 받는 값이다', () => {
  const samples = {
    generation: [[{ inputData: {} }, { outputFormat: 'audio' }], [{ inputData: {} }, { outputFormat: 'text' }], [{ inputData: {} }, {}]],
    conversation: [[{ messages: [] }, {}]],
    chat: [[{ title: 't' }, {}]],
    pipelineRun: [[{}, {}]],
    sequenceRun: [[{}, {}]],
  };
  for (const k of KINDS) {
    for (const [doc, ctx] of samples[k.kind]) expect(HISTORY_MEDIA_TYPES).toContain(k.describe(doc, ctx).mediaType);
  }
});

describe('생성 작업', () => {
  const describeJob = (doc, ctx) => kind('generation').describe({ inputData: {}, ...doc }, ctx);

  test('종류는 작업판의 출력 종류다', () => {
    expect(describeJob({}, { outputFormat: 'image' }).mediaType).toBe('image');
    expect(describeJob({ resultImages: ['i'] }, { outputFormat: 'video' }).mediaType).toBe('video');
    expect(describeJob({}, { outputFormat: 'audio' }).mediaType).toBe('audio');
  });

  test('작업판 출력이 생성 종류가 아니면 결과물로 본다 — 소리 · 영상 · 이미지 순', () => {
    expect(describeJob({ resultAudios: ['a'], resultVideos: ['v'] }, { outputFormat: 'text' })).toMatchObject({ mediaType: 'audio', unclassified: false });
    expect(describeJob({ resultVideos: ['v'], resultImages: ['i'] })).toMatchObject({ mediaType: 'video', unclassified: false });
    expect(describeJob({ resultImages: ['i'] })).toMatchObject({ mediaType: 'image', unclassified: false });
    expect(describeJob({})).toMatchObject({ mediaType: 'image', unclassified: true });
  });

  test('검색용 글은 프롬프트와 메모다', () => {
    expect(describeJob({ inputData: { prompt: ' 고양이 ' }, memo: '메모' }, { outputFormat: 'image' }).searchText).toBe('고양이\n메모');
    expect(describeJob({ inputData: { prompt: '' } }, { outputFormat: 'image' }).searchText).toBe('');
  });

  test('작업 절차 단계의 작업만 숨긴다', () => {
    expect(describeJob({ sequenceRunId: 'r' }, { outputFormat: 'image' }).hidden).toBe(true);
    expect(describeJob({ conversationId: 'c' }, { outputFormat: 'image' }).hidden).toBe(false);
  });
});

describe('대화', () => {
  test('검색용 글은 첫 질문이다 — 지침 · 답 · 도구 결과는 넣지 않는다', () => {
    const messages = [{ role: 'system', content: '지침' }, { role: 'user', content: '첫 질문' }, { role: 'assistant', content: '답' }, { role: 'user', content: '둘째 질문' }];
    expect(kind('conversation').describe({ messages }).searchText).toBe('첫 질문');
    expect(kind('conversation').describe({ messages: [] }).searchText).toBe('');
    expect(kind('conversation').describe({}).searchText).toBe('');
  });

  test('채팅은 제목이고 숨기지 않는다', () => {
    expect(kind('chat').describe({ title: '여행' })).toEqual({ mediaType: 'text', searchText: '여행', hidden: false });
  });
});

test('검색용 글은 문자열만 잇고 길이를 자른다 — 긴 프롬프트의 뒤쪽도 남는다', () => {
  expect(joinSearchText(['가'.repeat(4191) + '끝.*'])).toContain('끝.*');
  expect(joinSearchText(['a', null, undefined, 3, { x: 1 }, '  ', 'b'])).toBe('a\nb');
  expect(joinSearchText(['가'.repeat(SEARCH_TEXT_MAX + 50)])).toHaveLength(SEARCH_TEXT_MAX);
});

describe('통합 목록', () => {
  test('목록에 내는 종류 — 작업 절차 실행은 아직 내지 않는다 (지금 화면과 같게, #1348 에서 정한다)', () => {
    expect([...LISTED_KINDS].sort()).toEqual(['chat', 'conversation', 'generation', 'pipelineRun']);
  });

  test('목록에 내는 종류는 원본을 붙이는 법이 있다', () => {
    for (const k of KINDS.filter((x) => x.listed)) expect(typeof k.hydrate).toBe('function');
  });

  test('원본을 붙일 때 주인 조건을 건다 — 줄의 주인과 어긋난 남의 원본을 싣지 않는다', () => {
    for (const k of KINDS.filter((x) => x.listed)) {
      const body = k.hydrate.toString();
      const finds = (body.match(/\.find\(\{[^)]*\)/g) || []).map((f) => f.replace(/\s+/g, ''));
      expect({ kind: k.kind, finds }).toEqual({ kind: k.kind, finds: ['.find({_id:{$in:ids},userId})'] });
    }
  });
});
