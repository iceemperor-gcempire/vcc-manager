/**
 * 판정에 막힌 꺼낸 작업의 사유 (#1452) — src/services/recheckOnUse.js
 *
 * 그 파일에는 판정이 없다. 워커가 남기는 사유(이유마다의 고정된 안내와 코드 하나)와, 실패한 작업의 사유가 그 안내인지 알아보는 함수가 있다.
 * 여기서 고정하는 것:
 *   1. 안내의 표 — 열쇠는 판정 파일(services/workboardUse)의 막힌 이유 여섯과 같고, 이유마다 글 하나다
 *   2. 오류 — 표에 있는 이유로만 만들어진다. 글은 그 이유의 안내, 코드는 하나다
 *   3. 사유를 알아보는 함수(recheckGuideOf) — 코드와 글이 둘 다 맞을 때만 그 글을 돌려준다
 *   4. 소스의 꼴 — 표의 값은 글 리터럴이고 오류의 글은 표에서 꺼낸 값 하나다: 판의 이름 · 설정 · 받은 값을 끼워 넣는 자리가 없다
 *
 * 워커가 어느 변화에 어느 이유로 멈추는지는 queueRecheckOnStart.test.js 가 본다. 실행 루프가 이 함수로 단계의 사유를 옮기는 것은
 * 이 파일이 보지 않는다.
 * **4 가 읽는 것**: 그 파일에서 이름이 `QUEUED_BLOCK_TEXT` 인 선언의 객체, `RecheckBlockedError` 안의 `super(…)` 호출, `.message` 에 값을 적는 대입.
 * 계산해 만든 이름으로 적는 대입(`this[name] = …`)은 읽지 못한다.
 */
const traverse = require('@babel/traverse').default;
const { RecheckBlockedError, recheckGuideOf, RECHECK_CODE, QUEUED_BLOCK_TEXT } = require('../services/recheckOnUse');
const { BLOCK_REASONS } = require('../services/workboardUse');
const { ast, flat, literal, isMember, isCall, memberName, read } = require('./setup/sourceScan');

const HOME = 'src/services/recheckOnUse.js';

// 손으로 적은 표다 — 작업 기록의 사유로 사용자가 읽는 글이다
const GUIDE = {
  missing: '작업을 넣은 뒤 작업판이 삭제되어 실행하지 않았습니다.',
  no_access: '작업을 넣은 뒤 이 작업판을 쓸 수 없게 되어 실행하지 않았습니다.',
  inactive: '작업을 넣은 뒤 작업판이 비활성으로 바뀌어 실행하지 않았습니다.',
  server_missing: '작업을 넣은 뒤 작업판의 서버를 쓸 수 없게 되어 실행하지 않았습니다.',
  server_inactive: '작업을 넣은 뒤 작업판의 서버를 쓸 수 없게 되어 실행하지 않았습니다.',
  other_server: '작업을 넣은 뒤 작업판의 서버 연결이 바뀌어 실행하지 않았습니다. 다시 시도하면 지금의 연결로 실행합니다.',
};
const REASONS = Object.keys(GUIDE);

describe('안내의 표', () => {
  test('열쇠는 판정 파일의 막힌 이유와 같다 — 판정이 돌려주는 이유마다 안내가 있고, 판정에 없는 이유의 안내는 없다', () => {
    expect(Object.keys(QUEUED_BLOCK_TEXT).sort()).toEqual([...BLOCK_REASONS].sort());
    // 헛돌지 않게 — 견줄 목록이 비어 있지 않다
    expect(BLOCK_REASONS).toHaveLength(6);
  });

  test('이유마다의 글 — 적어 둔 그대로다', () => {
    expect(QUEUED_BLOCK_TEXT).toEqual(GUIDE);
  });

  test('표는 고칠 수 없다 — 실행 중에 글을 바꾸거나 이유를 더하지 못한다', () => {
    expect(Object.isFrozen(QUEUED_BLOCK_TEXT)).toBe(true);
  });

  // 접근할 수 없게 된 것(그룹 · 계정)은 왜인지 가르지 않고, 서버는 없는지 꺼졌는지 가르지 않는다
  test('서버가 없는 것과 꺼진 것은 같은 글이고, 나머지 이유의 글은 서로 다르다', () => {
    expect(GUIDE.server_missing).toBe(GUIDE.server_inactive);
    expect(new Set(Object.values(QUEUED_BLOCK_TEXT)).size).toBe(5);
  });

  test('코드는 하나다', () => {
    expect(RECHECK_CODE).toBe('WORKBOARD_UNUSABLE');
  });
});

