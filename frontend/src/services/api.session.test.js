import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));

import api, { authAPI, BROWSER_HEADER, browserHeaders, setSessionId, setUnauthorizedHandler, reportUnauthorized } from './api';

// 로그인은 서버가 심은 쿠키로 한다 (#1417) — 공용 클라이언트는 토큰을 싣지 않고, 화면 헤더만 붙인다.
// 401 은 로그인을 바로 지우는 신호가 아니라 "다시 확인하라"는 신호다.
const onRequest = api.interceptors.request.handlers.find((h) => h && h.fulfilled).fulfilled;
const onError = api.interceptors.response.handlers.find((h) => h && h.rejected).rejected;
const handler = vi.fn();

beforeEach(() => { vi.clearAllMocks(); setUnauthorizedHandler(handler); setSessionId(null); });

describe('요청', () => {
  test('모든 요청에 화면 헤더를 붙이고, Authorization 은 만들지 않는다', () => {
    const config = onRequest({ headers: {} });
    expect(config.headers['X-VCC-Request']).toBe('1');
    expect(config.headers.Authorization).toBeUndefined();
    expect(BROWSER_HEADER).toEqual({ 'X-VCC-Request': '1' });
  });
});

describe('로그인의 번호', () => {
  test('아는 번호가 있으면 요청에 싣는다 — 다른 탭에서 로그인이 바뀐 것을 서버가 알아챈다', () => {
    expect(onRequest({ headers: {} }).headers['X-VCC-Session']).toBeUndefined();
    setSessionId('abc');
    expect(onRequest({ headers: {} }).headers['X-VCC-Session']).toBe('abc');
    expect(browserHeaders()).toEqual({ 'X-VCC-Request': '1', 'X-VCC-Session': 'abc' });
  });

  test('지금의 로그인과 무관한 요청(noLogin)에는 싣지 않는다', () => {
    setSessionId('abc');
    const config = onRequest({ headers: {}, noLogin: true });
    expect(config.headers['X-VCC-Session']).toBeUndefined();
    expect(config.headers['X-VCC-Request']).toBe('1');
  });

  test('글이 아닌 값 · 빈 값은 번호로 두지 않는다', () => {
    for (const bad of [undefined, null, '', 5, {}]) { setSessionId(bad); expect(browserHeaders()).toEqual({ 'X-VCC-Request': '1' }); }
  });

  test('409 session_changed — 다시 확인하라고 알리고, 따로 오류 알림을 띄우지 않는다', async () => {
    const toast = (await import('react-hot-toast')).default;
    const error = { response: { status: 409, data: { code: 'session_changed', message: 'm' } }, config: { headers: {} } };
    await expect(onError(error)).rejects.toBe(error);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  test('다른 409 는 보통 오류다', async () => {
    const toast = (await import('react-hot-toast')).default;
    await onError({ response: { status: 409, data: { message: '이미 있습니다' } }, config: { headers: {} } }).catch(() => {});
    expect(handler).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe('401', () => {
  test('보통 요청의 401 — 다시 확인하라고 알린다. 오류는 호출한 쪽으로 그대로 간다', async () => {
    const error = { response: { status: 401, data: {} }, config: { headers: {}, skipErrorToast: true } };
    await expect(onError(error)).rejects.toBe(error);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('지금의 로그인과 무관한 요청(noLogin)의 401 은 알리지 않는다', async () => {
    const error = { response: { status: 401, data: {} }, config: { headers: {}, noLogin: true, skipErrorToast: true } };
    await expect(onError(error)).rejects.toBe(error);
    expect(handler).not.toHaveBeenCalled();
  });

  test.each([400, 403, 500, 503])('%s 는 알리지 않는다', async (status) => {
    await onError({ response: { status, data: {} }, config: { headers: {}, skipErrorToast: true } }).catch(() => {});
    expect(handler).not.toHaveBeenCalled();
  });

  test('받을 곳이 없으면 아무 일도 없다', () => {
    setUnauthorizedHandler(null);
    expect(() => reportUnauthorized()).not.toThrow();
  });
});

describe('인증 요청의 설정', () => {
  test('로그인 여부 확인 · 로그인 시도 · 설치본 상태는 noLogin 으로 보낸다', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: {} });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    await authAPI.getProfile();
    await authAPI.getStatus();
    await authAPI.signin({ email: 'a@example.com', password: 'p' });
    expect(get.mock.calls).toEqual([
      ['/auth/me', { noLogin: true, skipErrorToast: true }],
      ['/auth/status', { skipErrorToast: true, noLogin: true }],
    ]);
    expect(post.mock.calls).toEqual([['/auth/signin', { email: 'a@example.com', password: 'p' }, { noLogin: true }]]);
    get.mockRestore(); post.mockRestore();
  });
});
