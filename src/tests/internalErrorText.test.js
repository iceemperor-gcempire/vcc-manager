/**
 * 일반 사용자가 받는 500 응답에는 잡은 오류의 문구를 싣지 않는다 (#1460)
 *
 * 라우트 파일을 읽어, 500 으로 답할 수 있는 줄(`status(500)` · `status(… || 500)`)에 잡은 오류의 문구(`error.message`)가
 * 그대로 들어가는 곳이 없는지 본다. 500 일 때만 일반 문구로 바꾸는 줄(`status === 500 ? internalErrorMessage(…) : …`)은 지난다.
 * 관리자 전용 라우트(정의 줄에 `requireAdmin` 이 있는 것)는 보지 않는다 — 관리자는 서버 점검 · 백업의 실패 까닭을 본다.
 * `routes/chat.js` 는 보지 않는다 (채팅 탭 작업이 고친다).
 */
const fs = require('fs');
const path = require('path');
const { internalErrorMessage, INTERNAL_ERROR_MESSAGE } = require('../utils/internalError');

const ROUTES = path.join(__dirname, '..', 'routes');
const MESSAGE = /\b(error|err|e)\.message\b/;
const LOG_LINE = /console\.|logError|logWarn|errorMessage\(/;
const ROUTE_START = /^router\.(get|post|put|patch|delete)\(/;

/** 그 줄에 가장 가까운 앞쪽(6줄 안)의 `status(…)` 안의 글 */
const nearestStatus = (lines, at) => {
  for (let i = at; i >= Math.max(at - 6, 0); i -= 1) {
    const found = /status\(([^)]*)\)/.exec(lines[i]);
    if (found) return found[1].trim();
  }
  return null;
};
/** 그 줄이 든 라우트의 정의 (시작 줄과 다음 줄) */
const routeOf = (lines, at) => {
  for (let i = at; i >= 0; i -= 1) if (ROUTE_START.test(lines[i])) return `${lines[i]} ${lines[i + 1] || ''}`;
  return '';
};

describe('라우트 파일 — 일반 사용자의 500 응답에 잡은 오류의 문구가 없다 (소스 검사)', () => {
  const files = fs.readdirSync(ROUTES).filter((name) => name.endsWith('.js') && name !== 'chat.js');
  const offenders = [];
  let helperCalls = 0;
  for (const name of files) {
    const lines = fs.readFileSync(path.join(ROUTES, name), 'utf8').split('\n');
    lines.forEach((line, at) => {
      helperCalls += (line.match(/internalErrorMessage\(/g) || []).length;
      if (!MESSAGE.test(line) || LOG_LINE.test(line)) return;
      const status = nearestStatus(lines, at);
      // 500 으로 답할 수 있는 줄: 글자 그대로 500 이거나, 오류에 적힌 값이 없을 때 500 을 쓰는 식
      if (status !== '500' && !/\|\| *500\b/.test(status || '') && status !== 'status') return;
      if (status === 'status' && !/status === 500 \? internalErrorMessage\(/.test(line)) { offenders.push(`${name}:${at + 1}`); return; }
      if (status === 'status') return;
      if (routeOf(lines, at).includes('requireAdmin')) return;
      offenders.push(`${name}:${at + 1}`);
    });
  }

  test('라우트 파일을 읽었다', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files).not.toContain('chat.js');
  });

  test('그런 줄이 없다', () => {
    expect(offenders).toEqual([]);
  });

  test('라우트 파일들이 공용 함수를 82번 이상 부른다 (바꾼 곳의 수)', () => {
    expect(helperCalls).toBeGreaterThanOrEqual(82);
  });
});

describe('공용 함수', () => {
  test('오류를 로그에 남기고, 오류의 문구가 아닌 일반 문구를 돌려준다', () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    const text = internalErrorMessage(new Error('Cast to ObjectId failed for value "x" at path "_id" for model "Secret"'));
    expect(text).toBe('Internal Server Error');
    expect(text).toBe(INTERNAL_ERROR_MESSAGE);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  test.each([[null], [undefined], ['글'], [{}]])('오류 객체가 아닌 값(%p)을 받아도 던지지 않고 일반 문구를 돌려준다', (value) => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(internalErrorMessage(value)).toBe('Internal Server Error');
    logged.mockRestore();
  });
});
