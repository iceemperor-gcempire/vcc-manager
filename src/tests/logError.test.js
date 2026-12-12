const { logError, logWarn, describeError, errorMessage, val, logFields, logKeys } = require('../utils/logError');

// 오류 출력은 정해 둔 항목만 낸다 (#1410). 여기서 고정하는 것:
//   1. 오류 객체에 무엇이 딸려 있든 결과 글에는 종류 · 문구 · 상태 · 코드 · 호출 위치만 있다
//   2. 무엇이 들어와도 던지지 않는다 — 로그를 남기다 난 예외가 호출한 쪽의 오류 처리를 끊지 않는다

const MARK = 'zz-must-not-appear-zz';

/** HTTP 클라이언트가 던지는 오류의 모양 — 요청 설정과 응답이 통째로 붙어 있다 */
const httpError = () => {
  const err = new Error('Request failed with status code 401');
  err.name = 'AxiosError';
  err.code = 'ERR_BAD_REQUEST';
  err.config = { url: `http://example.com/v1/x?key=${MARK}`, headers: { Authorization: `Bearer ${MARK}` }, params: { key: MARK }, data: `{"prompt":"${MARK}"}` };
  err.request = { path: `/v1/x?key=${MARK}`, _header: `GET /v1/x?key=${MARK} HTTP/1.1` };
  err.response = { status: 401, data: { error: { message: MARK } }, headers: { 'set-cookie': MARK }, config: err.config };
  return err;
};

const firstLine = (text) => text.split('\n')[0];

/** 읽으려 하면 던지는 값들 */
const hostile = () => {
  const throwingGetter = new Error('x');
  Object.defineProperty(throwingGetter, 'response', { get() { throw new Error(MARK); } });
  const throwingStack = new Error('x');
  Object.defineProperty(throwingStack, 'stack', { get() { throw new Error(MARK); } });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const messageThatThrows = new Error('x');
  messageThatThrows.message = { toString() { throw new Error(MARK); } };
  return {
    throwingGetter,
    throwingStack,
    proxyPrototype: new Proxy({}, { getPrototypeOf() { throw new Error(MARK); } }),
    revokedProxy: revoked.proxy,
    messageThatThrows,
  };
};

