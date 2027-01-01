import React from 'react';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, BrowserRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';

// 재설정 화면은 주소만 보고 그린다 (#1402): 토큰은 주소의 조각(#token=…)에서 읽고, 서버에는 본문으로만 보낸다.
// 주소가 곧 어느 링크인지다 — 뒤로 · 앞으로 · 새로 고침 · 같은 탭의 다른 링크가 브라우저가 하는 대로 맞아야 한다.

vi.mock('../services/api', () => ({
  authAPI: {
    verifyResetToken: vi.fn().mockResolvedValue({ data: { valid: true } }),
    resetPassword: vi.fn().mockResolvedValue({ data: {} }),
  },
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import toast from 'react-hot-toast';
import { authAPI } from '../services/api';
import ResetPassword from './ResetPassword';

const A = 'ab12'.repeat(16);
const B = 'cd34'.repeat(16);
let seen = null; // 라우터가 아는 지금 주소
let go = null;   // 테스트가 방문 기록을 움직인다 (새 주소 · 뒤로 · 앞으로)
const Probe = () => { seen = useLocation(); go = useNavigate(); return null; };

const routes = (
  <>
    <Probe />
    <Routes>
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/reset-password/:token" element={<ResetPassword />} />
      <Route path="/forgot-password" element={<div>forgot</div>} />
      <Route path="/elsewhere" element={<div>elsewhere</div>} />
    </Routes>
  </>
);
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const open = (entry, qc = newClient()) => render(
  <QueryClientProvider client={qc}><MemoryRouter initialEntries={[entry]}>{routes}</MemoryRouter></QueryClientProvider>
);
const fill = (container, value) => {
  const [pw, confirm] = container.querySelectorAll('input[type="password"]');
  fireEvent.change(pw, { target: { value } });
  fireEvent.change(confirm, { target: { value } });
};
const submit = (container) => fireEvent.submit(container.querySelector('form'));
const typed = (container) => container.querySelector('input[type="password"]')?.value;

beforeEach(() => { vi.clearAllMocks(); seen = null; go = null; });

describe('링크 하나', () => {
  test('#token=… 으로 열면 그 토큰을 본문으로 검증하고 입력 화면을 보인다. 주소는 그대로 둔다', async () => {
    open(`/reset-password#token=${A}`);
    expect(await screen.findByText('새 비밀번호 설정')).toBeInTheDocument();
    expect(authAPI.verifyResetToken).toHaveBeenCalledTimes(1);
    expect(authAPI.verifyResetToken).toHaveBeenCalledWith(A);
    expect(seen.hash).toBe(`#token=${A}`); // 주소가 곧 어느 링크인지다 — 지우지 않는다
  });

  test('제출은 그 토큰과 입력한 비밀번호만 보내고, 성공하면 완료 화면이다', async () => {
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Abcdef1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0]).toEqual({ token: A, password: 'Abcdef1!', confirmPassword: 'Abcdef1!' });
    expect(await screen.findByText('비밀번호 변경 완료')).toBeInTheDocument();
  });

  test.each([
    ['토큰 없이 직접 들어옴', '/reset-password'],
    ['꼴이 틀린 토큰', '/reset-password#token=not-a-token'],
    ['값이 빠진 조각', '/reset-password#token'],
    ['토큰과 무관한 조각', '/reset-password#section-2'],
    ['토큰이 경로에 든 옛 링크', `/reset-password/${A}`],
    ['옛 링크에 조각까지 붙음 — 경로에 토큰이 있으면 쓰지 않는다', `/reset-password/${A}#token=${B}`],
  ])('%s: 서버에 아무것도 보내지 않고 다시 요청하라고 안내한다', async (_, entry) => {
    const { container } = open(entry);
    expect(await screen.findByText('링크 만료')).toBeInTheDocument();
    expect(container.querySelector('form')).toBeNull();
    expect(authAPI.verifyResetToken).not.toHaveBeenCalled();
    expect(authAPI.resetPassword).not.toHaveBeenCalled();
  });

  test('서버가 유효하지 않다고 하면(400) 만료 안내다', async () => {
    authAPI.verifyResetToken.mockRejectedValueOnce(Object.assign(new Error('bad'), { response: { status: 400, data: { valid: false } } }));
    open(`/reset-password#token=${A}`);
    expect(await screen.findByText('링크 만료')).toBeInTheDocument();
  });

  test('지금 확인할 수 없으면(유지보수 503 · 연결 실패) 만료라고 하지 않고, 다시 확인할 수 있다', async () => {
    authAPI.verifyResetToken.mockRejectedValueOnce(Object.assign(new Error('maintenance'), { response: { status: 503 } }));
    open(`/reset-password#token=${A}`);
    expect(await screen.findByText('잠시 뒤 다시 시도해주세요')).toBeInTheDocument();
    expect(screen.queryByText('링크 만료')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    expect(await screen.findByText('새 비밀번호 설정')).toBeInTheDocument();
    expect(authAPI.verifyResetToken).toHaveBeenCalledTimes(2);
    expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(A);
  });
});

describe('주소가 바뀌면 — 화면은 언제나 지금 주소의 링크다', () => {
  test('같은 탭에서 다른 링크를 열면 그 링크로 처음부터 다시 한다 — 앞 링크의 입력을 이어 쓰지 않고, 제출도 새 토큰이다', async () => {
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'FirstLink1!');

    await act(async () => { go(`/reset-password#token=${B}`); });
    await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(B));
    await screen.findByText('새 비밀번호 설정');
    expect(typed(container)).toBe('');
    fill(container, 'Second1!x');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0]).toEqual({ token: B, password: 'Second1!x', confirmPassword: 'Second1!x' });
  });

  test('뒤로 가면 앞 링크의 화면이고 앞 링크의 토큰으로 제출한다. 앞으로 가면 뒤 링크다 — 화면과 제출 대상이 어긋나지 않는다', async () => {
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    await act(async () => { go(`/reset-password#token=${B}`); });
    await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(B));
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Second1!x'); // 뒤 링크에 입력해 둔다

    await act(async () => { go(-1); });
    await waitFor(() => expect(seen.hash).toBe(`#token=${A}`));
    await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(A));
    await screen.findByText('새 비밀번호 설정');
    expect(typed(container)).toBe(''); // 뒤 링크의 입력이 따라오지 않는다
    fill(container, 'FirstLink1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0].token).toBe(A);

    authAPI.resetPassword.mockClear();
    await act(async () => { go(1); });
    await waitFor(() => expect(seen.hash).toBe(`#token=${B}`));
    await screen.findByText('새 비밀번호 설정');
    expect(typed(container)).toBe('');
    fill(container, 'Second1!x');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0].token).toBe(B);
  });

  test('새로 고침(같은 주소로 다시 그림)해도 그 링크의 입력 화면이다', async () => {
    const first = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    first.unmount();
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Abcdef1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0].token).toBe(A);
  });

  test.each([
    ['이름을 퍼센트로 적은 다른 링크', `#%74oken=${B}`, B],
    ['꼴이 틀린 토큰', '#token=not-a-token', null],
    ['값이 빠진 조각', '#token', null],
    ['조각을 뗀 주소', '', null],
  ])('같은 탭에서 %s 로 가면 앞 링크의 폼이 남지 않는다', async (_, hash, expectToken) => {
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'FirstLink1!');
    await act(async () => { go(`/reset-password${hash}`); });
    if (expectToken) {
      await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(expectToken));
      await screen.findByText('새 비밀번호 설정');
      expect(typed(container)).toBe('');
    } else {
      expect(await screen.findByText('링크 만료')).toBeInTheDocument();
      expect(container.querySelector('form')).toBeNull();
      expect(authAPI.verifyResetToken).toHaveBeenCalledTimes(1);
    }
    expect(authAPI.resetPassword).not.toHaveBeenCalled();
  });

  test('다른 화면에 갔다 뒤로 돌아오면 그 링크의 화면이다', async () => {
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    await act(async () => { go('/elsewhere'); });
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
    await act(async () => { go(-1); });
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Abcdef1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0].token).toBe(A);
  });

  test('실제 브라우저 라우터: 조각만 바뀐 이동(같은 문서)에서도 새 링크의 화면이 된다', async () => {
    window.history.replaceState(null, '', `/reset-password#token=${A}`);
    const { container } = render(<QueryClientProvider client={newClient()}><BrowserRouter>{routes}</BrowserRouter></QueryClientProvider>);
    await screen.findByText('새 비밀번호 설정');
    expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(A);
    fill(container, 'FirstLink1!');
    // 같은 탭에서 다른 링크를 열면 브라우저는 문서를 다시 받지 않고 방문 기록을 하나 더한 뒤 popstate 를 낸다
    await act(async () => {
      window.history.pushState(null, '', `/reset-password#token=${B}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenLastCalledWith(B));
    await screen.findByText('새 비밀번호 설정');
    expect(typed(container)).toBe('');
    expect(window.location.hash).toBe(`#token=${B}`);
    window.history.replaceState(null, '', '/');
  });
});

describe('조각이 같아도 경로가 다르면 다른 화면이다', () => {
  test('완료한 뒤 옛 형식의 주소(같은 조각)에 갔다 돌아와도 앞의 완료 화면이 남지 않는다', async () => {
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Abcdef1!');
    submit(container);
    expect(await screen.findByText('비밀번호 변경 완료')).toBeInTheDocument();

    await act(async () => { go(`/reset-password/old-link#token=${A}`); });
    expect(await screen.findByText('링크 만료')).toBeInTheDocument();
    expect(screen.queryByText('비밀번호 변경 완료')).not.toBeInTheDocument();

    await act(async () => { go(-1); });
    await screen.findByText('새 비밀번호 설정'); // 다시 그 링크의 처음 화면 — 완료 상태를 이어 쓰지 않는다
    expect(screen.queryByText('비밀번호 변경 완료')).not.toBeInTheDocument();
  });

  test('옛 형식의 주소에 있는 동안, 앞 화면에서 낸 제출의 응답이 와도 알리지 않는다', async () => {
    let finish;
    authAPI.resetPassword.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ data: {} }); }));
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Abcdef1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    await act(async () => { go(`/reset-password/old-link#token=${A}`); });
    await screen.findByText('링크 만료');
    await act(async () => { finish(); });
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByText('비밀번호 변경 완료')).not.toBeInTheDocument();
  });
});

