// "지금 이 작업판을 쓸 수 있는가" — 판정은 이 파일 한 곳에서 한다 (#1431).
//
// 작업판을 쓸 수 있는지는 네 가지로 갈린다: 있는가 · 그 사용자가 접근 그룹에 드는가 · 켜져 있는가 · 연결된 서버가 있고 켜져 있는가.
// 이 조건들을 라우트 · 서비스마다 따로 적으면 자리마다 보는 것이 달라진다. 그래서 **무엇을 보는지는 쓰임이 정하고,
// 쓰임마다 보는 것은 아래 표 하나에 둔다.**
//
// 이 파일이 기대는 것은 둘이다.
//  1. 판정에 쓰는 문서는 이 파일이 읽는다. 밖에서 읽은 문서를 받아 판정하는 함수를 두지 않는다 — 판정에 필요한 칸(활성 ·
//     접근 그룹 · 서버의 활성)이 빠진 문서는 오류 없이 "켜져 있음" · "그룹 없음"으로 읽힌다. 그래서 읽을 칸은 이름을 나열한
//     꼴로만 받고, 판정에 쓰는 칸은 늘 더해 읽는다. 식별자 자리에 문서를 건네면 그 `_id` 만 읽고 문서는 다시 읽는다.
//     판정된 문서 그 자체를 받는 함수는 하나뿐이고(wasJudgedRunnable) 판정하지 않는다 — 이 파일이 실행 판정으로 읽어
//     통과시킨 바로 그 문서인지만 알아본다.
//     **접근할 수 없는 판의 문서는 이 파일 밖으로 내보내지 않는다** — 막힌 이유(`no_access`)만 돌려준다. 이름 · 설명 · 입력 칸처럼
//     판의 내용이 응답 · 거절 문구 · 실행 기록에 섞여 나갈 길을 여기서 끊는다 (#1437). 그 밖의 이유로 막힌 판(꺼져 있다 ·
//     서버를 쓸 수 없다)은 접근할 수 있는 판이라 읽힌 대로 돌려준다 — 꺼진 판을 "비활성"으로 그려 떼게 하는 자리가 있다
//  2. 식별자는 이 파일이 한 가지 꼴로 읽는다 (idOf). 같은 식별자를 적는 꼴은 여럿이고(대문자 · 문서 · 목록) 조회와 저장은
//     그것들을 저마다의 방식으로 읽는다 — 판정이 읽은 것과 저장되는 것이 달라지지 않게, **판의 식별자를 저장하거나 다음
//     자리로 넘길 때는 받은 값이 아니라 판정이 돌려준 값(문서의 `_id` · 결과의 `id`)을 쓴다.** 읽을 때 받은 값이 가진
//     변환 코드(`toString` 등)를 부르지 않는다 — ObjectId 만 드라이버의 16진 표기로 읽는다
//
// **다루는 값의 범위.** 이 파일에 들어오는 값은 두 가지다: 요청에서 온 값(JSON 으로 풀린 글 · 수 · 목록 · 객체)과, 스키마를 거쳐
// 저장된 문서를 Mongoose · 드라이버가 읽어 준 값(문서 · lean 객체 · ObjectId). 위의 둘과 아래의 설명은 이 범위에서 성립한다.
// 스키마를 거친 쓰기(모델 저장 · 조건으로 고치기 · 복원)가 남기는 꼴은 이렇다: 활성 칸은 불리언이거나 `null`, 접근 그룹은
// 목록이거나 `null`, 서버 칸은 식별자이거나 `null` 이거나 없다 (글 · 수는 캐스팅이 스키마의 꼴로 바꾸고, 바꿀 수 없는 값은
// 저장되지 않는다). `null` 은 캐스팅을 그대로 지난다 — 요청 본문 검사는 받지 않는 값이지만 저장돼 있을 수는 있다.
// **`null` 은 칸이 없는 것과 같게 읽는다**: 활성 칸이 `null` 이면 꺼진 것이 아니고(꺼진 것은 `false` 뿐이다), 접근 그룹이
// `null` 이면 그룹이 없는 것이고, 서버 칸이 `null` 이면 서버가 없는 것이다. 판정과 목록 조건은 이 꼴들을 같은 뜻으로 읽는다.
// 범위 밖: 서버 코드가 따로 만들어 낸 값(읽을 때마다 다른 값을 주는 속성, 메서드를 바꿔 단 ObjectId)과, 스키마를 거치지 않고
// DB 에 직접 써 넣은 꼴(불리언도 `null` 도 아닌 활성 칸 · 식별자가 아닌 서버 칸 등). 그런 꼴이 저장돼 있다면 lean 으로 읽을 때와
// 문서로 읽을 때의 판정이 다를 수 있다 (문서로 읽으면 Mongoose 가 스키마의 꼴로 바꿔 준다)
//
// 사용자는 `{ _id, isAdmin, groupIds }` 만 있으면 된다 (문서든 lean 이든).
//
// **요청 밖의 판정 (#1452).** 요청에서는 인증이 요청마다 계정을 읽어 `req.user` 를 만든다. 요청이 없는 자리 — 대기열에서 꺼낸 작업 ·
// 도는 실행의 단계 — 와, 저장된 주인의 이름으로 새 작업을 만드는 재시도에는 그 값이 없다. 그런 자리는 사용자 값을 넘기지 않고
// **저장된 주인의 식별자**를 넘긴다 (loadWorkboardForOwner): 이 파일이 그 주인을 부를 때마다 지금 읽어 판정한다. 앞서 읽어 둔
// 사용자 값으로 판정할 길을 두지 않는다 — 판정한 뒤에 그룹에서 빠진 사람이 옛 값으로 통과하지 않는다. 지금 요청을 낼 수 없는 계정
// (없다 · 꺼져 있다 · 승인되지 않았다)은 주인으로 읽히지 않는다.

