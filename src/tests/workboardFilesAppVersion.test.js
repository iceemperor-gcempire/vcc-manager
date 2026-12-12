/**
 * #1497 — 배포용 판 파일(workboards/**)은 앱의 major 와 같은 appVersion 을 적는다.
 *
 * major 가 다르면 동기화 도구(scripts/sync-workboards.js)는 판을 건너뛰고, 화면의 가져오기는
 * "호환되지 않을 수 있습니다" 경고를 붙인다. v5.0.0 에서 앱 major 만 올리고 판 파일은 4.x 로 두어,
 * 배포 뒤 작업판 갱신이 모두 건너뛰어졌다. 앱 major 를 올리고 판 파일을 잊으면 여기서 실패한다.
 * 판 파일을 올리기 전에 appVersion 만 바꾼 사본으로 새 버전 서버에서 동기화 dry-run 을 돌린다 (workboards/README.md "갱신 규칙").
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const BOARD_DIR = path.join(ROOT, 'workboards');
const APP_MAJOR = Number(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version.split('.')[0]);

function jsonFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsonFiles(p));
    else if (entry.name.endsWith('.json')) out.push(p);
  }
  return out.sort();
}

const files = jsonFiles(BOARD_DIR);

describe('배포용 판 파일의 appVersion (#1497)', () => {
  test('앱 major 를 읽었고, 판 파일을 찾아낸다', () => {
    expect(Number.isInteger(APP_MAJOR)).toBe(true);
    expect(APP_MAJOR).toBeGreaterThan(0);
    // 찾는 방법이 판 파일을 하나도 못 찾으면 아래 검사는 아무것도 증명하지 못한다
    expect(files.length).toBeGreaterThan(0);
  });

  test.each(files.map((f) => [path.relative(ROOT, f), f]))('%s — 판 내보내기 파일이고 appVersion.major 가 앱 major 와 같다', (_rel, file) => {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(data.workboard).toEqual(expect.objectContaining({ name: expect.any(String) }));
    expect(data.appVersion).toEqual({ major: expect.any(Number), minor: expect.any(Number) });
    expect(data.appVersion.major).toBe(APP_MAJOR);
  });
});
