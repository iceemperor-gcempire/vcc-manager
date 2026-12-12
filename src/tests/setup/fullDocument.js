/**
 * 스키마의 모든 칸에 값을 채운 문서 — 응답에 싣는 꼴의 테스트가 "가장 넓게 읽힌 문서"로 쓴다 (#1437).
 *
 * 조회가 칸을 고르지 않고 읽었고, 붙여 읽는 문서(서버 · 가이드 · 만든 사람 · 접근 그룹)까지 통째로 붙었다고 치고 만든다.
 * 꼴 함수는 이런 문서를 받아도 꼴에 적힌 칸만 내보내야 한다. 붙는 사용자 문서에는 인증에 쓰는 칸까지, 서버 문서에는
 * 저장된 키까지 들어 있다 — 그 칸들은 관리자에게 싣는 응답에도 없어야 한다 (keysNamed 로 이름을 찾는다).
 *
 * 글 칸에는 그 칸을 알아볼 표식(`§모델:경로§`)을 넣는다 — 응답의 글에서 어느 칸의 값이 실렸는지 찾을 수 있다.
 * 값이 정해진 칸(enum)에는 표식을 넣지 못한다 — 그런 칸은 경로로 본다 (pathsOf).
 * 스키마에 칸이 새로 생기면 따로 손대지 않아도 이 문서에 들어간다.
 */
const mongoose = require('mongoose');
const { SHAPES } = require('../../services/workboardView');

const mark = (model, path) => `§${model}:${path}§`;

function valueFor(type, model, path) {
  if (type.$isMongooseDocumentArray) return [filled(type.schema, model, `${path}[]`)];
  if (type.$isSingleNested) return filled(type.schema, model, path);
  if (type.$isMongooseArray) return [valueFor(type.embeddedSchemaType || type.caster, model, `${path}[]`)];
  switch (type.instance) {
    case 'String': return type.enumValues && type.enumValues.length > 0 ? type.enumValues[0] : mark(model, path);
    case 'Mixed': return mark(model, path);
    case 'Number': return 7;
    case 'Boolean': return true;
    case 'Date': return new Date(86400000);
    case 'ObjectId': return new mongoose.Types.ObjectId();
    default: throw new Error(`fullDocument: 모르는 종류의 칸 — ${model}:${path} (${type.instance})`);
  }
}

// 점으로 이은 경로에 값을 놓는다
function put(target, path, value) {
  const names = path.split('.');
  let at = target;
  for (const name of names.slice(0, -1)) {
    if (!at[name]) at[name] = {};
    at = at[name];
  }
  at[names[names.length - 1]] = value;
}

function filled(schema, model, prefix = '') {
  const out = {};
  schema.eachPath((path, type) => {
    if (path === '__v') return;
    put(out, path, valueFor(type, model, prefix ? `${prefix}.${path}` : path));
  });
  return out;
}

/**
 * 통째로 읽힌 사용자 문서 — 조회가 칸을 고르지 않아 인증에 쓰는 칸(User.CREDENTIAL_FIELDS)까지 들어 있다 (저장하지 않는다).
 * 그 칸들은 어느 응답에도 싣지 않는다 — 글이 아닌 칸(날짜)도 있어 응답에서는 이름으로 찾는다 (keysNamed)
 */
function fullPerson(User) {
  const fields = { email: mark('User', 'email'), nickname: mark('User', 'nickname') };
  for (const path of User.CREDENTIAL_FIELDS) fields[path] = valueFor(User.schema.path(path), 'User', path);
  return new User(fields);
}

/** 그 모델의 모든 칸을 채운 문서 (저장하지 않는다) */
function fullDoc(Model) {
  const doc = new Model(filled(Model.schema, Model.modelName));
  doc.__v = 3;
  return doc;
}

/**
 * 붙여 읽는 칸마다 통째로 읽힌 문서가 붙은 작업판.
 * @param {Object} models `{ Workboard, Server, PromptGuide, User, Group }`
 * @param {Object} [options]
 * @param {Array} [options.groupIds] 접근 그룹을 붙여 읽지 않은 꼴(식별자)로 둔다 — 판정을 지나는 길에서 쓴다
 */