const mongoose = require('mongoose');
const Workboard = require('../models/Workboard');
const User = require('../models/User');
const { userHasWorkboardAccess, buildWorkboardAccessFilter, accountCanAct } = require('../middleware/auth');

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

// 글은 그대로, ObjectId(드라이버 · Mongoose 가 만든 값)는 16진 표기로 읽는다. 그 밖의 값은 글로 바꿔 보지 않는다 —
// 값이 가진 toString 을 부르지 않는다. ObjectId 처럼 보이게 꾸민 객체(`_bsontype` 을 적은 객체 등)도 ObjectId 가 아니다
// (`_id` 가 글인 객체는 무엇이 더 적혀 있든 문서 꼴로 읽는다 — 그 글이 식별자 꼴일 때만 식별자다. idOf)
const textOf = (value) => {
  if (typeof value === 'string') return value;
  return value instanceof mongoose.Types.ObjectId ? value.toHexString() : null;
};

/**
 * 식별자를 읽는다 — 이 파일에서 식별자를 읽는 곳은 여기 하나다.
 * 받는 꼴은 글 · ObjectId · 문서(`_id` 가 글이나 ObjectId 인 것)다. 요청에서 온 그 밖의 값은 — 목록(원소가 하나여도), 글로 바꾸면
 * 식별자처럼 보이는 객체도 — 식별자가 아니다.
 * @returns {string|null} 소문자 16진 24자, 식별자로 읽히지 않으면 null. 같은 식별자는 어떤 꼴로 적혀 있어도 같은 글이 된다
 */
function idOf(value) {
  if (value == null) return null;
  const text = textOf(typeof value === 'object' && value._id != null ? value._id : value);
  return text !== null && OBJECT_ID.test(text) ? text.toLowerCase() : null;
}

function ruleOf(use) {
  const rule = Object.prototype.hasOwnProperty.call(USES, use) ? USES[use] : null;
  if (!rule) throw new Error(`workboardUse: 모르는 쓰임이다 — ${String(use)}`);
  return rule;
}

