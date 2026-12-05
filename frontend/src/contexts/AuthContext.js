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

  /** 서버에 물어 사용자를 채운다. 401 이면 로그인돼 있지 않은 것이다. 그 밖의 실패는 던진다 */
  const ask = async () => {
    const mine = generation.current;
    try {
      const response = await authAPI.getProfile();
      if (generation.current === mine) setUser(response.data.user);
      return true;
    } catch (error) {
      if (error.response?.status !== 401) throw error;
      if (generation.current === mine) setUser(null);
      return false;
    }
  };

  useEffect(() => {
    // 서버에 닿지 못했거나 서버가 확인하지 못하면(5xx) 로그인 화면이 보인다 — 쿠키는 그대로라 새로 고치면 다시 묻는다
    ask().catch((error) => console.error('Auth check failed:', error)).finally(() => setLoading(false));

    // 어떤 요청이 401 을 받았다 — 로그인이 정말 풀렸는지 한 번 다시 묻고(겹치면 하나로), 풀렸으면 로그인 화면으로 보낸다
    setUnauthorizedHandler(() => {
      if (recheck.current) return;
      recheck.current = ask()
        .then((loggedIn) => {
          if (loggedIn) return;
          queryClient.clear();
          if (window.location.pathname !== '/login') window.location.href = '/login';
        })
        .catch(() => { /* 확인하지 못했다 — 로그인을 지우지 않는다 */ })
        .finally(() => { recheck.current = null; });
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  /** 로그인 요청이 성공한 뒤(서버가 쿠키를 심었다) 사용자를 채운다. 채우지 못하면 던진다 */
  const login = async () => {
    generation.current += 1;
    queryClient.clear();
    const loggedIn = await ask();
    if (!loggedIn) throw new Error('로그인 상태를 확인하지 못했습니다');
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
    setUser(null);
    queryClient.clear();
  };

  const updateProfile = (updatedUser) => {
    setUser(prev => ({ ...prev, ...updatedUser }));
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