function fullBoard({ Workboard, Server, PromptGuide, User, Group }, { groupIds } = {}) {
  const server = fullDoc(Server);
  server.createdBy = fullPerson(User);
  const guide = fullDoc(PromptGuide);
  guide.createdBy = fullPerson(User);
  const board = fullDoc(Workboard);
  board.serverId = server;
  board.promptGuideIds = [guide];
  board.createdBy = fullPerson(User);
  board.allowedGroupIds = groupIds || [new Group({ name: mark('Group', 'name'), description: mark('Group', 'description') })];
  return board;
}

/** 응답으로 나가는 꼴 — JSON 을 한 번 지난 값 */
const sent = (value) => JSON.parse(JSON.stringify(value));

/** 값 안의 경로 — 객체는 점으로, 목록은 `[]` 로 잇는다. 응답으로 나가는 꼴(sent)에서 센다 */
function pathsOf(value, prefix = '') {
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${prefix}[]`];
    return [...new Set(value.flatMap((item) => pathsOf(item, `${prefix}[]`)))];
  }
  if (value !== null && typeof value === 'object') {
    const names = Object.keys(value);
    if (names.length === 0) return [prefix];
    return names.flatMap((name) => pathsOf(value[name], prefix ? `${prefix}.${name}` : name));
  }
  return [prefix];
}

/** 글 안의 표식 — `모델:경로` 의 목록 (같은 것은 한 번) */
function marksIn(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return [...new Set([...text.matchAll(/§([^§]+)§/g)].map((found) => found[1]))].sort();
}

/**
 * 표식 가운데 일반 사용자에게 싣지 않는 칸의 것. 꼴 파일의 "싣지 않는다" 목록에서 만든다 — 테스트마다 따로 적지 않는다.
 *   - 작업판: 맨 위 칸(BOARD_NOT_SHOWN)과 입력 칸의 정의 안쪽(INPUT_FIELD_NOT_SHOWN)
 *   - 붙여 읽는 문서: 서버는 이름, 가이드는 제목 밖의 것 전부
 *   - 만든 사람 · 접근 그룹의 것 전부
 */
function hiddenMarksIn(value) {
  const board = [
    ...Object.keys(SHAPES.BOARD_NOT_SHOWN),
    ...Object.keys(SHAPES.INPUT_FIELD_NOT_SHOWN).map((path) => `additionalInputFields[].${path}`),
  ];
  // 그 칸 자체이거나 그 칸의 안쪽 (경로는 `.` 이나 `[` 로 이어진다)
  const under = (found, path) => found === path || found.startsWith(`${path}.`) || found.startsWith(`${path}[`);
  return marksIn(value).filter((found) => (
    /^(user|group):/i.test(found)
    || (found.startsWith('Server:') && found !== 'Server:name')
    || (found.startsWith('PromptGuide:') && found !== 'PromptGuide:title')
    || board.some((name) => under(found, `Workboard:${name}`))
  ));
}

/**
 * 값 안에서 그 이름의 칸이 나오는 경로. 값의 종류와 무관하게 이름으로 찾는다 — 표식을 넣지 못하는 칸(날짜 · 수)까지 잡는다.
 * 응답으로 나간 꼴(sent · res.body)에서 센다.
 * @param {*} value
 * @param {string[]} names 찾을 칸 이름
 */
function keysNamed(value, names, prefix = '') {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => keysNamed(item, names, `${prefix}[]`)))];
  if (value === null || typeof value !== 'object') return [];
  return Object.keys(value).flatMap((name) => {
    const path = prefix ? `${prefix}.${name}` : name;
    return [...(names.includes(name) ? [path] : []), ...keysNamed(value[name], names, path)];
  });
}

module.exports = {
  mark, fullDoc, fullPerson, fullBoard, sent, pathsOf, marksIn, hiddenMarksIn, keysNamed,
};
