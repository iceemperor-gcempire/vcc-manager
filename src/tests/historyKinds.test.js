// 히스토리 종류 등록표 (#1348)
const { KINDS, LISTED_KINDS, modelNameOf, kindsOfModel, kindOfDoc, joinSearchText, SEARCH_TEXT_MAX } = require('../services/historyKinds');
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
  test('목록에 내는 종류 — 작업 히스토리는 모든 작업을 보는 곳이다 (작업 절차 실행 포함, #1348 결정 2)', () => {
    expect([...LISTED_KINDS].sort()).toEqual(['chat', 'conversation', 'generation', 'pipelineRun', 'sequenceRun']);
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

describe('검색용 글 — 작업판 이름과 모델 이름 (#1348 결정 7)', () => {
  test('생성 작업: 작업판 이름 · 모델 · 프롬프트 · 메모 순', () => {
    const made = kind('generation').describe(
      { inputData: { prompt: '고양이', aiModel: { key: 'UserSelected', value: 'Z-Image\\z_image_turbo_bf16.safetensors' } }, memo: '메모' },
      { outputFormat: 'image', workboardName: 'Text to Image - Z-Image' },
    );
    expect(made.searchText).toBe('Text to Image - Z-Image\nZ-Image\\z_image_turbo_bf16.safetensors\n고양이\n메모');
  });

  test('작업판이 지워졌거나 모델이 없으면 있는 것만 넣는다', () => {
    expect(kind('generation').describe({ inputData: { prompt: 'p' } }, {}).searchText).toBe('p');
  });

  test('대화 · 채팅: 작업판 이름 · 모델 · 첫 질문(또는 제목)', () => {
    expect(kind('conversation').describe({ model: 'gpt-x', messages: [{ role: 'user', content: '첫 질문' }] }, { workboardName: 'GPT Chat' }).searchText).toBe('GPT Chat\ngpt-x\n첫 질문');
    expect(kind('chat').describe({ model: 'gpt-x', title: '여행' }, { workboardName: 'GPT Chat' }).searchText).toBe('GPT Chat\ngpt-x\n여행');
  });

  test('모델 이름은 문자열이든 { key, value } 든 읽는다', () => {
    expect(modelNameOf('gpt-image-2')).toBe('gpt-image-2');
    expect(modelNameOf({ key: 'UserSelected', value: 'a\\b.safetensors' })).toBe('a\\b.safetensors');
    expect(modelNameOf({ key: 'preset-a', value: 'model-a.safetensors' })).toBe('preset-a model-a.safetensors');
    for (const v of [undefined, null, 3, {}, { key: 1, value: {} }]) expect(modelNameOf(v)).toBe('');
  });
});

describe('목록에서의 자리 (#1348 결정 4)', () => {
  test('채팅만 마지막으로 쓴 시각이다 — 나머지는 만든 시각', () => {
    const created = new Date('2026-01-01'); const updated = new Date('2026-06-01');
    expect(kind('chat').occurredAt({ createdAt: created, updatedAt: updated })).toBe(updated);
    expect(kind('chat').occurredAt({ createdAt: created })).toBe(created);
    for (const name of ['generation', 'conversation', 'pipelineRun', 'sequenceRun']) expect(kind(name).occurredAt).toBeUndefined();
  });
});

describe('작업 절차 실행의 목록 항목', () => {
  const { toSequenceRunItem } = require('../services/historyItems');

  test('표시에 쓰는 것만 싣는다 — 단계의 결과 본문 · 오류 · 작업 id · 실행 입력은 싣지 않는다', () => {
    const item = toSequenceRunItem({
      _id: 'r1', sequenceName: '표지 절차', status: 'running', initialPrompt: '봄', createdAt: 'c', startedAt: 's',
      runInputs: { secret: '입력' }, targetProjectId: { _id: 'p1', name: '프로젝트' },
      steps: [
        { status: 'completed', output: { type: 'text', value: '생성한 글 본문' }, conversationJobId: 'c1' },
        { status: 'skipped' },
        { status: 'failed', error: { message: '오류 본문' }, imageGenerationJobId: 'j1' },
        { status: 'pending' },
      ],
    });
    expect(item).toEqual({
      _id: 'r1', sequenceName: '표지 절차', status: 'running', progress: 50, stepTotal: 4, stepDone: 2,
      stepStatuses: ['completed', 'skipped', 'failed', 'pending'], initialPrompt: '봄', targetProjectName: '프로젝트', startedAt: 's', createdAt: 'c',
    });
    expect(JSON.stringify(item)).not.toMatch(/생성한 글 본문|오류 본문|입력|c1|j1/);
  });

  test('단계가 없거나 프로젝트가 없어도 깨지지 않는다', () => {
    expect(toSequenceRunItem({ _id: 'r', status: 'pending', createdAt: 'c' })).toMatchObject({ progress: 0, stepTotal: 0, stepStatuses: [], targetProjectName: '', sequenceName: '', startedAt: 'c' });
  });
});
