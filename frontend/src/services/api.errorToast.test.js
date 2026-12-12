import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));

import toast from 'react-hot-toast';
import api, { errorToastId } from './api';

// 공용 응답 인터셉터의 실패 쪽 — 화면의 모든 API 오류가 여기를 지난다
const onError = api.interceptors.response.handlers.find((h) => h && h.rejected).rejected;
const fail = (error) => onError(error).catch(() => {});

beforeEach(() => vi.clearAllMocks());

describe('오류 알림은 같은 문구면 하나만 둔다 (#1298)', () => {
  test('서버가 내려가 있는 동안 되풀이되는 읽기 실패 — 매번 같은 id 로 알린다 (쌓이지 않고 갱신된다)', async () => {
    for (let i = 0; i < 5; i += 1) await fail({ message: 'Network Error' });
    const ids = toast.error.mock.calls.map(([, options]) => options.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(1);
    expect(toast.error.mock.calls[0][0]).toMatch(/서버에 연결할 수 없습니다/);
  });

  test('문구가 다르면 다른 알림이다 — 서로 가리지 않는다', async () => {
    await fail({ message: 'Network Error' });
    await fail({ response: { status: 400, data: { message: '이미지는 4장까지 붙일 수 있습니다.' } } });
    await fail({ response: { status: 502, data: {} } });
    const ids = toast.error.mock.calls.map(([, options]) => options.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[1]).toBe(errorToastId('이미지는 4장까지 붙일 수 있습니다.'));
  });

  test('알린 뒤에도 오류는 호출한 쪽으로 그대로 넘어간다', async () => {
    const error = { response: { status: 500, data: {} } };
    await expect(onError(error)).rejects.toBe(error);
  });

  // 화면이 결과를 스스로 알리는 요청 (#1402 — 비밀번호 재설정)
  test('skipErrorToast 가 걸린 요청은 여기서 알리지 않는다 — 오류는 그대로 호출한 쪽으로 넘어간다', async () => {
    const error = { response: { status: 503, data: { message: '유지보수 중입니다' } }, config: { skipErrorToast: true } };
    await expect(onError(error)).rejects.toBe(error);
    expect(toast.error).not.toHaveBeenCalled();
    // 걸리지 않은 요청은 전처럼 알린다
    await fail({ response: { status: 503, data: { message: '유지보수 중입니다' } }, config: {} });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  test('재설정 요청 둘은 skipErrorToast 로 보낸다', async () => {
    const { authAPI } = await import('./api');
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    await authAPI.verifyResetToken('t');
    await authAPI.resetPassword({ token: 't', password: 'p', confirmPassword: 'p' });
    expect(post.mock.calls).toEqual([
      ['/auth/verify-reset-token', { token: 't' }, { skipErrorToast: true }],
      ['/auth/reset-password', { token: 't', password: 'p', confirmPassword: 'p' }, { skipErrorToast: true }],
    ]);
    post.mockRestore();
  });
});
