import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { authAPI, setSessionId, setUnauthorizedHandler } from '../services/api';
import { queryClient } from '../App';
import { setContinueJobOwner, clearContinueJobData } from '../utils/continueJob';

// 로그인 상태 (#1417).
// 로그인은 서버가 심은 쿠키로 하고, 화면의 스크립트는 그 쿠키를 읽지 못한다.
// 로그인돼 있는지는 서버(GET /auth/me)에 물어 안다 — 화면이 따로 들고 있는 표시는 없다.

const AuthContext = createContext();

// 이어 하기용으로 브라우저에 둔 작업 입력은 계정의 것이다 — 누가 둔 것인지는 utils/continueJob 이 적고 가린다.
// 여기서는 지금 화면의 계정을 알려 주고, 계정이 바뀌거나 로그인이 끝날 때 지운다
const dropAccountLeftovers = () => { setContinueJobOwner(null); clearContinueJobData(); };

/**
 * 화면을 통째로 새로 연다 — 테스트가 바꿔 끼울 수 있게 객체에 둔다.
 *
 * 이 탭의 로그인이 끝나거나 다른 계정이 되면 화면을 고쳐 쓰지 않고 새로 연다 (#1417).
 * 화면에는 앞 사람이 누른 뒤 아직 끝나지 않은 일(업로드의 다음 파일 · 응답을 기다리는 다운로드 · 저장 뒤의 다음 요청)이
 * 남아 있을 수 있고, 그 일이 뒤늦게 이어지면 새로 로그인한 사람의 로그인으로 나간다. 새로 열면 그런 일이 모두 사라진다.
 */
