// 로그인 뒤에 돌아갈 주소는 우리 화면의 경로만 받는다 — 다른 사이트로 보내는 주소가 섞여 들어오지 않게.
// 글의 앞머리가 아니라 해석한 주소의 출처를 본다 (`//host`, `/\host`, 줄바꿈이 낀 꼴 등을 따로 세지 않는다)
export function safePath(path, fallback = '/dashboard') {
  if (typeof path !== 'string' || !path.startsWith('/')) return fallback;
  try {
    const url = new URL(path, window.location.origin);
    if (url.origin !== window.location.origin) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
