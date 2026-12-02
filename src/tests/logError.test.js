const { logError, logWarn, describeError, logFields } = require('../utils/logError');

// 오류 출력은 정해 둔 항목만 낸다 (#1410). 여기서는 "객체에 딸려 온 것이 글에 섞이지 않는다"를 고정한다 —
// 오류 객체에 무엇이 붙어 있든 결과 글에는 종류 · 문구 · 상태 · 코드 · 스택만 있어야 한다.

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

describe('describeError', () => {
  test('종류 · 문구 · 상태 · 코드를 낸다', () => {
    const text = describeError(httpError());
    expect(text).toContain('AxiosError: Request failed with status code 401');
    expect(text).toContain('status=401');
    expect(text).toContain('code=ERR_BAD_REQUEST');
  });

  test('오류에 붙어 있는 요청 설정 · 응답은 글에 들어가지 않는다', () => {
    expect(describeError(httpError())).not.toContain(MARK);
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

  test.each([
    ['글', MARK, '<글 21자>'],
    ['객체', { apiKey: MARK }, '<object>'],
    ['배열', [MARK], '<array>'],
    ['숫자', 42, '<number>'],
    ['없음', undefined, '오류 정보 없음'],
    ['null', null, '오류 정보 없음'],
  ])('Error 가 아닌 값(%s)은 종류만 적는다', (_label, value, expected) => {
    const text = describeError(value);
    expect(text).toBe(expected);
    expect(text).not.toContain(MARK);
  });

  test('message 가 글이 아니면 종류만 적는다', () => {
    const err = new Error('x');
    err.message = { secret: MARK };
    expect(describeError(err).split('\n')[0]).toBe('Error: <object>');
  });

  test('code · name 이 식별자 모양이 아니면 버린다', () => {
    const err = new Error('x');
    err.code = `E ${MARK}`;
    err.name = `Bad ${MARK}`;
    const text = describeError(err).split('\n')[0];
    expect(text).toBe('Error: x');
  });

  test('status 는 response.status 를 먼저, 정수일 때만', () => {
    const a = new Error('x'); a.status = 503;
    expect(describeError(a).split('\n')[0]).toBe('Error: x status=503');
    const b = new Error('x'); b.status = MARK;
    expect(describeError(b).split('\n')[0]).toBe('Error: x');
  });

  test('긴 문구는 자르고 원래 길이를 적는다', () => {
    const err = new Error('a'.repeat(5000));
    err.stack = undefined;
    const text = describeError(err);
    expect(text.length).toBeLessThan(2100);
    expect(text).toContain('5000자 중 2000자');
  });

  test('Error 를 상속하지 않았어도 message 가 글이면 오류로 다룬다', () => {
    expect(describeError({ message: 'plain', code: 'E_X', config: MARK })).toBe('Error: plain code=E_X');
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

  test('앞 글이 비어도 된다', () => {
    logError('', new Error('x'));
    expect(errorSpy.mock.calls[0][0].startsWith('Error: x')).toBe(true);
  });
});

describe('logFields', () => {
  test('이름=값 으로 늘어놓는다', () => {
    expect(logFields({ id: 'abc', count: 3, ok: true, none: null, missing: undefined })).toBe('id=abc count=3 ok=true none=- missing=-');
  });

  test('객체 · 배열 · 함수는 풀지 않고 종류만 적는다', () => {
    expect(logFields({ headers: { Authorization: MARK }, list: [MARK, MARK], fn: () => MARK })).toBe('headers=<object> list=<array 2> fn=<function>');
  });

  test('날짜와 ObjectId 는 글로 적는다', () => {
    const id = { _bsontype: 'ObjectId', toString: () => '507f1f77bcf86cd799439011' };
    expect(logFields({ at: new Date('2026-01-02T03:04:05Z'), id })).toBe('at=2026-01-02T03:04:05.000Z id=507f1f77bcf86cd799439011');
  });

  test('긴 글은 자른다', () => {
    const text = logFields({ note: 'b'.repeat(500) });
    expect(text.length).toBeLessThan(230);
    expect(text).toContain('(500자)');
  });

  test('객체가 아니면 빈 글', () => {
    expect(logFields(null)).toBe('');
    expect(logFields(MARK)).toBe('');
  });
});
