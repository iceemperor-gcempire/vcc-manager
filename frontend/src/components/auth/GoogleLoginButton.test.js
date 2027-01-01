import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Google 버튼은 서버가 쓴다고 알려 준 설치본에서만 보인다 (#1416)
vi.mock('../../services/api', () => ({ authAPI: { getStatus: vi.fn() } }));

import { authAPI } from '../../services/api';
import GoogleLoginButton from './GoogleLoginButton';

const open = () => render(
  <QueryClientProvider client={new QueryClient()}><GoogleLoginButton label="Google로 로그인" /></QueryClientProvider>
);

beforeEach(() => vi.clearAllMocks());

describe('Google 로그인 버튼', () => {
  test('서버가 쓴다고 하면 보인다', async () => {
    authAPI.getStatus.mockResolvedValue({ data: { googleLogin: true } });
    open();
    await waitFor(() => expect(screen.getByText('Google로 로그인')).toBeTruthy());
  });

  test.each([
    ['쓰지 않는다고 함', () => Promise.resolve({ data: { googleLogin: false } })],
    ['항목이 없음 (옛 서버)', () => Promise.resolve({ data: {} })],
    ['참이 아닌 다른 값', () => Promise.resolve({ data: { googleLogin: 'true' } })],
    ['알아내지 못함', () => Promise.reject(new Error('down'))],
  ])('%s → 보이지 않는다', async (name, answer) => {
    authAPI.getStatus.mockImplementation(answer);
    open();
    await waitFor(() => expect(authAPI.getStatus).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Google로 로그인')).toBeNull();
  });

  test('답을 받기 전에는 보이지 않는다', () => {
    authAPI.getStatus.mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.queryByText('Google로 로그인')).toBeNull();
  });
});