// 판과 서버의 상태 — 누가 보든 같다.
// 꺼져 있는가는 false 만 본다: 칸이 없는 옛 문서는 스키마 기본값대로 켜져 있는 것이고, `null` 도 꺼진 것이 아니다
// (목록 조건도 같은 뜻으로 적는다)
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
  if (onServer !== undefined) {
    // 식별자로 읽히지 않는 값 · 서버가 없는 판은 어느 서버의 판도 아니다
    const wanted = idOf(onServer);
    if (!wanted || idOf(workboard.serverId) !== wanted) return 'other_server';
  }
  return null;
}

// 이 파일이 실행 판정(접근 · 활성 · 서버)으로 읽어 막히지 않은 문서들 — 문서 객체 그 자체를 적어 둔다
// (옮겨 담은 사본은 그 문서가 아니다). 적어 두는 것은 그 문서를 읽은 때의 판정이다: 누구의 판정이었는지는 적지 않고,
// 판정한 뒤에 문서의 칸을 고쳐도 따라가지 않는다 — 판정한 문서를 다른 사용자의 실행에 넘기거나 고쳐 쓰지 않는다
const RUNNABLE = new WeakSet();

// 사용자를 받아 판정한 결과를 돌려주기 전에 지난다 — 그 문서의 마지막 판정이 "실행할 수 있다"일 때만 적어 둔다.
// 접근할 수 없는 판은 문서를 내주지 않는다: 읽은 문서는 여기서 버려지고, 부르는 쪽은 이유만 받는다
function judgedResult(workboard, block, rule) {
  if (workboard) {
    if (block === null && rule === USES.run) RUNNABLE.add(workboard);
    else RUNNABLE.delete(workboard);
  }
  return { workboard: block === 'no_access' ? null : (workboard || null), block };
}

// 판정에 쓰는 칸은 호출하는 쪽이 고른 칸과 무관하게 늘 읽는다
const JUDGED_FIELDS = ['isActive', 'allowedGroupIds', 'serverId'];

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.]*$/;

// 읽을 칸은 이름을 빈칸 하나로 나열한 글로만 받는다 (`'name outputFormat'`). 그 밖의 꼴 — 빼는 꼴(`-name`) · 빈 글 · 객체 —
// 은 받지 않는다: 어떤 칸이 읽히는지를 이 파일이 정할 수 없게 되고, 빠진 판정 칸은 오류 없이 통과로 읽힌다
function namesOf(option, value) {
  if (value === undefined) return null; // 고르지 않았다
  const names = typeof value === 'string' ? value.split(' ') : [];
  if (names.length === 0 || !names.every((name) => FIELD_NAME.test(name))) {
    throw new Error(`workboardUse: ${option} 는 읽을 칸의 이름을 빈칸 하나로 나열한 글이어야 한다`);
  }
  return names;
}

const selectOf = (names, required) => [...new Set([...names, ...required])].join(' ');

/**
 * 읽는 방법.
 * @typedef {Object} ReadOptions
 * @property {string} [fields] 작업판에서 읽을 칸 — 이름을 빈칸 하나로 나열한 글. 판정에 쓰는 칸은 알아서 더한다. 안 주면 통째로
 * @property {string} [serverFields] 서버에서 읽을 칸 — 같은 꼴. 실행 판정이면 활성 칸을 알아서 더한다. 안 주면 — 실행은 서버
 *   문서를 통째로 (실행하는 쪽이 주소 · 키를 읽는다), 그 밖의 쓰임은 서버를 붙이지 않는다
 * @property {boolean} [lean]
 *
 * 서버 말고 더 붙일 것(만든 사람 · 지침 문서 등)은 받지 않는다 — 돌려받은 문서에 호출하는 쪽이 경로를 적어 붙인다.
 * 붙이는 경로가 변수로 넘어오면 소스 검사가 무엇을 붙이는지 읽지 못한다.
 */
