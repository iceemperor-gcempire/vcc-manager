import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

// 로그인 상태는 서버에 물어 안다 (#1417) — 화면이 따로 들고 있는 표시는 없다.
let unauthorized = null;
vi.mock('../services/api', () => ({
  authAPI: { getProfile: vi.fn(), logout: vi.fn() },
  setUnauthorizedHandler: (fn) => { unauthorized = fn; },
  setSessionId: vi.fn(),
}));
vi.mock('../App', () => ({ queryClient: { clear: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { authAPI, setSessionId } from '../services/api';
import { queryClient } from '../App';
import { AuthProvider, useAuth, session } from './AuthContext';

let auth = null;
const Probe = () => { auth = useAuth(); return <div>{auth.loading ? 'loading' : (auth.user ? `user:${auth.user.email}` : 'anonymous')}</div>; };
const open = () => render(<AuthProvider><Probe /></AuthProvider>);
const rejected = (status) => Promise.reject({ response: { status } });
const profile = (email) => Promise.resolve({ data: { session: `s-${email}`, user: { id: email, email } } });
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

beforeEach(() => { vi.clearAllMocks(); auth = null; unauthorized = null; session.reload = vi.fn(); session.leave = vi.fn(); session.enter = vi.fn(); window.history.replaceState(null, '', '/dashboard'); });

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
    await act(async () => { slow.resolve({ data: { session: 's-a@example.com', user: { id: 'a@example.com', email: 'a@example.com' } } }); await slow.promise; });
    expect(screen.getByText('anonymous')).toBeTruthy();
  });
});

describe('다른 탭에서 로그인 상태가 바뀌었을 때', () => {
  const comeBack = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((resolve) => setTimeout(resolve, 10)); }); };

  test('이 탭으로 돌아오면 다시 묻는다 — 다른 계정이 됐으면 화면을 통째로 새로 연다 (앞 계정의 화면을 남기지 않는다)', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    expect(setSessionId).toHaveBeenLastCalledWith('s-a');
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-b', user: { id: 'B', email: 'b@example.com' } } }));
    await comeBack();
    expect(session.reload).toHaveBeenCalledTimes(1);
    // 새로 열리기 전까지 앞 계정의 화면에 새 계정의 번호를 물려주지 않는다 — 그 화면의 쓰기는 서버가 거절한다
    expect(setSessionId).not.toHaveBeenCalledWith('s-b');
  });

  test('다른 계정이 된 화면에 머물러 있으면(이탈 확인에서 머무르기) 다음 신호 때 다시 새로 열기를 시도한다 — 번호는 끝까지 받지 않는다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    setSessionId.mockClear();
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-b', user: { id: 'B', email: 'b@example.com' } } }));
    await comeBack();
    await comeBack();
    expect(session.reload).toHaveBeenCalledTimes(2);
    expect(setSessionId).not.toHaveBeenCalled();
    expect(screen.getByText('user:a@example.com')).toBeTruthy();
  });

  test('같은 계정의 새 로그인(비밀번호를 바꾼 뒤 등)이면 번호만 바꾼다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-1', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-2', user: { id: 'A', email: 'a@example.com' } } }));
    await comeBack();
    expect(session.reload).not.toHaveBeenCalled();
    expect(setSessionId).toHaveBeenLastCalledWith('s-2');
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
    queryClient.clear.mockClear();
    authAPI.getProfile.mockImplementation(() => rejected(401));
    window.history.replaceState(null, '', '/login');
    await comeBack();
    expect(screen.getByText('anonymous')).toBeTruthy();
    // 앞 계정의 화면 데이터를 남기지 않는다 — 다음에 누가 로그인하든
    expect(queryClient.clear).toHaveBeenCalledTimes(1);
    // 번호는 지우지 않는다 — 새로 열리기 전까지 이 화면의 요청은 앞 계정의 번호를 실은 채 나가 서버가 거절한다
    expect(setSessionId).not.toHaveBeenCalledWith(null);
    expect(session.leave).toHaveBeenCalledTimes(1);
  });

  test('묻는 중에 또 신호가 오면 끝난 뒤 한 번 더 묻는다 — 나중 신호를 삼키지 않는다', async () => {
    const slow = deferred();
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementationOnce(() => slow.promise);
    act(() => { unauthorized(); unauthorized(); });
    expect(authAPI.getProfile).toHaveBeenCalledTimes(2);
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    await act(async () => { slow.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(authAPI.getProfile).toHaveBeenCalledTimes(3);
  });
});

