// "지금 이 작업판을 쓸 수 있는가" — 판정은 이 파일 한 곳에서 한다 (#1431).
//
// 작업판을 쓸 수 있는지는 네 가지로 갈린다: 있는가 · 그 사용자가 접근 그룹에 드는가 · 켜져 있는가 · 연결된 서버가 있고 켜져 있는가.
// 이 조건들이 라우트 · 서비스마다 따로 적혀 있어서, 자리마다 하나씩 빠져 있었다 (글 작업판은 꺼져 있어도 실행됐고,
// 이미지 쪽은 서버가 꺼져 있어도 실행됐다). 그래서 **무엇을 보는지는 쓰임이 정하고, 쓰임마다 보는 것은 아래 표 하나에 둔다.**
//
// 판정에 쓰는 문서는 이 파일이 읽는다. 밖에서 읽은 문서를 받아 판정하지 않는다 — 판정에 필요한 칸(활성 · 접근 그룹 ·
// 서버의 활성)을 빼고 읽은 문서는 오류 없이 "그룹 없음" · "켜져 있음"으로 읽힌다. 프로젝트의 작업판 목록이 접근 그룹을
// 빼고 읽어 일반 사용자에게 늘 빈 목록을 주고 있었다.
//
// 사용자는 `{ _id, isAdmin, groupIds }` 만 있으면 된다 (문서든 lean 이든). 그래서 나중에 다시 확인해야 하는 자리
// (대기열에서 꺼낸 뒤 · 재시도)가 그때의 사용자를 읽어 같은 함수를 부를 수 있다.

const Workboard = require('../models/Workboard');
const { userHasWorkboardAccess, buildWorkboardAccessFilter } = require('../middleware/auth');

// 쓰임마다 보는 것. 보는 순서는 어느 쓰임이든 같다: 있음 → 접근 → 활성 → 서버.
// 접근을 활성보다 먼저 본다 — 접근할 수 없는 사람에게 그 판이 켜져 있는지를 알려 주지 않는다.
const USES = {
  // 이미 걸어 둔 판을 알아본다 (프로젝트에 붙인 판 · 정의에 적힌 단계). 꺼진 판도 "비활성"으로 보여야 뗄 수 있다
  reference: { active: false, server: false },
  // 판을 연다 — 정의 · 선택 목록 · 즐겨찾기 · 새로 걸기. 꺼진 판은 관리자에게도 열리지 않는다 (관리 화면은 따로 있다)
  open: { active: true, server: false },
  // 실행한다 — 판이 켜져 있고, 연결된 서버가 있고 켜져 있어야 한다. 출력 종류와 무관하게 같다
  run: { active: true, server: true },
};

// 막힌 이유 — 값은 이 여섯뿐이다
const BLOCK_TEXT = {
  missing: '작업판이 삭제됨',
  no_access: '작업판 접근 권한 없음',
  inactive: '작업판이 비활성',
  server_missing: '작업판에 연결된 서버가 없음',
  server_inactive: '작업판의 서버가 비활성',
  other_server: '그 서버의 작업판이 아님',
};

// 응답으로 바꿀 때의 기본값. 라우트가 예전부터 쓰던 문구가 있으면 그 자리에서 덮어쓴다 (refusalOf 의 둘째 인자)
const BLOCK_HTTP = {
  missing: { status: 404, message: '작업판을 찾을 수 없습니다.' },
  no_access: { status: 403, message: '이 작업판에 접근할 권한이 없습니다.' },
  inactive: { status: 403, message: '비활성 작업판입니다.' },
  server_missing: { status: 400, message: '작업판에 연결된 서버를 쓸 수 없습니다.' },
  server_inactive: { status: 400, message: '작업판에 연결된 서버를 쓸 수 없습니다.' },
  other_server: { status: 400, message: '이 서버의 작업판이 아닙니다.' },
};

