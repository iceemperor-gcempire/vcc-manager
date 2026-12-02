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

  const checkAuth = async () => {
    try {
      const token = Cookies.get('token');
      if (token) {
        const response = await authAPI.getProfile();
        setUser(response.data.user);
      }
    } catch (error) {
      console.error('Auth check failed:', error);
      // 토큰이 틀렸다고 서버가 답했을 때만 지운다 — 서버에 닿지 못했거나 서버가 확인하지 못한 것(5xx)으로 로그인을 지우지 않는다
      if (error.response?.status === 401) Cookies.remove('token');
    } finally {
      setLoading(false);
    }
  };

  const login = async (token) => {
    Cookies.set('token', token, { expires: 7 });

    queryClient.clear();

    try {
      const response = await authAPI.getProfile();
      setUser(response.data.user);
    } catch (error) {
      console.error('❌ Failed to fetch profile after login:', error);
      if (error.response?.status === 401) Cookies.remove('token');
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