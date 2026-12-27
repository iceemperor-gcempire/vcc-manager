/**
 * 일반 사용자에게 싣는 작업판 · 서버 · 프롬프트 가이드의 꼴 (#1437) — src/services/workboardView.js
 *
 * 일반 사용자용 응답에 싣는 칸은 그 파일에 이름으로 적힌 것뿐이다. 여기서 고정하는 것:
 *   1. 스키마의 칸은 모두 "싣는다"(꼴) 와 "싣지 않는다"(사유) 둘 중 하나에 적혀 있다 — 칸을 새로 만들면 이 검사가 깨지고,
 *      어느 쪽인지 정해야 지난다. 관리자로만 화면을 확인하면 일반 사용자에게 그 칸이 가지 않는 것을 놓친다
 *   2. 값을 그대로 싣는 칸(WHOLE)은 안쪽이 없는 값(글 · 수 · 참 거짓 · 날짜 · 식별자와 그 목록)에만 놓인다 — 안쪽이 있는 값
 *      (입력 칸의 정의 · 묶인 칸 · 붙여 읽는 문서)은 안쪽의 칸까지 이름으로 적혀 있다. 스키마의 종류와 견주고,
 *      스키마에 없는 칸(라우트가 계산해 얹는 값)은 만드는 함수의 실제 결과와 견준다
 *   3. 가장 넓게 읽힌 문서(스키마의 모든 칸 + 통째로 붙은 서버 · 가이드 · 만든 사람 · 접근 그룹)를 넣어도 꼴에 적힌 칸만 나간다 —
 *      나가는 경로를 통째로 적어 둔다
 *   4. 꼴은 칸을 고르기만 한다 — 이름을 바꾸지 않고, 없는 칸을 채우지 않고, 식별자와 빈 값은 그대로 둔다
 *   5. 통째로 붙여 읽힌 문서를 받아도 인증에 쓰는 칸 · 저장된 키는 꼴을 거친 값에 없다 (꼴에 그 칸이 없다).
 *      값은 응답으로 나갈 꼴(toJSON)로 바꿔 읽는다 — 날짜처럼 글로 나가는 값, 제 꼴을 따로 내놓는 객체는 그 꼴대로 본다 (4 의 테스트)
 *   6. 다루는 값의 범위 — 안쪽 꼴이 놓인 자리 가운데 문서가 붙지 않는 자리(입력 칸의 정의와 그 안의 설정 · 서버의 점검 상태)에
 *      모델의 쓰기는 객체가 아닌 값을 저장하지 않는다. 실제 스키마로 써 본 결과를 표로 적어 둔다 (Mongoose 를 올려 달라지면
 *      그 표가 깨진다). 범위 밖의 값(모델을 거치지 않고 적힌 값)을 꼴이 어떻게 다루는지도 한 건 적어 둔다
 * 라우트가 누구에게 무엇을 싣는지는 responseShapeRoutes.test.js 가, 서버 문서의 저장된 키는 serverStoredKey.test.js 가 본다.
 *
 * **못 보는 것.** 스키마의 종류와 견주는 검사(2)는 저장된 값이 그 종류대로 나간다고 본다. 스키마가 값의 꼴을 바꾸는 장치 —
 * 경로에 건 변환 · getter, 갈래 스키마(discriminator), 가상 칸 — 와 `refPath` 로 붙는 문서는 따라가지 않는다. 그런 것을
 * 이 세 스키마에 달면 그 칸이 일반 사용자에게 어떤 꼴로 나가는지 이 파일에 테스트를 더한다.
 */
const mongoose = require('mongoose');
const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const PromptGuide = require('../models/PromptGuide');
const User = require('../models/User');
const Group = require('../models/Group');
const {
  boardCard, boardDetail, boardLabel, boardStep, boardStepForm, serverStatus, guideLabel, seesWhole, shownTo,
  SERVER_LABEL_FIELDS, SERVER_STATUS_FIELDS, GUIDE_LABEL_FIELDS,
  BOARD_LABEL_FIELDS, BOARD_STEP_FIELDS, BOARD_STEP_FORM_FIELDS, SHAPES,
} = require('../services/workboardView');
const { getOmitConditionedFieldNames, getSupportedBuiltinInputs } = require('../utils/workflowDirectives');
const {
  fullDoc, fullPerson, fullBoard, sent, pathsOf, marksIn, hiddenMarksIn, keysNamed,
} = require('./setup/fullDocument');

const sorted = (list) => [...list].sort();
// 꼴에 적힌 경로 — 안쪽 꼴은 점으로 잇는다
const shapePaths = (shape, prefix = '') => Object.keys(shape)
  .flatMap((name) => (shape[name] === true ? [`${prefix}${name}`] : shapePaths(shape[name], `${prefix}${name}.`)));
const topOf = (schema) => [...new Set(Object.keys(schema.paths).map((path) => path.split('.')[0]))];
// 라우트가 계산해 얹는 칸의 이름
const DERIVED = Object.keys(SHAPES.BOARD_DERIVED);
// 스키마의 경로 — 안에 든 정의(하위 스키마)의 경로까지 점으로 잇는다
const nestedPaths = (schema, prefix = '') => Object.keys(schema.paths).flatMap((path) => {
  const inner = schema.paths[path].schema;
  return inner ? nestedPaths(inner, `${prefix}${path}.`) : [`${prefix}${path}`];
});