describe('describeError · errorMessage', () => {
  test('종류 · 문구 · 상태 · 코드를 낸다', () => {
    const text = describeError(httpError());
    expect(firstLine(text)).toBe('AxiosError: Request failed with status code 401 status=401 code=ERR_BAD_REQUEST');
  });

  test('오류에 붙어 있는 요청 설정 · 응답은 글에 들어가지 않는다', () => {
    expect(describeError(httpError())).not.toContain(MARK);
    expect(errorMessage(httpError())).not.toContain(MARK);
  });

  test('문구의 줄바꿈은 표시로 바꾼다 — 오류 한 줄은 늘 한 줄이다', () => {
    expect(errorMessage(new Error('첫 줄\n둘째 줄'))).toBe('Error: 첫 줄⏎둘째 줄');
    expect(firstLine(describeError(new Error('첫 줄\n둘째 줄')))).toBe('Error: 첫 줄⏎둘째 줄');
  });

  test('errorMessage 는 stack 을 읽지 않는다 — stack 이 던져도 문구는 남는다', () => {
    const err = new Error('읽을 수 있는 문구');
    Object.defineProperty(err, 'stack', { get() { throw new Error(MARK); } });
    expect(errorMessage(err)).toBe('Error: 읽을 수 있는 문구');
  });

  test('스택을 만든 뒤 문구가 바뀐 오류는 호출 위치를 옮기지 않는다 — 어디까지가 옛 문구인지 알 수 없다', () => {
    const err = new Error(`옛 문구\n    at ${MARK} (/x.js:1:1)`);
    void err.stack;
    err.message = '새 문구';
    const text = describeError(err);
    expect(text).toBe('Error: 새 문구');
    expect(text).not.toContain(MARK);
  });

  test('바뀐 문구가 옛 문구의 앞부분이거나 빈 글이어도 옛 문구가 호출 위치로 나오지 않는다', () => {
    for (const next of ['옛', '옛 문', '']) {
      const err = new Error(`옛 문구\n    at ${MARK} (/x.js:1:1)`);
      void err.stack;
      err.message = next;
      expect(describeError(err)).not.toContain(MARK);
    }
  });

  test('종류 이름을 나중에 바꾼 오류(HTTP 클라이언트의 오류가 그렇다)도 호출 위치를 남긴다', () => {
    const err = new Error('boom');
    err.name = 'AxiosError';
    const lines = describeError(err).split('\n');
    expect(lines[0]).toBe('AxiosError: boom');
    expect(lines.length).toBeGreaterThan(1);
  });

  test('종류 이름이 식별자 꼴이 아니어도 호출 위치를 남긴다', () => {
    for (const name of ['Validation-Error', 'My Error', '오류', 'Validation: boom to read']) {
      class Custom extends Error {}
      Custom.prototype.name = name;
      expect(describeError(new Custom('boom')).split('\n').length).toBeGreaterThan(1);
    }
  });

  test('짧은 문구가 호출 위치의 경로에도 나와도 머리를 제대로 찾는다', () => {
    const err = new Error('x');
    err.stack = 'Error: x\n    at run (/app/src/task: x.js:3:4)\n    at /app/src/y.js:5:6';
    expect(describeError(err).split('\n')).toEqual(['Error: x', '    at run (/app/src/task: x.js:3:4)', '    at /app/src/y.js:5:6']);
  });

  test('문구가 종류 이름과 같은 글이어도 호출 위치를 남긴다', () => {
    expect(describeError(new Error('Error')).split('\n').length).toBeGreaterThan(1);
    expect(describeError(new TypeError('TypeError: x')).split('\n').length).toBeGreaterThan(1);
  });

  test('문구가 없는 오류도 호출 위치를 남긴다', () => {
    expect(describeError(new Error()).split('\n').length).toBeGreaterThan(1);
  });

  test('문구를 읽을 때마다 다른 값을 주는 오류에서도 문구가 호출 위치로 다시 나오지 않는다', () => {
    const err = new Error('x');
    let reads = 0;
    Object.defineProperty(err, 'message', { get() { reads += 1; return reads === 1 ? '첫 문구' : `    at ${MARK} (/x.js:1:1)`; } });
    expect(describeError(err).split(MARK).length).toBeLessThanOrEqual(2);
  });

  test('호출 위치는 파일:줄:칸 이 있는 줄만 옮긴다', () => {
    const err = new Error('x');
    err.stack = `Error: x\n    at ${MARK}\n    at fn (/app/src/x.js:1:2)\n    at /app/src/y.js:3:4\n    at new Promise (<anonymous>)`;
    expect(describeError(err).split('\n')).toEqual(['Error: x', '    at fn (/app/src/x.js:1:2)', '    at /app/src/y.js:3:4', '    at new Promise (<anonymous>)']);
  });

  test('errorMessage 는 한 줄이다 (호출 위치 없음)', () => {
    expect(errorMessage(httpError())).toBe('AxiosError: Request failed with status code 401 status=401 code=ERR_BAD_REQUEST');
  });

  test('스택은 호출 위치만 덧붙인다 (최대 12줄)', () => {
    const err = new Error('boom');
    err.stack = ['Error: boom', ...Array.from({ length: 30 }, (_, i) => `    at fn${i} (/app/src/x.js:${i}:1)`)].join('\n');
    const lines = describeError(err).split('\n');
    expect(lines[0]).toBe('Error: boom');
    expect(lines).toHaveLength(13);
    expect(lines[1]).toBe('    at fn0 (/app/src/x.js:0:1)');
  });

  test('스택에 호출 위치가 아닌 줄이 섞여 있어도 옮기지 않는다', () => {
    const err = new Error('boom');
    err.stack = `Error: boom\n${MARK}\n    at fn (/app/src/x.js:1:1)\n  {\n  config: '${MARK}'\n}`;
    expect(describeError(err)).not.toContain(MARK);
  });

  test('문구 안에 호출 위치처럼 생긴 줄이 있어도 스택 쪽에서 다시 나오지 않는다', () => {
    const err = new Error(`첫 줄\n    at ${MARK} (evil)`);
    const text = describeError(err);
    // 문구 자체는 찍힌다(한 번). 호출 위치 목록에는 없다
    expect(text.split(MARK)).toHaveLength(2);
  });

  test('긴 문구는 자르고, 스택으로 길이 제한을 돌아가지 못한다', () => {
    const err = new Error(`${'a'.repeat(5000)}\n    at ${'b'.repeat(5000)}`);
    const text = describeError(err);
    expect(firstLine(text)).toContain('(10008자)');
    expect(text.length).toBeLessThan(2100 + 12 * 320);
    expect(text).not.toContain('b'.repeat(400));
  });

  test('호출 위치 한 줄의 길이도 자른다', () => {
    const err = new Error('x');
    err.stack = `Error: x\n    at ${'c'.repeat(5000)} (/app/src/x.js:1:2)`;
    const text = describeError(err);
    expect(text.split('\n')).toHaveLength(2);      // 호출 위치로 받아들여진 뒤에 잘린다
    expect(text.length).toBeLessThan(400);
  });

  test.each([
    ['글', MARK, '<글 21자>'],
    ['객체', { apiKey: MARK }, '<object>'],
    ['message 가 있는 일반 객체', { message: MARK, code: 'E_X' }, '<object>'],
    ['배열', [MARK], '<array 1>'],
    ['숫자', 42, '<number>'],
    ['없음', undefined, '오류 정보 없음'],
    ['null', null, '오류 정보 없음'],
  ])('Error 가 아닌 값(%s)은 종류만 적는다', (_label, value, expected) => {
    expect(describeError(value)).toBe(expected);
    expect(errorMessage(value)).toBe(expected);
  });

  test('message 가 글이 아니면 종류만 적는다', () => {
    const err = new Error('x');
    err.message = { secret: MARK };
    expect(firstLine(describeError(err))).toBe('Error: <object>');
  });

  test('code · name 이 식별자 모양이 아니면 버린다', () => {
    const err = new Error('x');
    err.code = `E ${MARK}`;
    err.name = `Bad ${MARK}`;
    expect(firstLine(describeError(err))).toBe('Error: x');
  });

  test('읽을 때마다 값이 달라지는 속성에 두 번 묻지 않는다', () => {
    const err = new Error('x');
    let reads = 0;
    Object.defineProperty(err, 'code', { get() { reads += 1; return reads === 1 ? 'E_OK' : MARK; } });
    expect(firstLine(describeError(err))).toBe('Error: x code=E_OK');
    expect(reads).toBe(1);
  });

  test('status 는 HTTP 상태 범위의 정수만, response.status 가 못 쓸 값이면 status 를 쓴다', () => {
    const a = new Error('x'); a.status = 503;
    expect(firstLine(describeError(a))).toBe('Error: x status=503');
    const b = new Error('x'); b.status = MARK;
    expect(firstLine(describeError(b))).toBe('Error: x');
    const c = new Error('x'); c.status = -1;
    expect(firstLine(describeError(c))).toBe('Error: x');
    const d = new Error('x'); d.response = { status: '401' }; d.status = 502;
    expect(firstLine(describeError(d))).toBe('Error: x status=502');
    const e = new Error('x'); e.response = { status: 404 }; e.status = 502;
    expect(firstLine(describeError(e))).toBe('Error: x status=404');
  });

  test('원인(cause)의 오류 코드를 남긴다 — 연결 실패의 까닭', () => {
    const err = new Error('fetch failed', { cause: Object.assign(new Error(MARK), { code: 'ENOTFOUND' }) });
    expect(firstLine(describeError(err))).toBe('Error: fetch failed cause=ENOTFOUND');
  });

  test('원인이 자기 자신을 가리켜도 된다', () => {
    const err = new Error('loop');
    err.cause = err;
    err.errors = [err];
    expect(firstLine(describeError(err))).toBe('Error: loop');
  });

  test.each(Object.keys(hostile()))('읽으려 하면 던지는 값(%s)에도 던지지 않는다', (key) => {
    const value = hostile()[key];
    expect(() => describeError(value)).not.toThrow();
    expect(() => errorMessage(value)).not.toThrow();
    expect(describeError(value)).not.toContain(MARK);
    expect(typeof describeError(value)).toBe('string');
  });
});

