import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { authAPI, setUnauthorizedHandler } from '../services/api';
import { queryClient } from '../App';

// 로그인 상태 (#1417).
// 로그인은 서버가 심은 쿠키로 하고, 화면의 스크립트는 그 쿠키를 읽지 못한다.
// 로그인돼 있는지는 서버(GET /auth/me)에 물어 안다 — 화면이 따로 들고 있는 표시는 없다.

const AuthContext = createContext();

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
      // 다른 계정이 됐다(다른 탭에서 로그인) — 앞 계정의 화면 데이터를 그대로 두지 않는다
      if (shownId.current && next?.id && shownId.current !== next.id) queryClient.clear();
      shownId.current = next?.id || null;
      setUser(next);
      return 'in';
    } catch (error) {
      if (error.response?.status !== 401) throw error;
      if (generation.current !== mine) return 'stale';
      shownId.current = null;
      setUser(null);
      return 'out';
    }
  };

  useEffect(() => {
    // 서버에 닿지 못했거나 서버가 확인하지 못하면(5xx) 로그인 화면이 보인다 — 쿠키는 그대로라 새로 고치면 다시 묻는다
    ask().catch((error) => console.error('Auth check failed:', error)).finally(() => setLoading(false));

    // 어떤 요청이 401 을 받았다 — 로그인이 정말 풀렸는지 한 번 다시 묻고(겹치면 하나로), 풀렸으면 로그인 화면으로 보낸다
    setUnauthorizedHandler(() => {
      if (recheck.current) return;
      recheck.current = ask()
        .then((answer) => {
          // 'stale' — 묻는 사이에 새로 로그인했다. 옛 로그인에 대한 답으로 새 로그인을 내보내지 않는다
          if (answer !== 'out') return;
          queryClient.clear();
          if (window.location.pathname !== '/login') window.location.href = '/login';
        })
        .catch(() => { /* 확인하지 못했다 — 로그인을 지우지 않는다 */ })
        .finally(() => { recheck.current = null; });
    });
    // 이 탭으로 돌아왔을 때 다시 묻는다 — 다른 탭에서 로그아웃했거나 다른 계정으로 로그인했을 수 있다.
    // 쿠키는 탭이 함께 쓰므로, 화면에 보이는 계정과 요청이 나가는 계정이 어긋난 채로 두지 않는다
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || recheck.current) return;
      recheck.current = ask().catch(() => {}).finally(() => { recheck.current = null; });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { setUnauthorizedHandler(null); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  /** 로그인 요청이 성공한 뒤(서버가 쿠키를 심었다) 사용자를 채운다. 채우지 못하면 던진다 */
  const login = async () => {
    generation.current += 1;
    queryClient.clear();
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

  /** 서버가 이미 로그인을 끝낸 뒤(로그아웃 · 계정 삭제) 화면을 정리한다 */
  const clearLocalSession = () => {
    generation.current += 1;
    shownId.current = null;
    setUser(null);
    queryClient.clear();
  };

  const updateProfile = (updatedUser) => {
    // 로그아웃한 뒤에 늦게 온 저장 응답이 사용자를 다시 만들지 않게
    setUser(prev => (prev ? { ...prev, ...updatedUser } : prev));
  };

  const value = {
    user,
    loading,
    login,
    logout,
    clearLocalSession,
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