const READ_OPTIONS = ['fields', 'serverFields', 'lean', 'onServer'];

// 읽기 옵션을 확인해 정해 둔 꼴로 바꾼다. 식별자를 보기 전에 부른다 — 틀린 옵션은 읽을 것이 없는 호출에서도 드러난다.
// 모르는 이름은 조용히 넘기지 않는다: 서버 칸을 고르는 이름을 잘못 적으면 서버 문서가 통째로 붙는다
function checkedOptions(options) {
  const given = options === undefined ? {} : options;
  if (given === null || typeof given !== 'object' || Array.isArray(given)) {
    throw new Error('workboardUse: 읽기 옵션은 객체로 넘긴다');
  }
  const unknown = Object.keys(given).filter((name) => !READ_OPTIONS.includes(name));
  if (unknown.length > 0) throw new Error(`workboardUse: 모르는 읽기 옵션이다 — ${unknown.join(' ')}`);
  if (given.lean !== undefined && typeof given.lean !== 'boolean') {
    throw new Error('workboardUse: lean 은 참 · 거짓으로 넘긴다');
  }
  return {
    fields: namesOf('fields', given.fields),
    serverFields: namesOf('serverFields', given.serverFields),
    lean: given.lean === true,
    onServer: given.onServer,
  };
}

const NO_OPTIONS = checkedOptions();

// read 는 checkedOptions 가 돌려준 값이다
function applyRead(query, rule, read) {
  let q = read.fields ? query.select(selectOf(read.fields, JUDGED_FIELDS)) : query;
  if (rule.server) {
    q = read.serverFields ? q.populate('serverId', selectOf(read.serverFields, ['isActive'])) : q.populate('serverId');
  } else if (read.serverFields) {
    q = q.populate('serverId', selectOf(read.serverFields, []));
  }
  return read.lean ? q.lean() : q;
}

/**
 * 작업판 하나를 읽어 판정한다.
 * @param {Object|null} user 요청한(또는 실행 주인인) 사용자 — `{ _id, isAdmin, groupIds }`
 * @param {*} id 작업판 식별자. 꼴이 틀리면 없는 것으로 읽는다
 * @param {'reference'|'open'|'run'} use
 * @param {ReadOptions & { onServer?: * }} [options] onServer 를 주면 그 서버에 연결된 판이어야 한다
 * @returns {Promise<{ workboard: Object|null, block: string|null }>} block 이 null 이면 쓸 수 있다.
 *   workboard 는 없는 판과 **접근할 수 없는 판**이면 null 이다 — 둘은 block 으로 가른다 (문서가 있고 없고로 가르지 않는다).
 *   그 밖의 이유로 막힌 판은 읽힌 대로 돌려준다 — **block 을 보지 않고 workboard 를 쓰지 않는다**
 */
async function loadWorkboard(user, id, use, options) {
  const rule = ruleOf(use);
  const read = checkedOptions(options);
  const key = idOf(id);
  if (!key) return { workboard: null, block: 'missing' };
  const workboard = await applyRead(Workboard.findById(key), rule, read);
  return judgedResult(workboard, blockOf(user, workboard, rule, read.onServer), rule);
}

/**
 * 작업판 여럿을 읽어 판정한다.
 * @param {Array<*>} ids 식별자들 — 받은 꼴 그대로(글 · ObjectId · 문서) 넘긴다
 * @returns {Promise<{ of: (id: *) => { id: string|null, workboard: Object|null, block: string|null }, all: Array<{ id: string, workboard: Object|null, block: string|null }> }>}
 *   of(id) — 그 식별자의 판정. 받은 꼴 그대로 넘긴다 — 열쇠를 호출하는 쪽이 글로 바꿔 찾지 않는다.
 *            `id` 는 판정이 읽은 식별자다 (idOf 의 꼴). 식별자로 읽히지 않는 값 · 묻지 않은 식별자는 `id` 가 null 인 없는 판이다.
 *            **요청이 고른 판을 저장할 때는 이 `id`(또는 문서의 `_id`)를 저장한다 — 요청이 보낸 값을 저장하지 않는다**
 *   all    — 물은 식별자마다 한 줄 (물은 순서, 같은 것은 한 번. 읽었는데 없는 것도 싣는다). 식별자로 읽히지 않는 값은 줄이 없다
 *   접근할 수 없는 판은 여기서도 workboard 가 null 이다 (`id` 와 `block` 은 그대로 있다) — 없는 판과는 block 으로 가른다
 */
