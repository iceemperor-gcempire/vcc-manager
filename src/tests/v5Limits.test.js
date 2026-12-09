/**
 * v5 에 넣은 크기 · 개수 제한 (#1409, #1468) — 소스에 적힌 값을 본다
 */
const fs = require('fs');
const path = require('path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', '..', ...parts), 'utf8');

describe('작업판 목록의 개수 상한 (#1468)', () => {
  test('목록 화면이 청하는 수를 서버가 자르지 않는다', () => {
    const route = read('src', 'routes', 'workboards.js');
    const max = Number(/const WORKBOARD_LIST_MAX = (\d+);/.exec(route)[1]);
    expect(route).toContain('Math.min(parsedLimit, WORKBOARD_LIST_MAX)');
    const page = read('frontend', 'src', 'pages', 'WorkboardCatalogPage.js');
    const asked = [...page.matchAll(/limit: (\d+)/g)].map((m) => Number(m[1]));
    expect(asked.length).toBeGreaterThan(0);
    for (const limit of asked) expect(limit).toBeLessThanOrEqual(max);
  });
});

describe('모델 서버에서 받아 오는 결과 파일의 크기 상한', () => {
  test('comfyUIService 에서 응답을 통째로 받는(arraybuffer) 요청마다 상한(1GB)이 걸려 있다', () => {
    const service = read('src', 'services', 'comfyUIService.js');
    expect(service).toContain('const RESULT_FILE_MAX_BYTES = 1024 * 1024 * 1024;');
    const downloads = service.match(/responseType: 'arraybuffer'[^)]*\)/g) || [];
    expect(downloads.length).toBeGreaterThanOrEqual(3);
    for (const call of downloads) expect(call).toContain('maxContentLength: RESULT_FILE_MAX_BYTES');
  });
});
