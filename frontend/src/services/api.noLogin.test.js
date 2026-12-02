import { describe, test, expect, vi, beforeEach } from 'vitest';
import Cookies from 'js-cookie';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));

import api, { authAPI } from './api';

// 지금의 로그인과 무관한 요청 (#1415 — Google 로그인 뒤 토큰을 꺼내 가는 요청):
// 토큰을 싣지 않고, 401 이 와도 이미 해 둔 로그인을 지우지 않는다. 그렇지 않으면 그 주소를 여는 것만으로 로그아웃된다.
const onRequest = api.interceptors.request.handlers.find((h) => h && h.fulfilled).fulfilled;
const onError = api.interceptors.response.handlers.find((h) => h && h.rejected).rejected;

beforeEach(() => { vi.clearAllMocks(); Cookies.set('token', 'current.login.token'); });

describe('noLogin 요청', () => {
  test('토큰을 싣지 않는다', () => {
    expect(onRequest({ headers: {}, noLogin: true }).headers.Authorization).toBeUndefined();
    expect(onRequest({ headers: {} }).headers.Authorization).toBe('Bearer current.login.token');
  });

  test('401 이 와도 지금의 로그인을 지우지 않는다', async () => {
    const error = { response: { status: 401, data: {} }, config: { headers: {}, noLogin: true, skipErrorToast: true } };
    await expect(onError(error)).rejects.toBe(error);
    expect(Cookies.get('token')).toBe('current.login.token');
  });

  test('Google 로그인 토큰을 꺼내는 요청은 noLogin 으로 보낸다', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    await authAPI.completeGoogleLogin();
    expect(post.mock.calls).toEqual([['/auth/google/complete', undefined, { skipErrorToast: true, noLogin: true }]]);
    post.mockRestore();
  });
});