async function loadWorkboards(user, ids, use, options) {
  const rule = ruleOf(use);
  const read = checkedOptions(options);
  const asked = [...new Set((Array.isArray(ids) ? ids : []).map(idOf).filter(Boolean))];
  const found = asked.length > 0
    ? await applyRead(Workboard.find({ _id: { $in: asked } }), rule, read)
    : [];
  const byId = new Map();
  for (const workboard of found) {
    const key = idOf(workboard);
    // 읽혀 온 문서는 모두 물은 식별자의 것이어야 한다. 어느 열쇠에도 붙지 않는 문서를 흘려보내면, 있는 판이 "없는 판"으로
    // 읽혀 판정을 지나지 않는다
    if (!key || !asked.includes(key)) throw new Error('workboardUse: 물은 식별자에 붙지 않는 작업판이 읽혔다');
    byId.set(key, workboard);
  }
  const judged = new Map(asked.map((id) => {
    const workboard = byId.get(id) || null;
    return [id, { id, ...judgedResult(workboard, blockOf(user, workboard, rule, read.onServer), rule) }];
  }));
  return {
    of: (id) => judged.get(idOf(id)) || { id: null, workboard: null, block: 'missing' },
    all: [...judged.values()],
  };
}

// 저장된 주인을 지금 읽는다 — 판정에 쓰는 세 칸만 든 값으로 돌려준다. 문서로 읽는다 (lean 이 아니다): 계정 상태 칸이 없는
// 옛 문서에는 스키마의 기본값이 채워져, 요청의 인증이 읽는 값과 같아진다. 지금 요청을 낼 수 없는 계정은 주인이 아니다
async function ownerNow(ownerId) {
  if (!ownerId) return null;
  const user = await User.findById(ownerId).select('_id isAdmin groupIds isActive approvalStatus');
  if (!accountCanAct(user)) return null;
  return { _id: user._id, isAdmin: !!user.isAdmin, groupIds: [...(user.groupIds || [])] };
}

/**
 * 저장된 주인의 이름으로 쓰는 자리의 판정 (#1452) — 재시도 · 대기열에서 꺼낸 작업 · 도는 실행의 단계.
 * 사용자 값을 받지 않는다: 주인의 식별자를 받아 **부를 때마다** 그 주인을 읽고, loadWorkboard 와 같은 판정을 한다.
 * @param {*} ownerId 저장된 문서의 주인 칸 (작업 · 실행 기록의 `userId`)
 * @param {*} id 작업판 식별자
 * @param {'reference'|'open'|'run'} use
 * @param {ReadOptions & { onServer?: * }} [options]
 * @returns {Promise<{ workboard: Object|null, block: string|null, owner: { _id, isAdmin: boolean, groupIds: Array }|null }>}
 *   owner 는 판정에 쓴 바로 그 값이다 — 같은 자리에서 주인의 다른 범위(프로젝트 · 작업 절차 · 문서)를 볼 때 이 값을 쓴다.
 *   지금 요청을 낼 수 없는 계정이면 owner 는 null 이고, 판을 읽지 않고 `no_access` 로 답한다
 */