const OBJECT_ID = /^[a-f0-9]{24}$/i;
// 식별자는 글 · ObjectId · 문서(`_id` 를 가진 것)로만 받는다. 목록은 원소가 하나여도 식별자가 아니다 — 글로 바꾸면 그 원소와 같아 보인다
const idOf = (value) => {
  if (Array.isArray(value)) return '';
  return String(value && typeof value === 'object' && value._id ? value._id : value);
};
const isId = (value) => value != null && OBJECT_ID.test(idOf(value));

function ruleOf(use) {
  const rule = Object.prototype.hasOwnProperty.call(USES, use) ? USES[use] : null;
  if (!rule) throw new Error(`workboardUse: 모르는 쓰임이다 — ${String(use)}`);
  return rule;
}

// 판과 서버의 상태 — 누가 보든 같다.
// 꺼져 있는가는 false 만 본다: 칸이 없는 옛 문서는 스키마 기본값대로 켜져 있는 것이다 (목록 조건도 같은 뜻으로 적는다)
function stateBlock(workboard, rule) {
  if (rule.active && workboard.isActive === false) return 'inactive';
  if (rule.server) {
    const server = workboard.serverId;
    if (!server) return 'server_missing';
    // 서버 문서를 붙여 읽는 것은 이 파일의 일이다. 식별자만 든 문서가 여기까지 오면 통과시키지 않는다
    if (typeof server !== 'object' || server._bsontype) {
      throw new Error('workboardUse: 서버 문서를 붙이지 않은 작업판은 실행 판정을 할 수 없다');
    }
    if (server.isActive === false) return 'server_inactive';
  }
  return null;
}

function blockOf(user, workboard, rule, onServer) {
  if (!workboard) return 'missing';
  if (!userHasWorkboardAccess(user, workboard)) return 'no_access';
  const state = stateBlock(workboard, rule);
  if (state) return state;
  if (onServer !== undefined && idOf(workboard.serverId) !== idOf(onServer)) return 'other_server';
  return null;
}

// 판정에 쓰는 칸은 호출하는 쪽이 고른 칸과 무관하게 늘 읽는다
const JUDGED_FIELDS = ['isActive', 'allowedGroupIds', 'serverId'];

function withFields(fields, required) {
  const asked = String(fields || '').split(/\s+/).filter(Boolean);
  if (asked.length === 0) return undefined; // 전부 읽는다
  if (asked.some((name) => name.startsWith('-'))) {
    // 빼는 꼴로 고른 경우 — 판정에 쓰는 칸을 빼지 않았는지만 본다
    const dropped = asked.filter((name) => required.includes(name.slice(1)));
    if (dropped.length > 0) throw new Error(`workboardUse: 판정에 쓰는 칸은 뺄 수 없다 — ${dropped.join(' ')}`);
    return asked.join(' ');
  }
  return [...new Set([...asked, ...required])].join(' ');
}

/**
 * 읽는 방법.
 * @typedef {Object} ReadOptions
 * @property {string} [fields] 작업판에서 읽을 칸 (Mongoose select 글). 판정에 쓰는 칸은 알아서 더한다
 * @property {string} [serverFields] 서버에서 읽을 칸. 실행 판정이면 활성 칸을 알아서 더한다. 안 주면 — 실행은 서버 문서를 통째로
 *   (실행하는 쪽이 주소 · 키를 읽는다), 그 밖의 쓰임은 서버를 붙이지 않는다
 * @property {boolean} [lean]
 *
 * 서버 말고 더 붙일 것(만든 사람 · 지침 문서 등)은 받지 않는다 — 돌려받은 문서에 호출하는 쪽이 경로를 적어 붙인다.
 * 붙이는 경로가 변수로 넘어오면 소스 검사가 무엇을 붙이는지 읽지 못한다.
 */
const READ_OPTIONS = ['fields', 'serverFields', 'lean', 'onServer'];

// 모르는 이름은 조용히 넘기지 않는다 — 서버 칸을 고르는 이름을 잘못 적으면 서버 문서가 통째로 붙는다
function checkedOptions(options) {
  const unknown = Object.keys(options || {}).filter((name) => !READ_OPTIONS.includes(name));
  if (unknown.length > 0) throw new Error(`workboardUse: 모르는 읽기 옵션이다 — ${unknown.join(' ')}`);
  return options || {};
}