// 안쪽이 없는 값 — 글 · 수 · 참 거짓 · 날짜 · 식별자와 그 목록. 다른 문서를 가리키는 칸(ref)은 붙여 읽으면 문서가 되므로 안쪽이 있다
const PLAIN = ['String', 'Number', 'Boolean', 'Date', 'ObjectId'];
const elementOf = (type) => type.$embeddedSchemaType || type.caster;
const refOf = (type) => type.options?.ref || elementOf(type)?.options?.ref;
const isPlain = (type) => !refOf(type)
  && (PLAIN.includes(type.instance) || (type.instance === 'Array' && !type.schema && PLAIN.includes(elementOf(type)?.instance)));
/**
 * 꼴을 스키마에 겹쳐 따라가며, 값을 그대로 싣는 칸(WHOLE) 가운데 안쪽이 있는 값에 놓인 것을 모은다.
 * 안쪽 꼴은 스키마의 같은 자리로 따라 들어간다 — 묶인 칸 · 안에 든 정의(하위 스키마) · 붙여 읽는 문서(가리키는 모델의 스키마).
 */
function wholeOnInterior(shape, schema, skip = [], prefix = '', at = '') {
  return Object.keys(shape).flatMap((name) => {
    if (skip.includes(name)) return [];
    const path = `${prefix}${name}`;
    const type = schema.path(path);
    if (shape[name] === true) return type && isPlain(type) ? [] : [`${at}${path}`];
    if (!type) {
      return schema.pathType(path) === 'nested' ? wholeOnInterior(shape[name], schema, [], `${path}.`, at) : [`${at}${path} — 스키마에 없는 자리`];
    }
    if (type.schema) return wholeOnInterior(shape[name], type.schema, [], '', `${at}${path}.`);
    const ref = refOf(type);
    return ref ? wholeOnInterior(shape[name], mongoose.model(ref).schema, [], '', `${at}${path}.`) : [`${at}${path} — 안쪽 꼴이 놓일 자리가 아니다`];
  });
}

