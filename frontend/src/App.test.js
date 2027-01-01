import React from 'react';
import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import App from './App';

const auth = vi.hoisted(() => ({ user: null, loading: false }));
vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => auth,
}));
vi.mock('./components/Header', () => ({ default: () => null }));
vi.mock('./components/Sidebar', () => ({ default: () => null }));
vi.mock('./components/common/CommandPalette', () => ({ default: () => null }));
vi.mock('./components/common/UpdateNoticeDialog', () => ({ default: () => null }));
vi.mock('./pages/Dashboard', () => ({ default: () => '대시보드 화면' }));
vi.mock('./pages/Login', () => ({ default: () => '로그인 화면' }));

test('로그인한 사용자는 잘못된 주소에서 대시보드로 돌아갈 수 있다', () => {
  auth.user = { isAdmin: false };
  window.history.replaceState(null, '', '/history?unknown=1');
  render(<App />);
  expect(screen.getByText('페이지를 찾을 수 없습니다')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: '대시보드로 이동' }));
  expect(screen.getByText('대시보드 화면')).toBeVisible();
  expect(window.location.pathname).toBe('/dashboard');
});

test('로그인 전에는 없는 주소도 기존 인증 절차를 거친다', () => {
  auth.user = null;
  window.history.replaceState(null, '', '/unknown/nested');
  render(<App />);
  expect(screen.getByText('로그인 화면')).toBeVisible();
  expect(window.location.pathname).toBe('/login');
});
