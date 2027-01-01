// 관리자 지정 목록 (#1413 · #1454) — 환경 변수 `ADMIN_EMAILS` 를 읽는 곳은 이 파일 하나다.
//
// 목록은 쉼표로 나눈 메일 주소다. 앞뒤 공백을 떼고 소문자로 맞춰 견준다 (계정의 주소는 소문자로 저장된다).
// 부를 때마다 환경 변수를 다시 읽는다 — 값을 담아 두지 않는다.
// 목록에 있다는 것만으로 관리자가 되지 않는다: 관리자 표시는 메일의 주인임이 확인된 계정에만 켜진다 (models/User 의 updateAdminStatus).

/** 지정 목록 — 소문자로 맞춘 주소들. 비어 있을 수 있다 */
function adminEmailList() {
  return (process.env.ADMIN_EMAILS || '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);
}

/** 그 주소가 지정 목록에 있는가 (대소문자를 가리지 않는다). 빈 주소는 목록에 없는 것이다 */
function isListedAdminEmail(email) {
  return adminEmailList().includes(String(email || '').toLowerCase());
}

module.exports = { adminEmailList, isListedAdminEmail };
