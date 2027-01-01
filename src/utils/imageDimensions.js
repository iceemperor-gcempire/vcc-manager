// 방향 검사와 모델별 크기 변환에 같은 문법을 쓴다. auto와 화면비는 호출자가 처리한다.
function parseSize(value) {
  const match = /^(\d+)\s*[xX]\s*(\d+)$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  return Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0 ? { w, h } : null;
}
module.exports = { parseSize };
