/**
 * 오류 문구의 서버 주소 가리기 (#1342).
 * 예시 주소는 문서용 대역(192.0.2.0/24, 2001:db8::/32) · 예약 이름(.test · .invalid)만 쓴다.
 */
const { hideAddresses, ADDRESS_MASK: M } = require('../utils/hideAddresses');

describe('hideAddresses', () => {
  test.each([
    ['connect ECONNREFUSED 192.0.2.10:8188', `connect ECONNREFUSED ${M}`],
    ['request to http://llm.example.test:8000/v1/chat/completions failed, reason: socket hang up', `request to ${M} failed, reason: socket hang up`],
    ['LLM 서버 오류 (502): upstream https://192.0.2.7/v1/responses?x=1 timed out', `LLM 서버 오류 (502): upstream ${M} timed out`],
    ['getaddrinfo ENOTFOUND comfy.example.invalid', `getaddrinfo ENOTFOUND ${M}`],
    ['connect ECONNREFUSED localhost:6379', `connect ECONNREFUSED ${M}`],
    ['connect ETIMEDOUT [2001:db8::1]:443', `connect ETIMEDOUT ${M}`],
    ['ws://192.0.2.3:8188/ws 연결 실패 (192.0.2.3)', `${M} 연결 실패 (${M})`],
    ['(http://a.example.test/x) 와 "http://b.example.test/y"', `(${M}) 와 "${M}"`],
    ['GET http://[2001:db8::1]:8080/v1/models 실패', `GET ${M} 실패`],
    ['connect ECONNREFUSED ::1:6379', `connect ECONNREFUSED ${M}`],
    ['getaddrinfo ENOTFOUND comfy', `getaddrinfo ENOTFOUND ${M}`],
    ['connect ECONNREFUSED redis.example.test:6379 (재시도 3)', `connect ECONNREFUSED ${M} (재시도 3)`],
    ['connect ECONNREFUSED 2001:db8::7', `connect ECONNREFUSED ${M}`],
  ])('%s', (given, expected) => {
    expect(hideAddresses(given)).toBe(expected);
  });

  test.each([
    'LLM 서버에서 빈 응답을 반환했습니다.',
    '지원하지 않는 값입니다: 길이 = 362',
    'Request failed with status code 429',
    '버전 1.2.3 은 지원하지 않습니다 (3.10 이상)',
    'context length 131072 exceeded: 140000 tokens',
    'read ECONNRESET',
    'GET http:// 실패',
    'read ECONNRESET while reading the response',
    'connect ETIMEDOUT after 30000ms',
    'ECONNRESET : upstream closed',
  ])('주소가 없는 문구는 그대로: %s', (text) => {
    expect(hideAddresses(text)).toBe(text);
  });

  test('문자열이 아닌 값도 받는다', () => {
    expect(hideAddresses(undefined)).toBe('');
    expect(hideAddresses(null)).toBe('');
    expect(hideAddresses(new Error('connect ECONNREFUSED 192.0.2.10:1'))).toBe(`Error: connect ECONNREFUSED ${M}`);
    expect(hideAddresses(42)).toBe('42');
  });

  test('이미 가린 문구를 다시 넣어도 같다', () => {
    const once = hideAddresses('connect ECONNREFUSED 192.0.2.10:8188 via http://x.example.test');
    expect(hideAddresses(once)).toBe(once);
  });
});