function applyRead(query, rule, { fields, serverFields, lean } = {}) {
  const select = withFields(fields, JUDGED_FIELDS);
  let q = select ? query.select(select) : query;
  if (rule.server) {
    const serverSelect = withFields(serverFields, ['isActive']);
    q = serverSelect ? q.populate('serverId', serverSelect) : q.populate('serverId');
  } else if (serverFields) {
    q = q.populate('serverId', serverFields);
  }
  return lean ? q.lean() : q;
}

/**
 * 작업판 하나를 읽어 판정한다.
 * @param {Object|null} user 요청한(또는 실행 주인인) 사용자 — `{ _id, isAdmin, groupIds }`
 * @param {*} id 작업판 식별자. 꼴이 틀리면 없는 것으로 읽는다
 * @param {'reference'|'open'|'run'} use
 * @param {ReadOptions & { onServer?: * }} [options] onServer 를 주면 그 서버에 연결된 판이어야 한다
 * @returns {Promise<{ workboard: Object|null, block: string|null }>} block 이 null 이면 쓸 수 있다. 막혔어도 workboard 는
 *   읽힌 대로 돌려준다 (이름을 넣어 알리는 자리가 있다) — **block 을 보지 않고 workboard 를 쓰지 않는다**
 */
async function loadWorkboard(user, id, use, options) {
  const rule = ruleOf(use);
  const read = checkedOptions(options);
  if (!isId(id)) return { workboard: null, block: 'missing' };
  const workboard = await applyRead(Workboard.findById(idOf(id)), rule, read);
  return { workboard: workboard || null, block: blockOf(user, workboard, rule, read.onServer) };
}

/**
 * 작업판 여럿을 읽어 판정한다.
 * @returns {Promise<{ of: (id: *) => { workboard: Object|null, block: string|null }, all: Array<{ id: string, workboard: Object|null, block: string|null }> }>}
 *   of(id) — 그 식별자의 판정. 식별자는 받은 꼴 그대로(글 · ObjectId · 문서) 넘긴다 — 열쇠를 호출하는 쪽이 글로 바꿔 찾지 않는다.
 *            묻지 않은 식별자 · 꼴이 틀린 식별자는 없는 판이다.
 *   all    — 물은 식별자마다 한 줄 (물은 순서, 같은 것은 한 번. 없는 것 · 꼴이 틀린 것도 싣는다)
 */
async function loadWorkboards(user, ids, use, options) {
  const rule = ruleOf(use);
  const read = checkedOptions(options);
  const asked = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => id != null).map(idOf))];
  const readable = asked.filter((id) => OBJECT_ID.test(id));
  const found = readable.length > 0
    ? await applyRead(Workboard.find({ _id: { $in: readable } }), rule, read)
    : [];
  const byId = new Map(found.map((workboard) => [String(workboard._id), workboard]));
  const judged = new Map(asked.map((id) => {
    const workboard = byId.get(id) || null;
    return [id, { workboard, block: blockOf(user, workboard, rule, read.onServer) }];
  }));
  return {
    of: (id) => (id == null ? null : judged.get(idOf(id))) || { workboard: null, block: 'missing' },
    all: [...judged.entries()].map(([id, entry]) => ({ id, ...entry })),
  };
}

/**
 * 대기열에 넣기 직전 — 판과 서버의 상태만 본다 (실행의 상태 부분). 여기에는 사용자 문서가 없다: 접근은 넣는 쪽이
 * 판정하고 온다. 서버 문서를 통째로 붙여 돌려준다.
 * @returns {Promise<{ workboard: Object|null, block: string|null }>}
 */
async function loadWorkboardForQueue(id) {
  const rule = USES.run;
  if (!isId(id)) return { workboard: null, block: 'missing' };
  const workboard = await applyRead(Workboard.findById(idOf(id)), rule);
  return { workboard: workboard || null, block: workboard ? stateBlock(workboard, rule) : 'missing' };
}