export const session = {
  reload: () => window.location.reload(),
  leave: () => window.location.assign('/login'),
  enter: (to) => window.location.assign(to),
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // 로그인 상태를 바꾼 횟수 — 묻는 사이에 상태가 바뀌었으면(로그인 · 로그아웃) 늦게 온 답은 버린다
  const generation = useRef(0);
  const recheck = useRef(null);

  // 지금 화면이 보여 주는 계정 — 다른 탭에서 계정이 바뀐 것을 알아채는 데 쓴다
  const shownId = useRef(null);
  // 이 화면이 열린 뒤로 누군가의 화면을 보여 준 적이 있는지 — 있으면 새 로그인 뒤에 화면을 새로 연다
  const hadUser = useRef(false);
  // 다시 묻는 중에 또 신호가 왔으면 끝난 뒤 한 번 더 묻는다 (나중 신호를 삼키지 않는다)
  const again = useRef(false);

  /**
   * 서버에 물어 사용자를 채운다. 그 밖의 실패(연결 · 5xx)는 던진다.
   * @returns {Promise<'in'|'out'|'stale'>} 로그인돼 있다 / 아니다(401) / 묻는 사이에 로그인 상태가 바뀌어 이 답은 버렸다
   */
  const ask = async () => {
    const mine = generation.current;
    try {
      const response = await authAPI.getProfile();
      if (generation.current !== mine) return 'stale';
      const next = response.data.user;
      // 다른 계정이 됐다(다른 탭에서 로그인) — 앞 계정의 화면(열어 둔 확인창 · 입력 · 캐시)을 하나도 남기지 않고 새로 연다
      if (shownId.current && next?.id && shownId.current !== next.id) { dropAccountLeftovers(); session.reload(); return 'stale'; }
      shownId.current = next?.id || null;
      if (shownId.current) hadUser.current = true;
      setContinueJobOwner(shownId.current);
      setSessionId(response.data.session);
      setUser(next);
      return 'in';
    } catch (error) {
      if (error.response?.status !== 401) throw error;
      if (generation.current !== mine) return 'stale';
      // 로그인이 풀렸다 — 앞 계정의 화면 데이터를 남기지 않는다 (다음에 누가 로그인하든)
      if (shownId.current) { queryClient.clear(); dropAccountLeftovers(); }
      shownId.current = null;
      setSessionId(null);
      setUser(null);
      return 'out';
    }
  };

  /** 로그인 상태를 다시 묻는다 — 겹치면 하나로, 묻는 중에 온 신호는 끝난 뒤 한 번 더 */
  const recheckNow = () => {
    if (recheck.current) { again.current = true; return; }
    recheck.current = ask()
      .then((answer) => {
        // 'stale' — 묻는 사이에 새로 로그인했다. 옛 로그인에 대한 답으로 새 로그인을 내보내지 않는다
        // 로그인이 풀렸다 — 앞 사람의 화면을 남기지 않고 새로 연다.
        // 아무도 쓰지 않던 화면(로그인 화면에서 입력하는 중 등)은 건드리지 않는다
        if (answer === 'out' && hadUser.current) session.leave();
      })
      .catch(() => { /* 확인하지 못했다 — 로그인을 지우지 않는다 */ })
      .finally(() => {
        recheck.current = null;
        if (again.current) { again.current = false; recheckNow(); }
      });
  };

  useEffect(() => {
    // 서버에 닿지 못했거나 서버가 확인하지 못하면(5xx) 로그인 화면이 보인다 — 쿠키는 그대로라 새로 고치면 다시 묻는다
    ask().catch((error) => console.error('Auth check failed:', error)).finally(() => setLoading(false));

    // 어떤 요청이 401(로그인이 풀렸을 수 있다) · 409(다른 탭에서 로그인이 바뀌었다)를 받았다
    setUnauthorizedHandler(recheckNow);
    // 이 탭으로 돌아왔을 때도 다시 묻는다 — 다른 탭에서 로그아웃했거나 다른 계정으로 로그인했을 수 있다
    const onVisible = () => { if (document.visibilityState === 'visible') recheckNow(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { setUnauthorizedHandler(null); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  /**
   * 로그인 요청이 성공한 뒤(서버가 쿠키를 심었다) 사용자를 채운다. 채우지 못하면 던진다.
   * @param {string} [to] 이 화면을 누가 쓰고 있었을 때 새로 열 주소
   */
  const login = async (to) => {
    generation.current += 1;
    if (hadUser.current) {
      // 이 화면을 앞서 누가 쓰고 있었다(로그아웃을 거치지 않고 로그인 화면에서 다시 로그인).
      // 새 로그인을 이 화면에 들이지 않고 바로 새로 연다 — 앞 사람의 남은 일은 옛 번호를 실은 채라 서버가 받지 않는다 (409)
      dropAccountLeftovers();   // 탭 저장소는 새로 열어도 남는다
      session.enter(typeof to === 'string' && to.startsWith('/') && !to.startsWith('//') ? to : '/dashboard');
      return new Promise(() => {});   // 새 화면이 열린다 — 부른 쪽이 이 화면에서 이어 가지 않게 한다
    }
    shownId.current = null;
    queryClient.clear();
    dropAccountLeftovers();
    const answer = await ask();
    if (answer === 'out') throw new Error('로그인 상태를 확인하지 못했습니다');
  };

  // 로그아웃은 이 브라우저의 로그인만 끊는다 (#1413) — 서버가 이 로그인을 못 쓰게 하고 쿠키를 지운 뒤에 화면을 정리한다.
  // 서버가 처리하지 못했으면(연결 실패 · 5xx) 지웠다고 믿게 두지 않고 알린다. 다시 누르면 된다
  const logout = async () => {
    try {
      await authAPI.logout();
    } catch (error) {
      console.error('Logout error:', error);
      toast.error('로그아웃을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
      return false;
    }
    clearLocalSession();
    return true;
  };


  /** 서버가 이미 로그인을 끝낸 뒤(로그아웃 · 계정 삭제) 화면을 정리하고 새로 연다 */
  const clearLocalSession = () => {
    generation.current += 1;
    shownId.current = null;
    setSessionId(null);
    setUser(null);
    queryClient.clear();
    dropAccountLeftovers();
    session.leave();
  };

  /**
   * 이 탭이 로그인을 새것으로 바꿨다(비밀번호 변경) — 그 전에 보낸 확인의 답은 버리고 새 로그인의 번호를 받아 온다.
   * 계정은 그대로라 화면 데이터는 건드리지 않는다
   */
  const refreshSession = async () => {
    generation.current += 1;
    try { await ask(); } catch { /* 확인하지 못했다 — 다음 요청의 409 가 다시 묻게 한다 */ }
  };

  const updateProfile = (updatedUser) => {
    // 로그아웃한 뒤에 늦게 온 저장 응답이 사용자를 다시 만들지 않게
    // 다른 계정이 된 뒤에 온 앞 계정의 저장 응답도 받지 않는다
    setUser(prev => (prev && (!updatedUser?.id || String(updatedUser.id) === String(prev.id)) ? { ...prev, ...updatedUser } : prev));
  };

  const value = {
    user,
    loading,
    login,
    logout,
    clearLocalSession,
    refreshSession,
    updateProfile,
    isAuthenticated: !!user,
    isAdmin: user?.isAdmin || false
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