describe('이 브라우저에 남겨 둔 앞 계정의 작업 내용', () => {
  const leave = () => window.sessionStorage.setItem('continueJobData', JSON.stringify({ prompt: 'from A' }));
  const left = () => window.sessionStorage.getItem('continueJobData');
  const comeBack = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((resolve) => setTimeout(resolve, 10)); }); };

  test('다른 계정이 되면 지운다 — 화면을 새로 열어도 남는 것이다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    leave();
    authAPI.getProfile.mockImplementation(() => profile('b@example.com'));
    await comeBack();
    expect(left()).toBeNull();
    expect(session.reload).toHaveBeenCalledTimes(1);
  });

  test('로그아웃 · 다시 로그인할 때도 지운다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    authAPI.logout.mockResolvedValue({});
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    leave();
    await act(async () => { await auth.logout(); });
    expect(left()).toBeNull();
    leave();
    act(() => { auth.login(); });   // 쓰던 화면에서 다시 로그인 — 새로 열리므로 기다리지 않는다
    expect(left()).toBeNull();
    expect(session.enter).toHaveBeenCalledTimes(1);
  });

  test('로그인이 풀린 것을 알았을 때도 지운다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    leave();
    authAPI.getProfile.mockImplementation(() => rejected(401));
    await comeBack();
    expect(left()).toBeNull();
    expect(session.leave).toHaveBeenCalledTimes(1);
  });

  test('같은 계정으로 다시 확인될 때는 지우지 않는다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    leave();
    await comeBack();
    expect(left()).not.toBeNull();
    window.sessionStorage.removeItem('continueJobData');
  });
});

describe('이 탭이 로그인을 새것으로 바꿨을 때 (비밀번호 변경)', () => {
  test('그 전에 보낸 확인의 늦은 답이 옛 번호를 되돌리지 않는다', async () => {
    const slow = deferred();
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-old', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementationOnce(() => slow.promise);     // 옛 로그인으로 보낸 확인
    act(() => { unauthorized(); });
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-new', user: { id: 'A', email: 'a@example.com' } } }));
    await act(async () => { await auth.refreshSession(); });
    expect(setSessionId).toHaveBeenLastCalledWith('s-new');
    await act(async () => { slow.resolve({ data: { session: 's-old', user: { id: 'A', email: 'a@example.com' } } }); await slow.promise; await Promise.resolve(); });
    expect(setSessionId).toHaveBeenLastCalledWith('s-new');
    expect(queryClient.clear).not.toHaveBeenCalled();
  });
});

describe('로그인이 끝나거나 바뀌면 화면을 새로 연다 — 앞 사람이 누른 뒤 끝나지 않은 일을 남기지 않는다', () => {
  test('로그아웃이 처리되면 새로 연다. 처리되지 않으면 열지 않는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.logout.mockImplementationOnce(() => rejected(503));
    await act(async () => { await auth.logout(); });
    expect(session.leave).not.toHaveBeenCalled();
    authAPI.logout.mockResolvedValue({});
    await act(async () => { await auth.logout(); });
    expect(session.leave).toHaveBeenCalledTimes(1);
  });

  test('계정 삭제 뒤 정리할 때도 새로 연다', async () => {
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    act(() => { auth.clearLocalSession(); });
    expect(session.leave).toHaveBeenCalledTimes(1);
  });

  test('다시 물었더니 로그인이 풀려 있으면 새로 연다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => rejected(401));
    await act(async () => { unauthorized(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(session.leave).toHaveBeenCalledTimes(1);
  });

  test('처음 로그인하는 화면은 새로 열지 않는다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => rejected(401));
    open();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
    await act(async () => { await auth.login('/projects'); });
    expect(session.enter).not.toHaveBeenCalled();
    expect(screen.getByText('user:a@example.com')).toBeTruthy();
  });

  test('누가 쓰던 화면에서 다시 로그인하면 — 새 로그인을 이 화면에 들이지 않고 바로 새로 연다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    setSessionId.mockClear(); authAPI.getProfile.mockClear();
    authAPI.getProfile.mockImplementation(() => profile('b@example.com'));
    let settled = false;
    act(() => { auth.login('/projects').then(() => { settled = true; }, () => { settled = true; }); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.enter).toHaveBeenCalledWith('/projects');
    // 새 계정의 번호를 이 화면에 설치하지 않는다 — 앞 사람의 남은 요청은 옛 번호를 실은 채 나가 서버가 거절한다
    expect(authAPI.getProfile).not.toHaveBeenCalled();
    expect(setSessionId).not.toHaveBeenCalled();
    expect(screen.getByText('user:a@example.com')).toBeTruthy();
    expect(settled).toBe(false);   // 부른 쪽은 이 화면에서 이어 가지 않는다
  });

  test.each([[undefined, '/dashboard'], ['//evil.example.com', '/dashboard'], ['https://evil.example.com', '/dashboard'], ['/workboards', '/workboards']])(
    '새로 열 주소 %s → %s (우리 화면의 경로만)', async (to, expected) => {
      authAPI.getProfile.mockImplementation(() => profile('a@example.com'));
      open();
      await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
      act(() => { auth.login(to); });
      expect(session.enter).toHaveBeenCalledWith(expected);
    });

  test('아무도 쓰지 않던 화면(로그인 화면에서 입력 중)은 다시 물어 401 이어도 건드리지 않는다', async () => {
    authAPI.getProfile.mockImplementation(() => rejected(401));
    open();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(session.leave).not.toHaveBeenCalled();
  });
});