describe('logError · logWarn', () => {
  let errorSpy; let warnSpy;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { errorSpy.mockRestore(); warnSpy.mockRestore(); });

  test('console 에는 글 하나만 넘긴다', () => {
    logError('작업 실패:', httpError());
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]).toHaveLength(1);
    expect(typeof errorSpy.mock.calls[0][0]).toBe('string');
    expect(errorSpy.mock.calls[0][0].startsWith('작업 실패: AxiosError: Request failed')).toBe(true);
    expect(errorSpy.mock.calls[0][0]).not.toContain(MARK);
  });

  test('logWarn 은 경고로 낸다', () => {
    logWarn('넘어감:', new Error('x'));
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls[0][0].startsWith('넘어감: Error: x')).toBe(true);
  });

  test('앞 글 자리에 객체가 와도 풀어 쓰지 않는다', () => {
    logError({ secret: MARK }, new Error('x'));
    expect(errorSpy.mock.calls[0][0].startsWith('<object> Error: x')).toBe(true);
  });

  test('앞 글이 비어도 되고, 길면 자른다', () => {
    logError('', new Error('x'));
    expect(errorSpy.mock.calls[0][0].startsWith('Error: x')).toBe(true);
    logError('가'.repeat(3000), new Error('x'));
    expect(firstLine(errorSpy.mock.calls[1][0]).length).toBeLessThan(600);
  });

  test.each(Object.keys(hostile()))('읽으려 하면 던지는 값(%s)을 넘겨도 호출한 쪽은 계속한다', (key) => {
    let reached = false;
    const handler = () => {
      try { throw new Error('원래 오류'); } catch (e) { logError('실패:', hostile()[key]); logWarn('실패:', hostile()[key]); reached = true; return null; }
    };
    expect(handler()).toBeNull();
    expect(reached).toBe(true);
  });

  test('console 자체가 던져도 호출한 쪽은 계속한다', () => {
    errorSpy.mockImplementation(() => { throw new Error('stream closed'); });
    warnSpy.mockImplementation(() => { throw new Error('stream closed'); });
    expect(() => logError('x', new Error('y'))).not.toThrow();
    expect(() => logWarn('x', new Error('y'))).not.toThrow();
  });
});