async function loadWorkboardForOwner(ownerId, id, use, options) {
  // 쓰임과 읽기 옵션은 주인을 읽기 전에 본다 — 틀린 호출은 주인이 없는 자리에서도 드러난다
  ruleOf(use);
  checkedOptions(options);
  const owner = await ownerNow(ownerId);
  if (!owner) return { workboard: null, block: 'no_access', owner: null };
  const judged = await loadWorkboard(owner, id, use, options);
  return { workboard: judged.workboard, block: judged.block, owner };
}

/**
 * 대기열에 넣기 직전 — 판과 서버의 상태만 본다 (실행의 상태 부분). 여기에는 사용자 문서가 없어 접근 그룹은 보지 않는다:
 * 접근 판정은 넣는 쪽의 일이다. 서버 문서를 통째로 붙여 돌려준다. 넣는 쪽은 돌려받은 문서의 `_id` 를 작업에 적는다.
 * @returns {Promise<{ workboard: Object|null, block: string|null }>}
 */
async function loadWorkboardForQueue(id) {
  const rule = USES.run;
  const key = idOf(id);
  if (!key) return { workboard: null, block: 'missing' };
  const workboard = await applyRead(Workboard.findById(key), rule, NO_OPTIONS);
  // 접근을 보지 않은 읽기다 — 실행 판정을 통과한 문서로 적어 두지 않는다
  return { workboard: workboard || null, block: workboard ? stateBlock(workboard, rule) : 'missing' };
}

/**
 * 이 파일이 실행 판정으로 읽어 통과시킨 바로 그 문서인가 — 실행하는 자리(글 모델을 부르는 함수)가 받은 문서를 쓰기 전에 본다.
 * 문서를 판정하지 않는다: 다른 데서 읽은 문서 · 옮겨 담은 사본 · 실행이 아닌 쓰임으로 읽은 문서 · 막힌 문서는 내용이 어떻든 아니다.
 * 알아보는 것은 그 문서의 마지막 판정이고, 문서 객체 그 자체로 알아본다 (하나를 읽는 판정이든 여럿을 읽는 판정이든 같다).
 * @returns {boolean}
 */
function wasJudgedRunnable(workboard) {
  return RUNNABLE.has(workboard);
}

/**
 * 열 수 있는 작업판의 조회 조건 — loadWorkboard(…, 'open') 과 같은 판정을 조회로 적은 것이다 (둘이 같은지는 테스트가 견준다).
 * @returns {Object} Mongoose 조건
 */
function openableWorkboardFilter(user) {
  return { isActive: { $ne: false }, ...buildWorkboardAccessFilter(user) };
}

/**
 * 작업판 목록의 조회 조건. 꺼진 판까지 싣는 목록은 관리자의 것이다 — 누가 청했는지는 여기서 다시 본다
 * (관리자가 아니면 includeInactive 가 무엇이든 열 수 있는 판만 싣는다).
 */
function listedWorkboardFilter(user, includeInactive) {
  const widened = includeInactive === true && !!(user && user.isAdmin);
  return widened ? { ...buildWorkboardAccessFilter(user) } : openableWorkboardFilter(user);
}

/**
 * 그 서버에 이 사용자가 열 수 있는 작업판이 하나라도 있는가 — 서버에 딸린 정보(동기화 상태 등)를 볼 수 있는 조건이다.
 * 일반 사용자는 작업판을 통해서만 서버에 닿는다. 관리자는 늘 된다.
 */
async function hasOpenableWorkboardOn(user, serverId) {
  if (!user) return false;
  if (user.isAdmin) return true;
  const key = idOf(serverId);
  if (!key) return false;
  const found = await Workboard.exists({ serverId: key, ...openableWorkboardFilter(user) });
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
  loadWorkboardForOwner,
  loadWorkboardForQueue,
  wasJudgedRunnable,
  openableWorkboardFilter,
  listedWorkboardFilter,
  hasOpenableWorkboardOn,
  inactiveIncluded,
  INACTIVE_LIST_REFUSAL,
  refusalOf,
  describeBlock,
  BLOCK_REASONS: Object.keys(BLOCK_TEXT),
};