describe('스키마의 칸은 모두 "싣는다"와 "싣지 않는다" 둘 중 하나에 적혀 있다', () => {
  test('작업판 — 맨 위 칸', () => {
    const shown = Object.keys(SHAPES.BOARD_DETAIL).filter((name) => !DERIVED.includes(name));
    const notShown = Object.keys(SHAPES.BOARD_NOT_SHOWN);
    expect(shown.filter((name) => notShown.includes(name))).toEqual([]);
    // 스키마에 칸이 새로 생겼으면: 일반 사용자의 화면 · MCP 도구가 읽는 칸이면 꼴에, 아니면 "싣지 않는다"에 사유와 함께 적는다
    expect(sorted([...shown, ...notShown])).toEqual(sorted(topOf(Workboard.schema)));
    // 사유는 빈 글이 아니다
    expect(Object.values(SHAPES.BOARD_NOT_SHOWN).every((why) => typeof why === 'string' && why.length > 0)).toBe(true);
  });

  test('작업판 — 카드는 상세의 일부이고, 상세에만 있는 것은 지침과 계산한 값 둘이다', () => {
    const card = Object.keys(SHAPES.BOARD_CARD);
    const detail = Object.keys(SHAPES.BOARD_DETAIL);
    expect(card.filter((name) => !detail.includes(name))).toEqual([]);
    expect(sorted(detail.filter((name) => !card.includes(name)))).toEqual(['omitConditionedFields', 'promptGeneratorInstructions', 'supportedInputs']);
    expect(sorted(DERIVED)).toEqual(['omitConditionedFields', 'supportedInputs']);
    // 판에 붙는 서버 · 가이드는 그 문서의 꼴 그대로다 — 같은 문서를 자리마다 다르게 싣지 않는다
    expect(SHAPES.BOARD_CARD.serverId).toBe(SHAPES.SERVER_LABEL);
    expect(SHAPES.BOARD_CARD.promptGuideIds).toBe(SHAPES.GUIDE_LABEL);
  });

  test('작업판 — 다른 문서에 붙여 싣는 꼴 셋은 상세의 일부다: 붙여 싣는 판에만 실리는 칸은 없고, 같은 칸은 같은 꼴로 싣는다', () => {
    const label = ['_id', 'name', 'workboardType', 'outputFormat'];
    const step = [...label, 'description', 'isActive', 'serverId'];
    expect(Object.keys(SHAPES.BOARD_LABEL)).toEqual(label);
    expect(Object.keys(SHAPES.BOARD_STEP)).toEqual(step);
    expect(Object.keys(SHAPES.BOARD_STEP_FORM)).toEqual([...step, 'additionalInputFields', 'promptGeneratorInstructions']);
    for (const shape of [SHAPES.BOARD_LABEL, SHAPES.BOARD_STEP, SHAPES.BOARD_STEP_FORM]) {
      // 상세에 그 칸이 있고, 안쪽 꼴이 놓인 칸(서버 · 입력 칸의 정의)은 상세가 쓰는 바로 그 꼴이다
      for (const name of Object.keys(shape)) expect([name, SHAPES.BOARD_DETAIL[name] === shape[name]]).toEqual([name, true]);
      // 계산해 얹는 값은 붙여 싣지 않는다
      expect(Object.keys(shape).filter((name) => DERIVED.includes(name))).toEqual([]);
    }
  });

  test('작업판 — 입력 칸의 정의 안쪽', () => {
    const shown = shapePaths(SHAPES.INPUT_FIELD);
    const notShown = Object.keys(SHAPES.INPUT_FIELD_NOT_SHOWN);
    expect(shown.filter((path) => notShown.includes(path))).toEqual([]);
    // 입력 칸의 정의에 칸이 새로 생겼으면: 입력 폼을 만드는 데 읽는 칸이면 꼴에, 아니면 "싣지 않는다"에 사유와 함께 적는다
    expect(sorted([...shown, ...notShown])).toEqual(sorted(nestedPaths(Workboard.schema.path('additionalInputFields').schema)));
    expect(Object.values(SHAPES.INPUT_FIELD_NOT_SHOWN).every((why) => typeof why === 'string' && why.length > 0)).toBe(true);
    expect(SHAPES.BOARD_CARD.additionalInputFields).toBe(SHAPES.INPUT_FIELD);
  });

  test('값을 그대로 싣는 칸은 안쪽이 없는 값에만 놓인다 — 안쪽이 있는 값은 안쪽의 칸까지 이름으로 적는다', () => {
    // 다른 것은 하나 — 입력 칸의 기본값. 스키마가 꼴을 정하지 않은 값이라 관리자가 적은 그대로 나간다.
    // (계산한 값 둘은 스키마의 칸이 아니다 — 아래에서 만드는 함수의 결과와 견준다)
    expect(wholeOnInterior(SHAPES.BOARD_DETAIL, Workboard.schema, DERIVED)).toEqual(['additionalInputFields.defaultValue']);
    expect(wholeOnInterior(SHAPES.SERVER_STATUS, Server.schema)).toEqual([]);
    expect(wholeOnInterior(SHAPES.GUIDE_LABEL, PromptGuide.schema)).toEqual([]);
  });

  test('계산해 얹는 값 — 만드는 함수의 실제 결과가 꼴에 적힌 이름 그대로이고, 그대로 싣는 값에는 안쪽이 없다', () => {
    // 실제 워크플로처럼 읽히는 본문 (두 함수가 제 갈래를 지난다) · 읽히지 않는 본문 · 빈 값
    const workflows = [
      JSON.stringify({
        1: { class_type: 'LoraTagLoader', inputs: { text: '{{##prompt##}}', negative: '{{##negative_prompt##}}' } },
        2: { class_type: 'KSampler', inputs: { seed: '{{##seed##}}' }, _vcc: { omitInputsUnless: { image: '{{##face_attached##}}', mask: ['{{##mask_attached##}}', '{{##mode##}}'] } } },
      }),
      '{ "3": { "class_type": "LoraTagLoader", "inputs": { "seed": {{##seed##}} } } }',
      '',
      undefined,
    ];
    const leaf = (value) => ['string', 'number', 'boolean'].includes(typeof value);
    for (const workflow of workflows) {
      const supported = getSupportedBuiltinInputs(workflow);
      expect(sorted(Object.keys(supported))).toEqual(sorted(Object.keys(SHAPES.BOARD_DERIVED.supportedInputs)));
      expect(Object.values(supported).every((value) => typeof value === 'boolean')).toBe(true);
      const omitted = getOmitConditionedFieldNames(workflow);
      expect(Array.isArray(omitted) && omitted.every(leaf)).toBe(true);
    }
    expect(getSupportedBuiltinInputs(workflows[0])).toEqual({ prompt: true, negativePrompt: true, seed: true, lora: true });
    expect(sorted(getOmitConditionedFieldNames(workflows[0]))).toEqual(['face', 'mask']);
    // 그대로 싣는 값(WHOLE)은 이름 목록 하나뿐이다 — 안쪽이 있는 값은 안쪽까지 이름으로 적혀 있다
    expect(SHAPES.BOARD_DERIVED.omitConditionedFields).toBe(true);
    expect(Object.values(SHAPES.BOARD_DERIVED.supportedInputs).every((kind) => kind === true)).toBe(true);
  });

  test('서버 — 스키마 경로', () => {
    const shown = shapePaths(SHAPES.SERVER_STATUS);
    const notShown = Object.keys(SHAPES.SERVER_NOT_SHOWN);
    expect(shown.filter((path) => notShown.includes(path))).toEqual([]);
    expect(sorted([...shown, ...notShown])).toEqual(sorted(Object.keys(Server.schema.paths)));
    // 표시는 상태의 일부다
    expect(shapePaths(SHAPES.SERVER_LABEL).filter((path) => !shown.includes(path))).toEqual([]);
  });

  test('프롬프트 가이드 — 스키마 경로', () => {
    const shown = shapePaths(SHAPES.GUIDE_LABEL);
    const notShown = Object.keys(SHAPES.GUIDE_NOT_SHOWN);
    expect(shown.filter((path) => notShown.includes(path))).toEqual([]);
    expect(sorted([...shown, ...notShown])).toEqual(sorted(Object.keys(PromptGuide.schema.paths)));
  });

  test('조회가 읽을 칸은 꼴에 적힌 이름과 같다', () => {
    expect(SERVER_LABEL_FIELDS).toBe('name serverType');
    expect(SERVER_STATUS_FIELDS).toBe('name serverType healthCheck.status healthCheck.responseTime');
    expect(GUIDE_LABEL_FIELDS).toBe('title isActive');
  });

  test('붙여 싣는 판에서 읽을 칸은 꼴의 맨 위 이름이다 — 안쪽에 칸이 있는 값은 그 칸째로 읽는다', () => {
    expect(BOARD_LABEL_FIELDS).toBe('name workboardType outputFormat');
    expect(BOARD_STEP_FIELDS).toBe('name workboardType outputFormat description isActive serverId');
    expect(BOARD_STEP_FORM_FIELDS).toBe('name workboardType outputFormat description isActive serverId additionalInputFields promptGeneratorInstructions');
    // 모두 스키마의 맨 위 칸이다 — 점으로 이은 경로(`serverId.name`)를 작업판 조회에 넘기지 않는다
    const top = topOf(Workboard.schema);
    expect(BOARD_STEP_FORM_FIELDS.split(' ').filter((name) => !top.includes(name))).toEqual([]);
  });
});