describe('logFields', () => {
  test('이름=값 으로 늘어놓는다', () => {
    expect(logFields({ id: 'abc', count: 3, ok: true, none: null, missing: undefined })).toBe('id=abc count=3 ok=true none=- missing=-');
  });

  test('객체 · 배열 · 함수는 풀지 않고 종류만 적는다', () => {
    expect(logFields({ headers: { Authorization: MARK }, list: [MARK, MARK], fn: () => MARK })).toBe('headers=<object> list=<array 2> fn=<function>');
  });

  test('날짜는 글로, 날짜가 아닌 Date 는 표시만', () => {
    expect(logFields({ at: new Date('2026-01-02T03:04:05Z'), bad: new Date('x') })).toBe('at=2026-01-02T03:04:05.000Z bad=<날짜 아님>');
  });

  test('ObjectId 는 12바이트를 직접 16진수로 적는다 — 값이 스스로 만드는 글(toString)은 쓰지 않는다', () => {
    const { Types } = require('mongoose');
    const real = new Types.ObjectId('507f1f77bcf86cd799439011');
    const forged = { _bsontype: 'ObjectId', toString: () => MARK, id: MARK };
    const array = Object.assign(['507f1f77bcf86cd799439011'], { _bsontype: 'ObjectId' });
    expect(logFields({ real, forged, array })).toBe('real=507f1f77bcf86cd799439011 forged=<object> array=<array 1>');
    expect(val(real)).toBe('507f1f77bcf86cd799439011');
    // 바이트 배열의 순회 방법을 바꿔 놓아도 12바이트만 읽는다
    const tricky = new Types.ObjectId('507f1f77bcf86cd799439011');
    const bytes = new Uint8Array(tricky.id);
    bytes[Symbol.iterator] = function* hijack() { yield `${MARK}\n`.repeat(40); };
    expect(val({ _bsontype: 'ObjectId', id: bytes })).toBe('507f1f77bcf86cd799439011');
  });

  test('ObjectId 인 척하는 값이 글로 바꿀 때 던져도 던지지 않는다 — 요청 처리가 로그 때문에 실패하지 않는다', () => {
    const value = { _bsontype: 'ObjectId', toString: null };
    expect(() => logFields({ seed: value })).not.toThrow();
    expect(logFields({ seed: value, after: 1 })).toBe('seed=<object> after=1');
  });

  test('읽을 때 던지는 항목이 있어도 나머지는 적는다', () => {
    const record = { a: 1 };
    Object.defineProperty(record, 'b', { enumerable: true, get() { throw new Error(MARK); } });
    record.c = 3;
    expect(logFields(record)).toBe('a=1 b=<읽을 수 없는 값> c=3');
  });

  test('긴 글은 자른다', () => {
    const text = logFields({ note: 'b'.repeat(500) });
    expect(text.length).toBeLessThan(230);
    expect(text).toContain('(500자)');
  });

  test('이름도 자르고 줄바꿈 · 공백을 없앤다, 항목은 30개까지', () => {
    expect(logFields({ ['k'.repeat(200)]: 1 }).length).toBeLessThan(80);
    expect(logFields({ 'a b\nc': 1 })).toBe('a?b?c=1');
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]));
    const text = logFields(many);
    expect(text).toContain('k29=29');
    expect(text).not.toContain('k30=30');
    expect(text).toContain('(50개 중 30개)');
  });

  test('배열을 넘기면 풀지 않고 종류만 적는다', () => {
    expect(logFields([MARK])).toBe('<array 1>');
    expect(logKeys([MARK])).toBe('<array 1>');
  });

  test('객체가 아니면 빈 글, 읽을 수 없는 객체는 표시만', () => {
    expect(logFields(null)).toBe('');
    expect(logFields(MARK)).toBe('');
    const revoked = Proxy.revocable({}, {}); revoked.revoke();
    expect(logFields(revoked.proxy)).toBe('<읽을 수 없는 값>');
  });
});