describe('RecheckBlockedError', () => {
  test.each(REASONS)('이유 %s 로 만든 오류 — 글은 그 이유의 안내, 코드는 WORKBOARD_UNUSABLE 이다', (block) => {
    const error = new RecheckBlockedError(block);
    expect(error).toBeInstanceOf(Error);
    expect([error.message, error.code, error.name, error.block]).toEqual([GUIDE[block], 'WORKBOARD_UNUSABLE', 'RecheckBlockedError', block]);
  });

  // 표에 없는 이유로는 만들어지지 않는다 — 객체가 물려받은 이름(toString 등)도 표의 열쇠가 아니다
  test.each([
    ['표에 없는 글', 'nope'], ['빈 글', ''], ['대문자로 적은 이유', 'MISSING'], ['앞뒤에 빈칸이 붙은 이유', ' missing'],
    ['값을 주지 않았다', undefined], ['null', null], ['수', 0], ['객체', { block: 'missing' }],
    ['물려받은 이름 toString', 'toString'], ['물려받은 이름 constructor', 'constructor'], ['물려받은 이름 hasOwnProperty', 'hasOwnProperty'], ['__proto__', '__proto__'],
  ])('모르는 이유(%s)로 만들면 던진다 — 안내가 든 오류가 되지 않는다', (_name, block) => {
    const failure = (() => { try { return new RecheckBlockedError(block); } catch (error) { return error; } })();
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(RecheckBlockedError);
    expect(failure.message).toMatch(/^recheckOnUse: 모르는 이유다/);
    expect(failure.code).toBeUndefined();
    expect(Object.values(GUIDE)).not.toContain(failure.message);
  });
});

describe('recheckGuideOf — 실패한 작업의 사유가 그 안내인가', () => {
  const failed = (error) => ({ status: 'failed', error });
  const FROM_OUTSIDE = '외부 서버가 돌려준 오류 글';

  test.each(REASONS)('코드와 글이 둘 다 맞다(%s) → 그 글을 돌려준다', (block) => {
    // 실패 이벤트가 작업 기록에 적는 꼴 그대로다 — `{ message, code }`
    expect(recheckGuideOf(failed({ message: GUIDE[block], code: 'WORKBOARD_UNUSABLE' }))).toBe(GUIDE[block]);
    // 워커가 던진 오류에서 만든 값으로도 같다
    const thrown = new RecheckBlockedError(block);
    expect(recheckGuideOf(failed({ message: thrown.message, code: thrown.code }))).toBe(GUIDE[block]);
  });

  test.each([
    ['다른 글', FROM_OUTSIDE],
    ['안내 뒤에 글이 더 붙었다', `${GUIDE.missing} ${FROM_OUTSIDE}`],
    ['안내 앞에 글이 붙었다', `${FROM_OUTSIDE} ${GUIDE.missing}`],
    ['안내의 앞부분만', GUIDE.missing.slice(0, -1)],
    ['빈 글', ''],
    ['글이 없다', undefined],
    ['null', null],
    ['안내가 든 목록', [GUIDE.missing]],
    ['이유의 이름', 'missing'],
  ])('코드만 맞다 — 글이 표의 글이 아니다(%s) → null', (_name, message) => {
    expect(recheckGuideOf(failed({ message, code: 'WORKBOARD_UNUSABLE' }))).toBeNull();
  });

  test.each([
    ['다른 코드 (실패 이벤트의 기본 코드)', 'PROCESSING_ERROR'],
    ['다른 코드 (실행 명세가 없는 작업)', 'RUN_RECORD_MISSING'],
    ['소문자로 적은 코드', 'workboard_unusable'],
    ['코드가 없다', undefined],
    ['null', null],
    ['빈 글', ''],
    ['코드가 든 목록', ['WORKBOARD_UNUSABLE']],
  ])('글만 맞다 — 코드가 다르다(%s) → null', (_name, code) => {
    for (const block of REASONS) expect(recheckGuideOf(failed({ message: GUIDE[block], code }))).toBeNull();
  });

  test.each([
    ['사유가 없는 작업', { status: 'completed' }],
    ['사유가 null 인 작업', failed(null)],
    ['사유가 빈 객체인 작업', failed({})],
    ['사유가 글인 작업 (안내 그대로)', failed(GUIDE.missing)],
    ['작업이 없다 (null)', null],
    ['작업이 없다 (undefined)', undefined],
  ])('%s → null', (_name, job) => {
    expect(recheckGuideOf(job)).toBeNull();
  });

  test('돌려주는 값은 글이거나 null 이다 — 받은 사유 객체를 내주지 않는다', () => {
    const error = { message: GUIDE.inactive, code: 'WORKBOARD_UNUSABLE', extra: FROM_OUTSIDE };
    expect(recheckGuideOf(failed(error))).toBe(GUIDE.inactive);
    expect(typeof recheckGuideOf(failed(error))).toBe('string');
  });
});