describe('가장 넓게 읽힌 문서에서도 꼴에 적힌 칸만 나간다', () => {
  const board = fullBoard({ Workboard, Server, PromptGuide, User, Group });
  const whole = sent(board.toObject());

  // 카드로 나가는 경로 전부
  const CARD_PATHS = [
    '_id',
    'name',
    'description',
    'workboardType',
    'outputFormat',
    'isActive',
    'serverId._id',
    'serverId.name',
    'serverId.serverType',
    'additionalInputFields[].name',
    'additionalInputFields[].label',
    'additionalInputFields[].type',
    'additionalInputFields[].required',
    'additionalInputFields[].options[].key',
    'additionalInputFields[].options[].value',
    'additionalInputFields[].activeWhen.field',
    'additionalInputFields[].activeWhen.oneOf[]',
    'additionalInputFields[].defaultValue',
    'additionalInputFields[].placeholder',
    'additionalInputFields[].description',
    'additionalInputFields[].validation.min',
    'additionalInputFields[].validation.max',
    'additionalInputFields[].validation.maxLength',
    'additionalInputFields[].validation.pattern',
    'additionalInputFields[].audioOfVideoField',
    'additionalInputFields[].anchorSizeField',
    'additionalInputFields[].anchorFitField',
    'additionalInputFields[].imageConfig.maxImages',
    'additionalInputFields[].videoConfig.maxVideos',
    'additionalInputFields[].audioConfig.maxAudios',
    'allowedModelTypes[]',
    'allowedModelFolders[]',
    'modelExposurePolicy',
    'modelWhitelist[]',
    'promptGuideIds[]._id',
    'promptGuideIds[].title',
    'promptGuideIds[].isActive',
    'defaultPrompt',
    'defaultNegativePrompt',
    'version',
    'usageCount',
    'createdAt',
    'updatedAt',
  ];

  test('그 문서에는 스키마의 칸이 다 들어 있다 — 싣지 않는 칸까지', () => {
    for (const name of topOf(Workboard.schema)) expect(whole).toHaveProperty(name);
    expect(whole.serverId).toHaveProperty('configuration.apiKey');
    expect(whole.serverId).toHaveProperty('serverUrl');
    expect(whole.promptGuideIds[0]).toHaveProperty('content');
    expect(whole.createdBy).toHaveProperty('email');
    expect(whole.allowedGroupIds[0]).toHaveProperty('name');
  });

  test('카드', () => {
    expect(pathsOf(sent(boardCard(board)))).toEqual(CARD_PATHS);
  });

  test('상세 — 카드에 지침과 계산한 값이 더해진다', () => {
    const supportedInputs = { prompt: true, negativePrompt: false, seed: true, lora: false };
    const payload = { ...board.toObject(), omitConditionedFields: ['face'], supportedInputs };
    expect(pathsOf(sent(boardDetail(payload)))).toEqual([
      ...CARD_PATHS,
      'promptGeneratorInstructions',
      'omitConditionedFields[]',
      'supportedInputs.prompt',
      'supportedInputs.negativePrompt',
      'supportedInputs.seed',
      'supportedInputs.lora',
    ]);
    // 계산한 값에 꼴에 없는 칸이 섞여 와도 싣지 않는다
    const widened = { ...payload, supportedInputs: { ...supportedInputs, workflow: { 1: { note: '§Workboard:workflowData§' } } } };
    expect(sent(boardDetail(widened)).supportedInputs).toEqual(supportedInputs);
  });

  test('다른 문서에 붙여 싣는 꼴 셋 — 표시 · 단계 · 단계의 입력 폼', () => {
    const LABEL_PATHS = ['_id', 'name', 'workboardType', 'outputFormat'];
    const STEP_PATHS = [...LABEL_PATHS, 'description', 'isActive', 'serverId._id', 'serverId.name', 'serverId.serverType'];
    expect(pathsOf(sent(boardLabel(board)))).toEqual(LABEL_PATHS);
    expect(pathsOf(sent(boardStep(board)))).toEqual(STEP_PATHS);
    expect(pathsOf(sent(boardStepForm(board)))).toEqual([
      ...STEP_PATHS,
      ...CARD_PATHS.filter((path) => path.startsWith('additionalInputFields[]')),
      'promptGeneratorInstructions',
    ]);
    // 서버를 붙여 읽지 않은 판은 식별자가 그대로 나간다 (파이프라인 목록)
    const bare = fullBoard({ Workboard, Server, PromptGuide, User, Group });
    bare.depopulate('serverId');
    expect(pathsOf(sent(boardStep(bare)))).toEqual([...LABEL_PATHS, 'description', 'isActive', 'serverId']);
    // 나가는 글은 이름 · 설명 · 지침 · 입력 칸의 정의와, 서버의 이름뿐이다
    const out = marksIn([boardLabel(board), boardStep(board), boardStepForm(board)]);
    expect(hiddenMarksIn(out)).toEqual([]);
    expect(out.filter((found) => !found.startsWith('Workboard:additionalInputFields[]'))).toEqual([
      'Server:name', 'Workboard:description', 'Workboard:name', 'Workboard:promptGeneratorInstructions',
    ]);
  });

  test('서버 목록의 한 줄 · 가이드의 표시', () => {
    expect(pathsOf(sent(serverStatus(fullDoc(Server))))).toEqual(['_id', 'name', 'serverType', 'healthCheck.status', 'healthCheck.responseTime']);
    expect(pathsOf(sent(guideLabel(fullDoc(PromptGuide))))).toEqual(['_id', 'title', 'isActive']);
  });

  test('싣지 않는 칸의 값은 나가는 글 어디에도 없다', () => {
    const payload = { ...board.toObject(), omitConditionedFields: [], supportedInputs: {} };
    const out = marksIn([boardCard(board), boardDetail(payload), serverStatus(fullDoc(Server)), guideLabel(fullDoc(PromptGuide))]);
    // 만든 사람 · 접근 그룹의 것은 하나도 없다
    expect(out.filter((found) => /^(user|group):/i.test(found))).toEqual([]);
    // 서버 · 가이드에서 나가는 글은 이름과 제목뿐이다
    expect(out.filter((found) => found.startsWith('Server:'))).toEqual(['Server:name']);
    expect(out.filter((found) => found.startsWith('PromptGuide:'))).toEqual(['PromptGuide:title']);
    // "싣지 않는다"에 적힌 칸은 하나도 없다 — 판의 맨 위 칸도, 입력 칸의 정의 안쪽의 것도 (라우트 테스트와 같은 목록으로 센다)
    expect(hiddenMarksIn(out)).toEqual([]);
    // 견줄 대상이 비어 있지 않다 — 통째로 읽힌 문서에는 그 값들이 있고, 같은 목록이 그것들을 잡는다
    const expected = [
      'Workboard:workflowData', 'Workboard:serverUrl', 'Workboard:llmExtraParams', 'Workboard:loraWhitelist[]',
      'Workboard:additionalInputFields[].formatString',
      'Server:serverUrl', 'Server:configuration.apiKey', 'Server:healthCheck.errorMessage', 'PromptGuide:content', 'Group:name',
    ];
    expect(marksIn(whole)).toEqual(expect.arrayContaining(expected));
    expect(hiddenMarksIn(whole)).toEqual(expect.arrayContaining(expected));
  });
});

