import React, { createContext, useContext, useState, useEffect } from 'react';
import Cookies from 'js-cookie';
import toast from 'react-hot-toast';
import { authAPI } from '../services/api';
import { queryClient } from '../App';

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

  useEffect(() => {
    checkAuth();
  }, []);

  // 서버가 "틀린 토큰"이라고 답했을 때만 로그인을 지운다. 그것도 그 요청에 실었던 토큰이 지금의 토큰일 때만이다 —
  // 옛 토큰으로 보낸 요청의 401 이 늦게 와서 새 로그인을 지우지 않게 (#1413)
  const dropTokenIfRejected = (error, sentToken) => {
    if (error.response?.status === 401 && Cookies.get('token') === sentToken) Cookies.remove('token');
  };

  const checkAuth = async () => {
    const token = Cookies.get('token');
    try {
      if (token) {
        const response = await authAPI.getProfile();
        // 응답을 기다리는 사이 로그인이 바뀌었으면(다른 계정으로 로그인 · 로그아웃) 이 응답은 버린다
        if (Cookies.get('token') === token) setUser(response.data.user);
      }
    } catch (error) {
      // 서버에 닿지 못했거나 서버가 확인하지 못한 경우(5xx)에는 쿠키를 두므로, 새로 고치면 다시 로그인돼 있다
      console.error('Auth check failed:', error);
      dropTokenIfRejected(error, token);
    } finally {
      setLoading(false);
    }
  };

  const login = async (token) => {
    Cookies.set('token', token, { expires: 7 });

    queryClient.clear();

    try {
      const response = await authAPI.getProfile();
      if (Cookies.get('token') === token) setUser(response.data.user);
    } catch (error) {
      console.error('❌ Failed to fetch profile after login:', error);
      dropTokenIfRejected(error, token);
      throw error;
    }
  };

  // 로그아웃은 이 브라우저의 로그인만 끊는다 (#1413) — 서버가 이 토큰을 못 쓰게 한 뒤에 화면을 정리한다.
  // 서버가 처리하지 못했으면(연결 실패 · 5xx) 지웠다고 믿게 두지 않고 알린다. 다시 누르면 된다.
  // 토큰이 이미 못 쓰는 것이어서 401 이 온 경우는 끊을 것이 없으니 그대로 정리한다
  const logout = async () => {
    try {
      await authAPI.logout();
    } catch (error) {
      if (error.response?.status !== 401) {
        console.error('Logout error:', error);
        toast.error('로그아웃을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
        return false;
      }
    }
    clearLocalSession();
    return true;
  };

  /** 서버에 묻지 않고 이 브라우저의 로그인만 정리한다 — 계정을 지운 뒤처럼 서버 쪽에 끊을 것이 없을 때 */
  const clearLocalSession = () => {
    setUser(null);
    Cookies.remove('token');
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