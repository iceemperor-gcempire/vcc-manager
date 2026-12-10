import { describe, test, expect } from 'vitest';
import { readResetToken } from './resetToken';

const TOKEN = 'ab12'.repeat(16);

describe('readResetToken — 주소의 조각에서 재설정 토큰을 읽는다 (#1402)', () => {
  test('#token=… 에서 읽는다', () => {
    expect(readResetToken(`#token=${TOKEN}`)).toBe(TOKEN);
    expect(readResetToken(`#x=1&token=${TOKEN}`)).toBe(TOKEN);
    expect(readResetToken(`#token=${TOKEN.toUpperCase()}`)).toBe(TOKEN.toUpperCase());
  });

  test('토큰 꼴(16진수 64자)이 아니면 받지 않는다 — 아무 글이나 서버에 보내지 않는다', () => {
    for (const bad of ['', '#', '#token=', '#token=abc', `#token=${TOKEN}0`, `#token=${TOKEN.slice(1)}`, `#token=${'z'.repeat(64)}`, `#other=${TOKEN}`, `token=`, undefined, null, 5, {}]) {
      expect(readResetToken(bad)).toBeNull();
    }
  });
});