describe('꼴은 칸을 고르기만 한다', () => {
  const id = new mongoose.Types.ObjectId();
  const hex = 'a'.repeat(24);

  test('빈 값과 식별자는 그대로 둔다 — 붙여 읽지 않은 칸', () => {
    expect(boardCard(null)).toBeNull();
    expect(boardCard(undefined)).toBeUndefined();
    expect(boardCard(id)).toBe(id);
    expect(boardCard(hex)).toBe(hex);
    const card = boardCard({ _id: id, serverId: id, promptGuideIds: [id, hex] });
    expect(card).toEqual({ _id: id, serverId: id, promptGuideIds: [id, hex] });
    expect(boardCard({ _id: hex, serverId: null })).toEqual({ _id: hex, serverId: null });
  });

  test('읽지 않은 칸은 채워 넣지 않는다 — 없는 칸은 없는 채로', () => {
    expect(boardCard({ _id: hex, name: '판' })).toEqual({ _id: hex, name: '판' });
    expect(boardDetail({ _id: hex })).toEqual({ _id: hex });
    expect(serverStatus({ _id: hex, name: '서버' })).toEqual({ _id: hex, name: '서버' });
    expect(serverStatus({ _id: hex, healthCheck: { errorMessage: '글' } })).toEqual({ _id: hex, healthCheck: {} });
    expect(boardCard({ _id: hex, description: undefined })).toEqual({ _id: hex });
  });

  test('목록은 원소마다 고른다', () => {
    expect(boardCard([{ _id: hex, name: 'a', workflowData: '{}' }, null, { _id: hex, serverUrl: 'http://comfy.invalid' }]))
      .toEqual([{ _id: hex, name: 'a' }, null, { _id: hex }]);
    expect(serverStatus([])).toEqual([]);
    expect(guideLabel([{ _id: hex, title: '가이드', content: '본문' }])).toEqual([{ _id: hex, title: '가이드' }]);
  });

  test('문서도 평범한 객체도 받는다 — 붙여 읽은 문서까지 꼴대로 고른다', () => {
    const server = new Server({ name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: { apiKey: 'enc:x' } });
    const board = new Workboard({ name: '판', workflowData: '{}', serverUrl: 'http://comfy.invalid' });
    board.serverId = server;
    const fromDoc = sent(boardCard(board));
    expect(fromDoc.serverId).toEqual({ _id: String(server._id), name: '서버', serverType: 'ComfyUI' });
    expect(fromDoc).not.toHaveProperty('workflowData');
    expect(fromDoc).not.toHaveProperty('serverUrl');
    // 평범한 객체로 읽은 것(lean)도 같다
    expect(sent(boardCard(board.toObject()))).toEqual(fromDoc);
    // 평범한 객체 안에 문서가 그대로 들어 있어도 꼴대로 고른다
    expect(sent(boardCard({ _id: hex, serverId: server })).serverId).toEqual({ _id: String(server._id), name: '서버', serverType: 'ComfyUI' });
  });

  test('붙는 자리에 식별자도 객체도 아닌 값이 있으면 싣지 않는다', () => {
    expect(boardCard({ _id: hex, serverId: 5, promptGuideIds: 'not-an-id' })).toEqual({ _id: hex });
    expect(boardCard({ _id: hex, serverId: 'http://comfy.invalid' })).toEqual({ _id: hex });
    // 목록 안에서는 뺀다 — 빈 값(null)은 그대로 둔다
    expect(boardCard({ _id: hex, promptGuideIds: [5, hex, true, null] })).toEqual({ _id: hex, promptGuideIds: [hex, null] });
    expect(boardCard([5, { _id: hex, workflowData: '{}' }, '글'])).toEqual([{ _id: hex }]);
    expect(boardCard(5)).toBeUndefined();
    expect(boardCard('글')).toBeUndefined();
    // 응답으로 나갈 꼴이 객체가 아닌 값 — 날짜(글로 나간다), 제 꼴을 빈 값 · 글로 내놓는 객체
    expect(boardCard({ _id: hex, serverId: new Date(0) })).toEqual({ _id: hex });
    expect(boardCard({ _id: hex, serverId: { toJSON: () => null }, promptGuideIds: [{ toJSON: () => 'http://comfy.invalid' }] })).toEqual({ _id: hex, promptGuideIds: [] });
    expect(boardCard(new Date(0))).toBeUndefined();
  });

  test('받은 값을 고치지 않는다', () => {
    const source = { _id: hex, name: '판', workflowData: '{}', serverId: { _id: hex, name: '서버', serverUrl: 'http://comfy.invalid' } };
    const copy = JSON.parse(JSON.stringify(source));
    boardCard(source);
    boardDetail(source);
    expect(source).toEqual(copy);
  });
});

