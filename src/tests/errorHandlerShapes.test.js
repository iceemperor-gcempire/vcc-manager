/**
 * 오류 처리기는 어떤 모양의 오류를 받아도 오류 응답 하나로 끝낸다 (#1429)
 *
 * - 처리기 자신이 던지지 않는다 (칸이 빠진 오류 객체 · 오류 객체가 아닌 값)
 * - 응답의 상태 코드는 우리 코드가 오류에 적어 둔 400~599 의 정수일 때만 그 값이고, 그 밖에는 500 이다
 * - 외부 서버를 부르다 난 오류(axios)가 가진 상태 코드와 문구는 응답에 쓰지 않는다
 */
const errorHandler = require('../middleware/errorHandler');

const respond = (err, env = 'production') => {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = env;
  const res = { statusCode: null, body: null, headersSent: false };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  try {
    errorHandler(err, { method: 'GET', originalUrl: '/api/x', url: '/api/x' }, res, () => {});
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
  }
  return { status: res.statusCode, body: res.body };
};
const withFields = (message, fields) => Object.assign(new Error(message), fields);

beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

describe('칸이 빠진 오류 객체를 받아도 던지지 않는다', () => {
  test.each([
    ['중복 키 오류인데 겹친 칸이 실려 있지 않다', withFields('E11000', { code: 11000 }), 400, { message: 'Already exists' }],
    ['중복 키 오류인데 겹친 칸이 null 이다', withFields('E11000', { code: 11000, keyValue: null }), 400, { message: 'Already exists' }],
    ['중복 키 오류 — 겹친 칸이 실려 있다', withFields('E11000', { code: 11000, keyValue: { email: 'a' } }), 400, { message: 'email already exists' }],
    ['이름만 ValidationError 이고 항목별 오류가 없다', withFields('bad', { name: 'ValidationError' }), 400, { message: 'Validation Error', errors: [] }],
    ['ValidationError 의 항목에 문구가 없는 것이 섞여 있다', withFields('bad', { name: 'ValidationError', errors: { a: { message: '이름은 필수입니다' }, b: null, c: {}, d: { message: 7 } } }), 400, { message: 'Validation Error', errors: ['이름은 필수입니다'] }],
    ['ValidationError 의 errors 가 글이다', withFields('bad', { name: 'ValidationError', errors: 'oops' }), 400, { message: 'Validation Error', errors: [] }],
  ])('%s', (_name, err, status, body) => {
    expect(respond(err)).toEqual({ status, body });
  });

  test.each([
    ['글', 'plain string'],
    ['수', 42],
    ['참', true],
    ['빈 객체', {}],
    ['목록', ['a']],
  ])('오류 객체가 아닌 값(%s)을 받으면 500 과 일반 문구다', (_name, value) => {
    expect(respond(value)).toEqual({ status: 500, body: { message: 'Internal Server Error' } });
  });
});

