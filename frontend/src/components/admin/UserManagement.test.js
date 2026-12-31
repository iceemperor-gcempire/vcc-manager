import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import { adminAPI } from '../../services/api';
import UserManagement from './UserManagement';

vi.mock('../../services/api', () => ({ adminAPI: {
  getUsers: vi.fn(), approveUser: vi.fn(), rejectUser: vi.fn(), deleteUser: vi.fn(),
} }));

test.each([['승인', 'approveUser'], ['거절', 'rejectUser']])('대기 계정만 %s할 수 있다', async (label, method) => {
  const users = ['approved', 'pending'].map((approvalStatus) => ({ _id: approvalStatus, approvalStatus }));
  adminAPI.getUsers.mockResolvedValue({ data: { users, pagination: { total: 2 } } });
  render(<QueryClientProvider client={new QueryClient()}><UserManagement /></QueryClientProvider>);
  const button = await screen.findByRole('button', { name: label });
  expect(getComputedStyle(button.closest('td')).position).toBe('sticky');
  fireEvent.click(button);
  await waitFor(() => expect(adminAPI[method].mock.calls[0][0]).toBe('pending'));
  expect(adminAPI.deleteUser).not.toHaveBeenCalled();
});