describe('val', () => {
  test('글 · 수 · 참거짓은 그대로, 없는 값은 -', () => {
    expect([val('abc'), val(12), val(1.5), val(true), val(null), val(undefined)]).toEqual(['abc', '12', '1.5', 'true', '-', '-']);
  });

  test('객체 · 배열 · 함수는 풀지 않고 종류만 적는다', () => {
    expect([val({ apiKey: MARK }), val([MARK, MARK]), val(() => MARK), val(new Error(MARK))]).toEqual(['<object>', '<array 2>', '<function>', '<object>']);
  });

  test('글은 한 줄로, 200자에서 자른다', () => {
    expect(val('첫 줄\n둘째 줄\r\n셋째\u2028넷째\u0085다섯째')).toBe('첫 줄⏎둘째 줄⏎셋째⏎넷째⏎다섯째');
    const long = val('c'.repeat(5000));
    expect(long.length).toBeLessThan(230);
    expect(long).toContain('(5000자)');
  });

  test('아주 큰 수 · 고쳐 쓴 날짜 함수로 길이 제한을 돌아가지 못한다', () => {
    expect(val(10n ** 1000n).length).toBeLessThan(80);
    const date = new Date('2026-01-02T03:04:05Z');
    date.toISOString = () => 'd'.repeat(3000);
    date.getTime = () => { throw new Error(MARK); };
    expect(val(date)).toBe('2026-01-02T03:04:05.000Z');
  });

  test('길이를 속이는 배열에도 그 값을 옮기지 않는다', () => {
    const fake = new Proxy([], { get: (t, k) => (k === 'length' ? 'e'.repeat(3000) : Reflect.get(t, k)) });
    expect(val(fake)).toBe('<array>');
  });

  test('읽으려 하면 던지는 값에도 던지지 않는다', () => {
    const revoked = Proxy.revocable({}, {}); revoked.revoke();
    expect(val(revoked.proxy)).toBe('<읽을 수 없는 값>');
    expect(val({ _bsontype: 'ObjectId', toString: null })).toBe('<object>');
  });
});

describe('logKeys', () => {
  test('이름만 적는다 — 값은 적지 않는다', () => {
    expect(logKeys({ prompt: MARK, seed: 1 })).toBe('prompt,seed');
  });

  test('이름의 개수와 길이를 자른다', () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]));
    expect(logKeys(many)).toContain('…(50개)');
    expect(logKeys({ ['x'.repeat(500)]: 1 }).length).toBeLessThan(80);
  });

  test('객체가 아니면 빈 글', () => {
    expect(logKeys(undefined)).toBe('');
    expect(logKeys('abc')).toBe('');
  });
});