describe('오류 값이 없거나, 문구가 글이 아니어도 던지지 않는다', () => {
  test.each([['null', null], ['undefined', undefined]])('오류 값이 %s 이면 500 과 일반 문구다', (_name, value) => {
    expect(respond(value)).toEqual({ status: 500, body: { message: 'Internal Server Error' } });
  });

  test.each([
    ['큰 정수(BigInt)', 1n], ['객체', { secret: 'x' }], ['수', 7], ['빈 글', ''], ['없다', undefined], ['함수', () => 'x'],
  ])('오류에 400 이 적혀 있는데 문구가 %s 이면 400 과 일반 문구다 — 응답은 JSON 으로 적을 수 있다', (_name, message) => {
    const { status, body } = respond({ status: 400, message });
    expect(status).toBe(400);
    expect(body).toEqual({ message: 'Internal Server Error' });
    expect(() => JSON.stringify(body)).not.toThrow();
  });

  test('개발 모드에서 문구 · 스택이 글이 아니어도 응답을 JSON 으로 적을 수 있다', () => {
    const { status, body } = respond({ message: 1n, stack: 2n }, 'development');
    expect(status).toBe(500);
    expect(body).toEqual({ message: 'Internal Server Error' });
    expect(() => JSON.stringify(body)).not.toThrow();
  });

  test('업로드 오류(MulterError)의 문구가 글이 아니어도 같다', () => {
    const { status, body } = respond({ name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE', message: 1n });
    expect(status).toBe(400);
    expect(() => JSON.stringify(body)).not.toThrow();
  });
});

describe('응답의 상태 코드', () => {
  test.each([
    [400, 400, '요청이 잘못됐습니다'], [404, 404, '찾을 수 없습니다'], [409, 409, '이미 있습니다'], [413, 413, '너무 큽니다'], [429, 429, '잠시 뒤에'],
  ])('오류에 적힌 %i 는 그대로 쓰고, 문구도 그대로 싣는다', (given, status, message) => {
    expect(respond(withFields(message, { status: given }))).toEqual({ status, body: { message } });
  });

  test.each([[500], [502], [503], [599]])('오류에 적힌 %i 는 그대로 쓰고, 문구는 일반 문구로 바꾼다', (given) => {
    expect(respond(withFields('db password is hunter2', { status: given }))).toEqual({ status: given, body: { message: 'Internal Server Error' } });
  });

  test.each([
    ['글', 'abc'], ['글로 된 수', '404'], ['200', 200], ['302', 302], ['399', 399], ['600', 600], ['99999', 99999], ['0', 0], ['음수', -1],
    ['소수', 404.5], ['NaN', NaN], ['null', null], ['객체', { code: 404 }], ['참', true],
  ])('오류에 적힌 상태 값이 400~599 의 정수가 아니면(%s) 500 이고 문구를 싣지 않는다', (_name, given) => {
    expect(respond(withFields('내부 사정', { status: given }))).toEqual({ status: 500, body: { message: 'Internal Server Error' } });
  });

  test('상태 값이 없는 오류는 500 이고 문구를 싣지 않는다', () => {
    expect(respond(new Error('connect ECONNREFUSED 10.0.0.1:27017'))).toEqual({ status: 500, body: { message: 'Internal Server Error' } });
  });
});

describe('외부 서버를 부르다 난 오류 — 그 서버의 상태 코드와 문구를 우리 응답에 쓰지 않는다', () => {
  test.each([[401], [403], [404], [429], [500], [503]])('외부 서버가 %i 로 답한 오류는 500 과 일반 문구다', (upstream) => {
    const err = withFields(`Request failed with status code ${upstream}`, { isAxiosError: true, status: upstream, response: { status: upstream, data: { secret: 'x' } } });
    expect(respond(err)).toEqual({ status: 500, body: { message: 'Internal Server Error' } });
  });
});

describe('개발 모드(NODE_ENV=development)에서는 문구와 스택을 싣는다 — 상태 코드의 규칙은 같다', () => {
  test('상태 값이 없는 오류', () => {
    const { status, body } = respond(new Error('자세한 사정'), 'development');
    expect(status).toBe(500);
    expect(body.message).toBe('자세한 사정');
    expect(typeof body.stack).toBe('string');
  });

  test('상태 값이 어긋난 오류도 500 이다', () => {
    expect(respond(withFields('자세한 사정', { status: 200 }), 'development').status).toBe(500);
  });
});

describe('응답을 이미 내보내기 시작했으면 응답을 쓰지 않는다 (전과 같다)', () => {
  test('칸이 빠진 중복 키 오류여도 같다', () => {
    const res = { headersSent: true, writableEnded: true, status: jest.fn(), json: jest.fn() };
    expect(() => errorHandler(withFields('E11000', { code: 11000 }), { method: 'GET', originalUrl: '/x' }, res, () => {})).not.toThrow();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
});
