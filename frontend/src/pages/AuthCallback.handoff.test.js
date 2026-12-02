import React, { StrictMode } from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';

// Google 로그인 뒤의 콜백 화면은 주소에서 토큰을 읽지 않는다 (#1415).
// 주소로 받은 토큰을 쓰면 남이 만든 주소를 여는 것만으로 남의 계정에 로그인된다 — 서버가 이 브라우저에 맡겨 둔 것만 꺼내 쓴다.

const login = vi.fn().mockResolvedValue(undefined);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ login }) }));
vi.mock('../services/api', () => ({ authAPI: { completeGoogleLogin: vi.fn() } }));

import { authAPI } from '../services/api';
import AuthCallback from './AuthCallback';

const open = (url) => {
  window.history.replaceState(null, '', url);
  return render(
    <StrictMode>
      <BrowserRouter>
        <Routes>
          <Route path="/auth/callback" element={<AuthCallback />} />
          <Route path="/dashboard" element={<div>dashboard</div>} />
          <Route path="/login" element={<div>login</div>} />
        </Routes>
      </BrowserRouter>
    </StrictMode>
  );
};

beforeEach(() => { vi.clearAllMocks(); });

describe('Google 로그인 콜백 화면', () => {
  test('서버에 맡겨 둔 토큰을 한 번 꺼내 로그인하고 넘어간다 (화면이 두 번 그려져도 한 번만)', async () => {
    authAPI.completeGoogleLogin.mockResolvedValue({ data: { token: 'handed.over.token' } });
    open('/auth/callback');
    await waitFor(() => expect(screen.getByText('dashboard')).toBeTruthy());
    expect(authAPI.completeGoogleLogin).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledWith('handed.over.token');
  });

  test('주소에 실린 토큰은 쓰지 않는다 — 맡겨 둔 것이 없으면 로그인하지 않는다', async () => {
    authAPI.completeGoogleLogin.mockRejectedValue({ response: { status: 401 } });
    open('/auth/callback?token=from.query.token#token=from.hash.token');
    await waitFor(() => expect(screen.getByText(/no_token/)).toBeTruthy());
    expect(login).not.toHaveBeenCalled();
  });

  test('오류로 돌아왔으면 꺼내려 하지 않는다', async () => {
    open('/auth/callback?error=auth_failed');
    await waitFor(() => expect(screen.getByText(/auth_failed/)).toBeTruthy());
    expect(authAPI.completeGoogleLogin).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  test('꺼낸 토큰으로 로그인하지 못하면 알린다', async () => {
    authAPI.completeGoogleLogin.mockResolvedValue({ data: { token: 'handed.over.token' } });
    login.mockRejectedValueOnce(new Error('rejected'));
    open('/auth/callback');
    await waitFor(() => expect(screen.getByText(/login_failed/)).toBeTruthy());
  });
});