describe('오프라인 — 미뤄 두지 않는다', () => {
  beforeEach(() => { onlineManager.setOnline(false); });
  afterEach(() => { onlineManager.setOnline(true); });

  test('검증을 미루지 않고 바로 시도한다 — 실패하면 입력 화면이 아니라 "잠시 뒤 다시 시도"다', async () => {
    authAPI.verifyResetToken.mockRejectedValueOnce(new Error('Network Error'));
    const { container } = open(`/reset-password#token=${A}`);
    expect(await screen.findByText('잠시 뒤 다시 시도해주세요')).toBeInTheDocument();
    expect(authAPI.verifyResetToken).toHaveBeenCalledTimes(1);
    expect(container.querySelector('form')).toBeNull(); // 검증 없이 입력 화면이 열리지 않는다
  });

  test('제출도 미루지 않는다 — 바로 시도해 실패로 끝나고, 캐시에 토큰 · 비밀번호가 남지 않는다', async () => {
    onlineManager.setOnline(true);
    const qc = newClient();
    const { container } = open(`/reset-password#token=${A}`, qc);
    await screen.findByText('새 비밀번호 설정');
    onlineManager.setOnline(false);
    authAPI.resetPassword.mockRejectedValueOnce(new Error('Network Error'));
    fill(container, 'Abcdef1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1)); // 미뤄 두면 호출되지 않는다
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const pending = qc.getMutationCache().getAll().filter((m) => m.state.status === 'pending' || m.state.isPaused);
      expect(pending).toHaveLength(0);
      expect(JSON.stringify(qc.getMutationCache().getAll().map((m) => m.state.variables))).not.toContain('Abcdef1!');
    });
  });
});