describe('한 화면은 한 계정의 것이다 — 새로 열리기 전까지 다른 계정을 들이지 않는다', () => {
  const comeBack = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((resolve) => setTimeout(resolve, 10)); }); };

  test('로그인이 풀린 뒤 화면에 머물러 있어도(이탈 확인에서 머무르기), 그 뒤 다른 계정의 번호를 받지 않는다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementationOnce(() => rejected(401));
    await act(async () => { unauthorized(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(session.leave).toHaveBeenCalledTimes(1);          // 새로 열려고 했다 — 테스트에서는 화면이 그대로 남는다
    setSessionId.mockClear(); authAPI.getProfile.mockClear();
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-b', user: { id: 'B', email: 'b@example.com' } } }));
    await comeBack();
    act(() => { unauthorized(); });
    await act(async () => { await auth.refreshSession(); });
    expect(setSessionId).not.toHaveBeenCalled();             // 번호를 지우지도, B 의 것으로 바꾸지도 않는다
    expect(authAPI.getProfile).not.toHaveBeenCalled();       // 끝난 화면은 더 묻지 않는다
    expect(screen.getByText('anonymous')).toBeTruthy();
  });

  test('로그아웃한 뒤에도 같다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    authAPI.logout.mockResolvedValue({});
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    await act(async () => { await auth.logout(); });
    setSessionId.mockClear();
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-b', user: { id: 'B', email: 'b@example.com' } } }));
    await comeBack();
    expect(setSessionId).not.toHaveBeenCalled();
    act(() => { auth.login('/dashboard'); });
    expect(session.enter).toHaveBeenCalledWith('/dashboard');
    expect(setSessionId).not.toHaveBeenCalled();
  });

  test('비밀번호를 바꾼 뒤 번호를 받아 오다 로그인이 풀려 있으면 화면을 끝낸다', async () => {
    authAPI.getProfile.mockImplementationOnce(() => Promise.resolve({ data: { session: 's-a', user: { id: 'A', email: 'a@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementation(() => rejected(401));
    await act(async () => { await auth.refreshSession(); });
    expect(session.leave).toHaveBeenCalledTimes(1);
  });
});

describe('늦게 온 답', () => {
  test('옛 로그인에 대한 401 이 새 로그인 뒤에 와도 로그인 화면으로 내보내지 않는다', async () => {
    const slow = deferred();
    authAPI.getProfile.mockImplementationOnce(() => profile('a@example.com'));
    open();
    await waitFor(() => expect(screen.getByText('user:a@example.com')).toBeTruthy());
    authAPI.getProfile.mockImplementationOnce(() => slow.promise);   // 옛 로그인으로 보낸 재확인
    act(() => { unauthorized(); });
    act(() => { auth.login('/dashboard'); });                          // 그 사이 새로 로그인 — 화면이 새로 열린다
    expect(session.enter).toHaveBeenCalledTimes(1);
    queryClient.clear.mockClear();
    await act(async () => { slow.reject({ response: { status: 401 } }); await slow.promise.catch(() => {}); await Promise.resolve(); });
    expect(session.leave).not.toHaveBeenCalled();
    expect(queryClient.clear).not.toHaveBeenCalled();
  });

  test('다른 계정이 된 뒤에 온 앞 계정의 프로필 저장 응답은 받지 않는다', async () => {
    authAPI.getProfile.mockImplementation(() => Promise.resolve({ data: { session: 's-b', user: { id: 'B', email: 'b@example.com' } } }));
    open();
    await waitFor(() => expect(screen.getByText('user:b@example.com')).toBeTruthy());
    act(() => { auth.updateProfile({ id: 'A', email: 'a@example.com' }); });
    expect(screen.getByText('user:b@example.com')).toBeTruthy();
    act(() => { auth.updateProfile({ id: 'B', email: 'b2@example.com' }); });
    expect(screen.getByText('user:b2@example.com')).toBeTruthy();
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
    await act(async () => { slow.resolve({ data: { session: 's-a@example.com', user: { id: 'a@example.com', email: 'a@example.com' } } }); await slow.promise; });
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
