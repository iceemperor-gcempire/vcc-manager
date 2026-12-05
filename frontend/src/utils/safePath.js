// 로그인 뒤에 돌아갈 주소는 우리 화면의 경로만 받는다 — 다른 사이트로 보내는 주소가 섞여 들어오지 않게.
// 글의 앞머리가 아니라 해석한 주소의 출처를 본다 (`//host`, `/\host`, 줄바꿈이 낀 꼴 등을 따로 세지 않는다)
export function safePath(path, fallback = '/dashboard') {
  if (typeof path !== 'string' || !path.startsWith('/')) return fallback;
  try {
    const url = new URL(path, window.location.origin);
    if (url.origin !== window.location.origin) return fallback;
    // 해석한 뒤의 경로를 다시 본다 — `/.//host` 는 같은 출처로 해석되지만 경로가 `//host` 가 되고,
    // 그 글을 그대로 주소로 쓰면 다른 사이트로 간다. 슬래시가 겹쳐 시작하는 경로는 우리 화면에 없다
    if (!url.pathname.startsWith('/') || url.pathname.startsWith('//')) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