describe('진행 중인 요청 — 다른 링크의 화면에 섞이지 않는다', () => {
  test('앞 링크에서 낸 제출은 앞 링크의 토큰으로만 나가고, 그 결과가 새 링크의 화면을 바꾸지 않는다', async () => {
    let finishFirst;
    authAPI.resetPassword.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = () => resolve({ data: {} }); }));
    const { container } = open(`/reset-password#token=${A}`);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'FirstLink1!');
    submit(container);
    await waitFor(() => expect(authAPI.resetPassword).toHaveBeenCalledTimes(1));
    expect(authAPI.resetPassword.mock.calls[0][0]).toEqual({ token: A, password: 'FirstLink1!', confirmPassword: 'FirstLink1!' });

    await act(async () => { go(`/reset-password#token=${B}`); });
    await screen.findByText('새 비밀번호 설정');
    expect(container.querySelector('button[type="submit"]')).not.toBeDisabled(); // 앞 제출 때문에 잠기지 않는다
    await act(async () => { finishFirst(); });
    expect(screen.queryByText('비밀번호 변경 완료')).not.toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(authAPI.resetPassword).toHaveBeenCalledTimes(1);
  });

  test('앞 화면의 검증이 늦게 끝나도(같은 캐시) 새 화면은 자기 검증만 따른다 — 같은 토큰으로 다시 들어와도', async () => {
    const qc = newClient();
    let failFirst;
    authAPI.verifyResetToken.mockImplementationOnce(() => new Promise((_, reject) => { failFirst = () => reject(Object.assign(new Error('bad'), { response: { status: 400 } })); }));
    const first = open(`/reset-password#token=${A}`, qc);
    await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenCalledTimes(1));
    first.unmount(); // 검증 응답이 오기 전에 화면을 떠난다

    open(`/reset-password#token=${A}`, qc);
    await waitFor(() => expect(authAPI.verifyResetToken).toHaveBeenCalledTimes(2)); // 앞 화면의 요청을 이어받지 않는다
    await act(async () => { failFirst(); });
    expect(await screen.findByText('새 비밀번호 설정')).toBeInTheDocument();
    expect(screen.queryByText('링크 만료')).not.toBeInTheDocument();
  });
});

