import { describe, test, expect } from 'vitest';
import { safePath } from './safePath';

// 로그인 뒤에 돌아갈 주소는 우리 화면의 경로만 받는다
describe('safePath', () => {
  test.each([['/projects', '/projects'], ['/projects/1?tab=a#x', '/projects/1?tab=a#x'], ['/', '/']])('우리 경로 %s → 그대로', (path, expected) => {
    expect(safePath(path)).toBe(expected);
  });

  test.each([undefined, null, '', 5, {}, 'projects', 'https://evil.example.com/x', '//evil.example.com', '/\\evil.example.com', '/\t/evil.example.com', 'javascript:alert(1)', '/.//evil.example.com', '/x/..//evil.example.com', '/%2e//evil.example.com', '/./\\evil.example.com'])(
    '%s → 기본 주소', (path) => {
      expect(safePath(path)).toBe('/dashboard');
    });

  test('돌려준 주소는 다시 넣어도 같은 주소다 — 그대로 주소로 써도 우리 사이트 안이다', () => {
    for (const path of ['/projects', '/a/../b', '/a/./b?x=1', '/.//evil.example.com', '/x/..//evil.example.com']) {
      const out = safePath(path);
      expect(new URL(out, window.location.origin).origin).toBe(window.location.origin);
      expect(out.startsWith('//')).toBe(false);
      expect(safePath(out)).toBe(out);
    }
  });

  test('기본 주소를 바꿀 수 있다', () => { expect(safePath(undefined, '/home')).toBe('/home'); });
});