describe('다루는 값의 범위 — 안쪽 꼴이 놓인 자리 가운데 문서가 붙지 않는 자리에는 객체가 놓인다', () => {
  const hex = 'a'.repeat(24);
  // 객체가 아닌 값 — 식별자 꼴의 글 · 글 · 수 · 참 거짓
  const NOT_OBJECTS = [hex, '글', 7, true];
  const newId = () => new mongoose.Types.ObjectId();
  const field = (extra = {}) => ({ name: 'a', label: 'A', type: 'string', ...extra });
  const boardWith = (fields) => new Workboard({ name: '판', workflowData: '{}', serverId: newId(), createdBy: newId(), additionalInputFields: fields });
  const serverWith = (extra = {}) => new Server({ name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', createdBy: newId(), ...extra });

  /**
   * 꼴을 스키마에 겹쳐 따라가며, 안쪽 꼴이 놓인 자리 가운데 문서가 붙지 않는 자리를 모은다 — 묶인 칸과 안에 든 정의(하위 스키마).
   * 다른 문서를 가리키는 칸은 뺀다 (붙이지 않으면 식별자가 놓이는 자리다 — 꼴은 그 식별자를 그대로 둔다).
   */
  function interiorSpots(shape, schema, skip = [], prefix = '', at = '') {
    return Object.keys(shape).flatMap((name) => {
      if (skip.includes(name) || shape[name] === true) return [];
      const path = `${prefix}${name}`;
      const type = schema.path(path);
      if (!type) {
        return schema.pathType(path) === 'nested'
          ? [`${at}${path}`, ...interiorSpots(shape[name], schema, [], `${path}.`, at)]
          : [`${at}${path} — 스키마에 없는 자리`];
      }
      if (type.schema) {
        const spot = `${at}${path}${type.instance === 'Array' ? '[]' : ''}`;
        return [spot, ...interiorSpots(shape[name], type.schema, [], '', `${spot}.`)];
      }
      return refOf(type) ? [] : [`${at}${path} — 안쪽 꼴이 놓일 자리가 아니다`];
    });
  }

  // 그 자리에 값을 쓰는 법 — [쓴 문서, 응답으로 나갈 꼴에서 그 자리를 읽는 법]
  const setting = (key) => {
    const read = (json) => json.additionalInputFields[0][key];
    return {
      만들기: (value) => [boardWith([field({ [key]: value })]), read],
      '칸에 넣기': (value) => { const doc = boardWith([field()]); doc.additionalInputFields[0][key] = value; return [doc, read]; },
      '경로로 넣기': (value) => { const doc = boardWith([field()]); doc.set(`additionalInputFields.0.${key}`, value); return [doc, read]; },
      '목록 바꾸기': (value) => { const doc = boardWith([]); doc.additionalInputFields = [field({ [key]: value })]; return [doc, read]; },
    };
  };
  const WRITES = {
    board: {
      'additionalInputFields[]': {
        만들기: (value) => [boardWith([value]), (json) => json.additionalInputFields],
        '목록 바꾸기': (value) => { const doc = boardWith([]); doc.additionalInputFields = [value]; return [doc, (json) => json.additionalInputFields]; },
        '목록에 더하기': (value) => { const doc = boardWith([]); doc.additionalInputFields.push(value); return [doc, (json) => json.additionalInputFields]; },
      },
      'additionalInputFields[].options[]': {
        만들기: (value) => [boardWith([field({ options: [value] })]), (json) => json.additionalInputFields[0].options],
        '목록 바꾸기': (value) => { const doc = boardWith([field()]); doc.additionalInputFields[0].options = [value]; return [doc, (json) => json.additionalInputFields[0].options]; },
        '목록에 더하기': (value) => { const doc = boardWith([field()]); doc.additionalInputFields[0].options.push(value); return [doc, (json) => json.additionalInputFields[0].options]; },
      },
      'additionalInputFields[].activeWhen': setting('activeWhen'),
      'additionalInputFields[].validation': setting('validation'),
      'additionalInputFields[].imageConfig': setting('imageConfig'),
      'additionalInputFields[].videoConfig': setting('videoConfig'),
      'additionalInputFields[].audioConfig': setting('audioConfig'),
    },
    server: {
      healthCheck: {
        만들기: (value) => [serverWith({ healthCheck: value }), (json) => json.healthCheck],
        '칸에 넣기': (value) => { const doc = serverWith(); doc.healthCheck = value; return [doc, (json) => json.healthCheck]; },
        '경로로 넣기': (value) => { const doc = serverWith(); doc.set('healthCheck', value); return [doc, (json) => json.healthCheck]; },
      },
    },
  };
  // 검증이 막으면 저장되지 않는다(받지 않는다). 지나면 응답으로 나갈 꼴의 그 자리를 본다 — 쓴 값이 거기 없으면 버린 것이다
  const outcome = ([doc, read], value) => {
    if (doc.validateSync()) return '받지 않는다';
    const out = read(sent(doc));
    return out === value || (Array.isArray(out) && out.includes(value)) ? '남는다' : '버린다';
  };
  const tried = (writes, value) => Object.fromEntries(Object.entries(writes)
    .map(([spot, ways]) => [spot, Object.fromEntries(Object.entries(ways).map(([way, write]) => [way, outcome(write(value), value)]))]));

  test('그런 자리는 정해져 있다 — 꼴에 안쪽 꼴을 새로 놓으면 아래 표에 쓰는 법을 더한다', () => {
    expect(interiorSpots(SHAPES.BOARD_DETAIL, Workboard.schema, DERIVED)).toEqual(Object.keys(WRITES.board));
    expect(interiorSpots(SHAPES.SERVER_STATUS, Server.schema)).toEqual(Object.keys(WRITES.server));
    expect(interiorSpots(SHAPES.GUIDE_LABEL, PromptGuide.schema)).toEqual([]);
  });

  test.each(NOT_OBJECTS)('모델의 쓰기는 그 자리에 객체가 아닌 값(%j)을 저장하지 않는다 — 버리거나 받지 않는다', (value) => {
    // Mongoose 를 올려 이 표가 달라지면: "남는다"가 생긴 자리의 값을 꼴이 어떻게 싣는지부터 본다 (아래 테스트)
    expect(tried(WRITES.board, value)).toEqual({
      'additionalInputFields[]': { 만들기: '받지 않는다', '목록 바꾸기': '받지 않는다', '목록에 더하기': '받지 않는다' },
      'additionalInputFields[].options[]': { 만들기: '받지 않는다', '목록 바꾸기': '받지 않는다', '목록에 더하기': '받지 않는다' },
      'additionalInputFields[].activeWhen': { 만들기: '받지 않는다', '칸에 넣기': '받지 않는다', '경로로 넣기': '받지 않는다', '목록 바꾸기': '받지 않는다' },
      'additionalInputFields[].validation': { 만들기: '버린다', '칸에 넣기': '받지 않는다', '경로로 넣기': '받지 않는다', '목록 바꾸기': '버린다' },
      'additionalInputFields[].imageConfig': { 만들기: '버린다', '칸에 넣기': '받지 않는다', '경로로 넣기': '받지 않는다', '목록 바꾸기': '버린다' },
      'additionalInputFields[].videoConfig': { 만들기: '버린다', '칸에 넣기': '받지 않는다', '경로로 넣기': '받지 않는다', '목록 바꾸기': '버린다' },
      'additionalInputFields[].audioConfig': { 만들기: '버린다', '칸에 넣기': '받지 않는다', '경로로 넣기': '받지 않는다', '목록 바꾸기': '버린다' },
    });
    expect(tried(WRITES.server, value)).toEqual({
      healthCheck: { 만들기: '버린다', '칸에 넣기': '받지 않는다', '경로로 넣기': '받지 않는다' },
    });
  });

  test('견줌 — 값을 받는 자리에 쓰면 "남는다"로 읽힌다 (위 표가 무엇을 쓰든 같은 답을 내는 것이 아니다)', () => {
    expect(outcome([boardWith([field({ description: '글' })]), (json) => json.additionalInputFields[0].description], '글')).toBe('남는다');
    expect(outcome([boardWith([field({ defaultValue: hex })]), (json) => json.additionalInputFields[0].defaultValue], hex)).toBe('남는다');
    expect(outcome([boardWith([field({ options: [{ key: 'k', value: 'v' }] })]), (json) => json.additionalInputFields[0].options.map((option) => option.key)], 'k')).toBe('남는다');
  });

  test('범위 밖 — 모델을 거치지 않고 적힌 값은 문서로 읽어도 그대로이고, 꼴은 그것을 가려내지 않는다', () => {
    // 스키마는 읽을 때 값을 고치지 않는다
    const read = Workboard.hydrate({ _id: hex, name: '판', additionalInputFields: [{ name: 'a', label: 'A', type: 'string', validation: hex, imageConfig: '글', videoConfig: 7 }] });
    expect(sent(read).additionalInputFields[0]).toMatchObject({ validation: hex, imageConfig: '글', videoConfig: 7 });
    const [shown] = sent(boardCard(read)).additionalInputFields;
    // 식별자 꼴의 글은 붙이지 않은 식별자와 구별하지 못한다 — 그대로 나간다. 그 밖의 값은 싣지 않는다
    expect(shown.validation).toBe(hex);
    expect(shown).not.toHaveProperty('imageConfig');
    expect(shown).not.toHaveProperty('videoConfig');
  });
});

describe('통째로 붙여 읽힌 문서를 받아도 — 인증에 쓰는 칸 · 저장된 키는 꼴을 거친 값에 없다', () => {
  test('붙은 사용자 문서의 인증에 쓰는 칸은 꼴을 거친 값 어디에도 없다 — 그 문서에는 들어 있다', () => {
    const server = fullDoc(Server);
    server.createdBy = fullPerson(User);
    const board = fullBoard({ Workboard, Server, PromptGuide, User, Group });
    // 평범한 객체로 바꾸면(toObject) 그 칸들이 남는다 — 사용자 스키마가 빼는 것은 응답으로 나갈 꼴(toJSON)에서다
    expect(sorted(keysNamed(sent(server.toObject()), User.CREDENTIAL_FIELDS))).toEqual(sorted(User.CREDENTIAL_FIELDS.map((name) => `createdBy.${name}`)));
    expect(keysNamed(sent(board.toObject()), User.CREDENTIAL_FIELDS)).not.toEqual([]);
    const shown = sent([boardCard(board), boardDetail(board), serverStatus(server), guideLabel(board.promptGuideIds[0])]);
    expect(keysNamed(shown, User.CREDENTIAL_FIELDS)).toEqual([]);
    expect(marksIn(shown).filter((found) => found.startsWith('User:'))).toEqual([]);
  });

  test('붙은 서버 문서의 저장된 키도 같다', () => {
    const board = fullBoard({ Workboard, Server, PromptGuide, User, Group });
    expect(marksIn(sent(board.toObject()))).toContain('Server:configuration.apiKey');
    const shown = sent([boardCard(board), boardDetail(board), serverStatus(board.serverId)]);
    expect(JSON.stringify(shown)).not.toContain('apiKey');
  });

  test('평범한 객체 안에 든 문서도 같게 읽는다', () => {
    const server = fullDoc(Server);
    server.createdBy = fullPerson(User);
    expect(sent(boardCard({ _id: 'a'.repeat(24), serverId: server })).serverId).toEqual({ _id: String(server._id), name: server.name, serverType: server.serverType });
  });
});

describe('누구에게 싣는가', () => {
  test('문서의 칸을 그대로 받는 사용자는 관리자뿐이다', () => {
    expect(seesWhole({ isAdmin: true })).toBe(true);
    for (const user of [{ isAdmin: false }, {}, { isAdmin: null }, { isAdmin: 0 }, { isAdmin: '' }, null, undefined]) expect(seesWhole(user)).toBe(false);
  });

  test('관리자인지는 작업판 판정과 같게 읽는다 — 판정이 관리자로 지나게 하는 사용자와 문서를 그대로 받는 사용자가 같다', () => {
    const { inactiveIncluded } = require('../services/workboardUse');
    const users = [{ isAdmin: true }, { isAdmin: false }, {}, { isAdmin: null }, { isAdmin: 0 }, { isAdmin: 1 }, { isAdmin: 'true' }, null, undefined];
    for (const user of users) expect(seesWhole(user)).toBe(inactiveIncluded(user, true) === true);
  });

  test('shownTo — 관리자에게는 읽은 그대로, 다른 사용자에게는 꼴을 거쳐', () => {
    const hex = 'b'.repeat(24);
    const doc = { _id: hex, name: '판', workflowData: '{}' };
    expect(shownTo({ isAdmin: true }, doc, boardCard)).toBe(doc);
    expect(shownTo({ isAdmin: false }, doc, boardCard)).toEqual({ _id: hex, name: '판' });
    expect(shownTo(undefined, doc, boardCard)).toEqual({ _id: hex, name: '판' });
    expect(shownTo({ isAdmin: false }, [doc], boardCard)).toEqual([{ _id: hex, name: '판' }]);
  });
});
