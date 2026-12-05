import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

// 로그인 상태는 서버에 물어 안다 (#1417) — 화면이 따로 들고 있는 표시는 없다.
let unauthorized = null;
vi.mock('../services/api', () => ({
  authAPI: { getProfile: vi.fn(), logout: vi.fn() },
  setUnauthorizedHandler: (fn) => { unauthorized = fn; },
}));
vi.mock('../App', () => ({ queryClient: { clear: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { authAPI } from '../services/api';
import { queryClient } from '../App';
import { AuthProvider, useAuth } from './AuthContext';

let auth = null;
const Probe = () => { auth = useAuth(); return <div>{auth.loading ? 'loading' : (auth.user ? `user:${auth.user.email}` : 'anonymous')}</div>; };
const open = () => render(<AuthProvider><Probe /></AuthProvider>);
const rejected = (status) => Promise.reject({ response: { status } });
const profile = (email) => Promise.resolve({ data: { user: { email } } });
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

beforeEach(() => { vi.clearAllMocks(); auth = null; unauthorized = null; window.history.replaceState(null, '', '/dashboard'); });

describe('처음 열 때', () => {
  test('서버가 사용자를 주면 로그인돼 있다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
  });

  test('401 이면 로그인돼 있지 않다', async () => {
    authAPI.getProfile.mockImplementation(() => rejected(401));
    open();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
  });

  test('서버가 확인하지 못해도(503) 화면은 뜬다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    authAPI.getProfile.mockImplementation(() => rejected(503));
    open();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
  });
});

describe('로그인 · 로그아웃', () => {
  test('login() — 서버에 물어 사용자를 채운다. 인자로 토큰을 받지 않는다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => rejected(401));
    open();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => profile('b@example.com'));
    await act(async () => { await auth.login(); });
    expect(screen.getByText('user:b@example.com')).toBeTruthy();
    expect(queryClient.clear).toHaveBeenCalled();
    expect(auth.login.length).toBe(0);
  });

  test('login() — 물었는데 로그인돼 있지 않으면 던진다', async () => {
    authAPI.getProfile.mockImplementation(() => rejected(401));
    open();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
    await expect(act(async () => { await auth.login(); })).rejects.toThrow();
  });

  test('logout() — 서버가 처리한 뒤에 화면을 정리한다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    authAPI.logout.mockResolvedValue({});
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    let done;
    await act(async () => { done = await auth.logout(); });
    expect(done).toBe(true);
    expect(screen.getByText('anonymous')).toBeTruthy();
  });

  test('logout() — 서버가 처리하지 못하면 로그인 상태를 그대로 둔다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    authAPI.logout.mockImplementation(() => rejected(503));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    let done;
    await act(async () => { done = await auth.logout(); });
    expect(done).toBe(false);
    expect(screen.getByText('user:a@example.com')).toBeTruthy();
  });

  test('늦게 온 답은 버린다 — 묻는 사이에 로그아웃했으면 그 답으로 다시 로그인되지 않는다', async () => {
    const slow = deferred();
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    authAPI.logout.mockResolvedValue({});
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementationOnce(() => slow.promise);
    act(() => { unauthorized(); });
    await act(async () => { await auth.logout(); });
    await act(async () => { slow.resolve({ data: { user: { email: 'a@example.com' } } }); await slow.promise; });
    expect(screen.getByText('anonymous')).toBeTruthy();
  });
});

describe('다른 탭에서 로그인 상태가 바뀌었을 때', () => {
  const comeBack = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((resolve) => setTimeout(resolve, 10)); }); };

  test('이 탭으로 돌아오면 다시 묻는다 — 다른 계정이 됐으면 앞 계정의 화면 데이터를 비운다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    queryClient.clear.mockClear();
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { user: { id: 'B', email: 'b@example.com' } } }));
    await comeBack();
    expect(screen.getByText('user:b@example.com')).toBeTruthy();
    expect(queryClient.clear).toHaveBeenCalledTimes(1);
  });

  test('같은 계정이면 화면 데이터를 건드리지 않는다', async () => {
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    queryClient.clear.mockClear();
    await comeBack();
    expect(queryClient.clear).not.toHaveBeenCalled();
  });

  test('다른 탭에서 로그아웃했으면 이 탭도 로그인돼 있지 않다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => rejected(401));
    await comeBack();
    expect(screen.getByText('anonymous')).toBeTruthy();
  });
});

describe('늦게 온 답', () => {
  test('옛 로그인에 대한 401 이 새 로그인 뒤에 와도 새 로그인을 내보내지 않는다', async () => {
    const slow = deferred();
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementationOnce(() => slow.promise);   // 옛 로그인으로 보낸 재확인
    act(() => { unauthorized(); });
    authAPI.getProfile.mockImplementation(() => profile('b@example.com'));
    await act(async () => { await auth.login(); });                   // 그 사이 새로 로그인
    queryClient.clear.mockClear();
    await act(async () => { slow.reject({ response: { status: 401 } }); await slow.promise.catch(() => {}); await Promise.resolve(); });
    expect(screen.getByText('user:b@example.com')).toBeTruthy();
    expect(queryClient.clear).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/dashboard');
  });

  test('로그아웃한 뒤에 온 프로필 저장 응답이 사용자를 다시 만들지 않는다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    authAPI.logout.mockResolvedValue({});
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    await act(async () => { await auth.logout(); });
    act(() => { auth.updateProfile({ nickname: 'late' }); });
    expect(screen.getByText('anonymous')).toBeTruthy();
  });
});

describe('어떤 요청이 401 을 받았을 때', () => {
  test('다시 물어 로그인돼 있으면 아무 일도 없다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    await act(async () => { unauthorized(); await Promise.resolve(); });
    expect(screen.getByText('user:a@example.com')).toBeTruthy();
    expect(window.location.pathname).toBe('/dashboard');
  });

  test('겹쳐 와도 한 번만 묻는다', async () => {
    const slow = deferred();
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => slow.promise);
    act(() => { unauthorized(); unauthorized(); unauthorized(); });
    expect(authAPI.getProfile).toHaveBeenCalledTimes(2);
    await act(async () => { slow.resolve({ data: { user: { email: 'a@example.com' } } }); await slow.promise; });
  });

  test('확인하지 못하면(503) 로그인을 지우지 않는다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => rejected(503));
    await act(async () => { unauthorized(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(screen.getByText('user:a@example.com')).toBeTruthy();
  });

  test('다시 물어도 401 이면 로그인을 정리한다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    window.history.replaceState(null, '', '/login'); // 이미 로그인 화면이면 이동하지 않는다 (jsdom 은 이동을 구현하지 않는다)
    authAPI.getProfile.mockImplementation(() => rejected(401));
    await act(async () => { unauthorized(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(screen.getByText('anonymous')).toBeTruthy();
    expect(queryClient.clear).toHaveBeenCalled();
  });
});