/**
 * 이미 판정해 받은 실행용 문서를 쓰기 직전에 상태만 다시 본다 (글 모델을 부르는 자리 — 이미지 쪽의 대기열 입구에 해당한다).
 * loadWorkboard(…, 'run') · loadWorkboardForQueue 가 돌려준 문서만 넘긴다.
 * @returns {string|null}
 */
function runStateBlock(workboard) {
  return workboard ? stateBlock(workboard, USES.run) : 'missing';
}

/**
 * 열 수 있는 작업판의 조회 조건 — loadWorkboard(…, 'open') 과 같은 판정을 조회로 적은 것이다 (둘이 같은지는 테스트가 견준다).
 * @returns {Object} Mongoose 조건
 */
function openableWorkboardFilter(user) {
  return { isActive: { $ne: false }, ...buildWorkboardAccessFilter(user) };
}

/**
 * 작업판 목록의 조회 조건. 꺼진 판까지 싣는 목록은 관리자의 것이다 — includeInactive 는 inactiveIncluded 가 돌려준 값만 넘긴다.
 */
function listedWorkboardFilter(user, includeInactive) {
  return includeInactive === true ? { ...buildWorkboardAccessFilter(user) } : openableWorkboardFilter(user);
}

/**
 * 그 서버에 이 사용자가 열 수 있는 작업판이 하나라도 있는가 — 서버에 딸린 정보(동기화 상태 등)를 볼 수 있는 조건이다.
 * 일반 사용자는 작업판을 통해서만 서버에 닿는다. 관리자는 늘 된다.
 */
async function hasOpenableWorkboardOn(user, serverId) {
  if (!user) return false;
  if (user.isAdmin) return true;
  if (!isId(serverId)) return false;
  const found = await Workboard.exists({ serverId: idOf(serverId), ...openableWorkboardFilter(user) });
  return !!found;
}

/**
 * 목록에 꺼진 것까지 싣겠다는 요청 값을 읽는다. 넓히는 것은 관리자만 된다.
 * @param {*} raw 요청의 includeInactive 값
 * @returns {boolean|null} 싣는다 / 싣지 않는다 / null — 관리자가 아닌데 넓히려 했다 (403 으로 답한다)
 */
function inactiveIncluded(user, raw) {
  const wanted = raw === true || raw === 'true';
  if (!wanted) return false;
  return user && user.isAdmin ? true : null;
}

/** inactiveIncluded 가 null 을 돌려줬을 때의 답 — 목록 라우트들이 같이 쓴다 */
const INACTIVE_LIST_REFUSAL = Object.freeze({ status: 403, message: '비활성 항목을 포함한 목록은 관리자만 조회할 수 있습니다.' });

/**
 * 막힌 이유를 응답으로 바꾼다.
 * @param {string} block
 * @param {Object<string, { status?: number, message?: string }>} [overrides] 그 라우트가 예전부터 쓰던 상태 코드 · 문구
 * @returns {{ status: number, message: string }}
 */
function refusalOf(block, overrides = {}) {
  const base = Object.prototype.hasOwnProperty.call(BLOCK_HTTP, block) ? BLOCK_HTTP[block] : null;
  if (!base) throw new Error(`workboardUse: 모르는 이유다 — ${String(block)}`);
  const own = Object.prototype.hasOwnProperty.call(overrides, block) ? overrides[block] : {};
  return { status: own.status || base.status, message: own.message || base.message };
}

/** 막힌 이유를 한 줄 글로 (실행 기록 · 단계 오류에 남기는 말) */
function describeBlock(block) {
  return Object.prototype.hasOwnProperty.call(BLOCK_TEXT, block) ? BLOCK_TEXT[block] : String(block);
}

module.exports = {
  loadWorkboard,
  loadWorkboards,
  loadWorkboardForQueue,
  runStateBlock,
  openableWorkboardFilter,
  listedWorkboardFilter,
  hasOpenableWorkboardOn,
  inactiveIncluded,
  INACTIVE_LIST_REFUSAL,
  refusalOf,
  describeBlock,
  BLOCK_REASONS: Object.keys(BLOCK_TEXT),
};