describe('소스의 꼴 — 안내에 끼워 넣는 자리가 없다', () => {
  /** 이름이 name 인 선언의 객체(`{ … }` 또는 `Object.freeze({ … })`)를 [열쇠, 글] 로 읽는다. 값이 글 리터럴이 아니면 그 코드를 적는다 */
  function tableRows(code, name) {
    const rows = [];
    traverse(ast(code), {
      VariableDeclarator(at) {
        const { id, init } = at.node;
        if (id.type !== 'Identifier' || id.name !== name) return;
        const object = init && isCall(init) && init.arguments.length === 1 ? init.arguments[0] : init;
        if (!object || object.type !== 'ObjectExpression') { rows.push(['읽지 못한 꼴', init ? flat(code, init) : '(값 없음)']); return; }
        for (const prop of object.properties) {
          if (prop.type !== 'ObjectProperty' || prop.computed) { rows.push(['읽지 못한 꼴', flat(code, prop)]); continue; }
          const key = prop.key.type === 'Identifier' ? prop.key.name : literal(prop.key);
          const text = literal(prop.value);
          rows.push([key, text === null ? `글 리터럴이 아니다: ${flat(code, prop.value)}` : text]);
        }
      },
    });
    return rows;
  }
  /** 이름이 className 인 클래스 안의 `super(…)` 호출마다 넘긴 인자를 적는다 */
  function superArgs(code, className) {
    const rows = [];
    traverse(ast(code), {
      CallExpression(at) {
        if (at.node.callee.type !== 'Super') return;
        const owner = at.findParent((parent) => parent.isClassDeclaration() || parent.isClassExpression());
        if (owner && owner.node.id && owner.node.id.name === className) rows.push(at.node.arguments.map((arg) => flat(code, arg)));
      },
    });
    return rows;
  }
  /** `.message` 에 값을 적는 대입 */
  function messageWrites(code) {
    const rows = [];
    traverse(ast(code), {
      AssignmentExpression(at) {
        if (isMember(at.node.left) && memberName(at.node.left) === 'message') rows.push(flat(code, at.node));
      },
    });
    return rows;
  }

  test('수집기 — 글 리터럴이 아닌 값 · 계산한 열쇠 · 펼쳐 넣는 객체를 잡는다', () => {
    const sample = [
      "const T = Object.freeze({ a: '글', b: `끼운 ${name}`, c: '앞' + name, d: `끼운 자리가 없는 글`, 'e-f': '따옴표 열쇠', [key]: '글', ...rest, g() { return '글'; } });",
      "const PLAIN = { a: '글' }; const CALLED = build(1, 2); const OTHER = { a: `${x}` };",
      "class E extends Error { constructor(block) { super(T[block]); this.message = `${block} 덧붙임`; this.code = 'X'; } }",
      "class F extends Error { constructor(name) { super(`판 ${name}`, { cause: name }); } }",
      'err.message += tail; other.text = 1;',
    ].join('\n');
    expect(tableRows(sample, 'T')).toEqual([
      ['a', '글'],
      ['b', '글 리터럴이 아니다: `끼운 ${name}`'],
      ['c', "글 리터럴이 아니다: '앞' + name"],
      ['d', '끼운 자리가 없는 글'],
      ['e-f', '따옴표 열쇠'],
      ['읽지 못한 꼴', "[key]: '글'"],
      ['읽지 못한 꼴', '...rest'],
      ['읽지 못한 꼴', "g() { return '글'; }"],
    ]);
    expect(tableRows(sample, 'PLAIN')).toEqual([['a', '글']]);
    expect(tableRows(sample, 'CALLED')).toEqual([['읽지 못한 꼴', 'build(1, 2)']]);
    expect(tableRows(sample, 'NONE')).toEqual([]);
    expect(superArgs(sample, 'E')).toEqual([['T[block]']]);
    expect(superArgs(sample, 'F')).toEqual([['`판 ${name}`', '{ cause: name }']]);
    expect(messageWrites(sample)).toEqual(['this.message = `${block} 덧붙임`', 'err.message += tail']);
  });

  test('표의 여섯 값은 글 리터럴이다 — 소스에 적힌 글이 곧 실행 중의 표다', () => {
    const rows = tableRows(read(HOME), 'QUEUED_BLOCK_TEXT');
    // 줄이 달라지면: 그 값이 받은 값 · 판의 이름이나 설정으로 만든 글인지 본다 — 그런 글은 작업 기록의 사유로 주인에게 간다
    expect(rows).toEqual(Object.entries(GUIDE));
    expect(Object.fromEntries(rows)).toEqual({ ...QUEUED_BLOCK_TEXT });
  });

  test('오류의 글은 표에서 그 이유로 꺼낸 값 하나다 — 만든 뒤에 글을 고쳐 적는 줄도 없다', () => {
    const code = read(HOME);
    expect(superArgs(code, 'RecheckBlockedError')).toEqual([['QUEUED_BLOCK_TEXT[block]']]);
    expect(messageWrites(code)).toEqual([]);
  });
});