describe('캐시에 토큰 · 비밀번호를 남기지 않는다', () => {
  const kept = (qc) => JSON.stringify({
    queries: qc.getQueryCache().getAll().map((q) => ({ key: q.queryKey, data: q.state.data, error: q.state.error && { ...q.state.error, message: q.state.error.message } })),
    mutations: qc.getMutationCache().getAll().map((m) => ({ v: m.state.variables, d: m.state.data, error: m.state.error && { ...m.state.error, message: m.state.error.message } })),
  });

  test('검증 성공 · 검증 실패(503) 모두 요청 본문이 든 응답 · 오류 객체를 두지 않는다', async () => {
    for (const outcome of ['ok', 'fail']) {
      const qc = newClient();
      if (outcome === 'ok') authAPI.verifyResetToken.mockResolvedValueOnce({ data: { valid: true }, config: { data: JSON.stringify({ token: A }) } });
      else authAPI.verifyResetToken.mockRejectedValueOnce(Object.assign(new Error('maintenance'), { response: { status: 503 }, config: { data: JSON.stringify({ token: A }) } }));
      const view = open(`/reset-password#token=${A}`, qc);
      await screen.findByText(outcome === 'ok' ? '새 비밀번호 설정' : '잠시 뒤 다시 시도해주세요');
      expect(kept(qc)).toContain('verifyResetToken');
      expect(kept(qc)).not.toContain(A);
      view.unmount();
    }
  });

  test('제출이 실패해도 토큰 · 새 비밀번호가 남지 않고, 서버가 준 문구로 알린다', async () => {
    authAPI.resetPassword.mockRejectedValueOnce(Object.assign(new Error('maintenance'), { response: { status: 503, data: { message: '유지보수 중입니다' } }, config: { data: JSON.stringify({ token: A, password: 'Abcdef1!' }) } }));
    const qc = newClient();
    const { container } = open(`/reset-password#token=${A}`, qc);
    await screen.findByText('새 비밀번호 설정');
    fill(container, 'Abcdef1!');
    submit(container);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('유지보수 중입니다'));
    await waitFor(() => { expect(kept(qc)).not.toContain(A); expect(kept(qc)).not.toContain('Abcdef1!'); });
    expect(screen.getByText('새 비밀번호 설정')).toBeInTheDocument(); // 입력 화면에 그대로 — 다시 낼 수 있다
  });
});
