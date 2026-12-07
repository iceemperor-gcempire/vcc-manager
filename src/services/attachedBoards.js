// 다른 문서에 붙여 싣는 작업판 (#1437)
//
// 파이프라인의 단계 · 실행 기록의 단계 · 작업 · 대화 · 저장한 글은 작업판의 식별자를 적어 둔다. 응답에는 그 자리에 판의 표시를
// 붙여 싣는다. 무엇을 붙이는지는 여기 한 곳에서 정한다.
//
//   - 붙이는 판은 **요청한 사용자의 판정**으로 읽는다 — 판정 파일(workboardUse)의 적기 판정이다: 있는가 · 접근할 수 있는가.
//     문서가 누구의 것이든 같다. 내가 만든 기록이어도 지금 접근할 수 없는 판의 표시는 싣지 않는다
//   - 접근할 수 있는 판은 꼴 파일(workboardView)에 적힌 칸으로 싣는다. 꺼진 판 · 서버를 쓸 수 없는 판도 접근할 수 있는 판이다
//     (꺼져 있는지는 화면이 그 칸을 읽어 그린다)
//   - 접근할 수 없는 판은 `{ _id }` 만 싣는다 — 그 문서에 이미 적혀 있던 식별자다. 화면은 이름이 실려 있는지로 알아본다
//   - 없는 판은 null 이다
//   - 판이 적혀 있지 않은 자리(null · 칸이 없다)는 그대로 둔다
//
// 관리자 전용이 아닌 라우트는 판이 적힌 경로를 직접 붙여 읽지 않는다 (`populate`) — 그렇게 읽은 판은 판정을 지나지 않는다.
// 응답을 싣는 줄에서 이 함수를 부르고, 붙일 경로는 그 자리에 글로 적는다 (attachedBoardsGuard.test.js 가 소스를 읽어 적어 둔다).

const { loadWorkboards } = require('./workboardUse');
const { forResponse } = require('../utils/mediaAddress');
const {
  boardLabel, boardStep, boardStepForm,
  BOARD_LABEL_FIELDS, BOARD_STEP_FIELDS, BOARD_STEP_FORM_FIELDS, SERVER_LABEL_FIELDS,
} = require('./workboardView');

// 붙이는 꼴 — 고르는 함수와, 판 · 서버에서 읽을 칸. 서버 문서는 꼴이 서버의 표시를 그릴 때만 붙여 읽는다
const KINDS = {
  // 기록에 붙는 표시 — 작업 · 대화 · 저장한 글 · 실행 기록의 단계
  label: { view: boardLabel, fields: BOARD_LABEL_FIELDS },
  // 파이프라인 목록의 단계
  step: { view: boardStep, fields: BOARD_STEP_FIELDS },
  // 파이프라인 상세의 단계 — 그 판의 입력 폼과 서버의 표시까지
  stepForm: { view: boardStepForm, fields: BOARD_STEP_FORM_FIELDS, serverFields: SERVER_LABEL_FIELDS },
};

const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

// 문서는 응답으로 나갈 꼴로 바꿔 읽는다 (꼴 파일과 같다) — Mongoose 문서는 붙여 읽은 문서 · 안쪽 문서까지 함께 바뀐다.
// 여기서 바꾼 값이 그대로 응답에 실리므로 응답 본문을 만드는 동안으로 친다 (#1419) — 붙여 읽은 미디어 문서(작업의 결과물)의
// 주소가 이때 서명된다. 이 자리를 지난 뒤에는 일반 객체라 `res.json` 이 다시 바꾸지 않는다
const plainOf = (value) => (typeof value.toJSON === 'function' ? forResponse(() => value.toJSON()) : value);

// 경로 끝의 값을 바꾼 사본을 만든다. 길 위의 목록은 원소마다 따라 들어가고, 길 위의 객체는 새로 만든다 (받은 것은 고치지 않는다).
// 길이 끊기면 그 자리에서 멈춘다: 객체가 아닌 값은 받은 그대로 두고, 다음 칸이 없는 문서는 응답으로 나갈 꼴로 돌려준다 —
// 칸이 있는 문서와 없는 문서가 같은 모양(일반 객체)으로 나온다. 길 밖의 칸에 놓인 값은 문서여도 받은 그대로 둔다
function mapAt(node, names, change) {
  if (Array.isArray(node)) return node.map((item) => mapAt(item, names, change));
  if (names.length === 0) return change(node);
  if (node === null || typeof node !== 'object') return node;
  const source = plainOf(node);
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return node;
  const [name, ...rest] = names;
  if (!Object.prototype.hasOwnProperty.call(source, name)) return source;
  return { ...source, [name]: mapAt(source[name], rest, change) };
}

/**
 * 문서에 적힌 작업판의 식별자 자리에, 요청한 사용자가 볼 수 있는 표시를 붙인다.
 * @param {Object|null} user 요청한 사용자 — `{ _id, isAdmin, groupIds }`
 * @param {Object|Array<Object>|null|undefined} docs 문서(들). lean 객체든 Mongoose 문서든 받는다 — 문서는 응답으로 나갈 꼴(toJSON)로 읽는다
 * @param {'label'|'step'|'stepForm'} kind 붙일 꼴
 * @param {string[]} paths 식별자가 적힌 경로 — 점으로 이은 이름 (`'steps.workboardId'`). 부르는 자리에 글로 적는다
 * @returns {Promise<*>} 받은 것과 같은 모양 (하나면 하나 · 목록이면 목록). 경로 끝의 값은 —
 *   접근할 수 있는 판 → 꼴에 적힌 칸 / 접근할 수 없는 판 → `{ _id }` / 없는 판 → null / 적혀 있지 않은 자리 → 그대로
 */
async function attachBoards(user, docs, kind, paths) {
  const rule = Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : null;
  if (!rule) throw new Error(`attachedBoards: 모르는 꼴이다 — ${String(kind)}`);
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((path) => typeof path === 'string' && PATH.test(path))) {
    throw new Error('attachedBoards: 경로는 점으로 이은 이름을 목록으로 넘긴다');
  }
  const routes = paths.map((path) => path.split('.'));

  // 적힌 식별자를 모은다. 길 위의 문서는 이때 응답으로 나갈 꼴로 바뀐다
  const written = [];
  let plain = docs;
  for (const names of routes) {
    plain = mapAt(plain, names, (value) => {
      if (value !== null && value !== undefined) written.push(value);
      return value;
    });
  }

  // 요청한 사용자의 판정으로 한 번에 읽는다. 읽는 칸은 꼴이 싣는 칸이다 (판정에 쓰는 칸은 판정 파일이 더해 읽는다)
  const read = { fields: rule.fields, lean: true };
  if (rule.serverFields) read.serverFields = rule.serverFields;
  const judged = await loadWorkboards(user, written, 'reference', read);

  // 적기 판정이 막는 이유는 둘뿐이다 — 없다 · 접근할 수 없다. 식별자로 읽히지 않는 값은 없는 판과 같다
  const shown = (value) => {
    if (value === null || value === undefined) return value;
    const { id, workboard, block } = judged.of(value);
    if (block === null) return rule.view(workboard);
    if (block === 'no_access') return { _id: id };
    return null;
  };
  return routes.reduce((out, names) => mapAt(out, names, shown), plain);
}

module.exports = { attachBoards, ATTACH_KINDS: Object.keys(KINDS) };
