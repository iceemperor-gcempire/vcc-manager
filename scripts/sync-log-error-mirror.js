#!/usr/bin/env node
// 오류 출력 유틸의 MCP 서버용 사본을 만든다 (#1410).
//
// 백엔드(src/utils/logError.js, CommonJS)와 MCP 서버(ESM, 따로 빌드되는 이미지)는 파일을 함께 쓸 수 없어
// 사본을 둔다. 손으로 고치지 말고 백엔드 파일을 고친 뒤 이 스크립트를 다시 돌린다.
//
//   node scripts/sync-log-error-mirror.js
//
// 어긋나면 src/tests/logCallShape.test.js 가 실패한다 (만든 결과 ↔ 디스크 비교).

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'src/utils/logError.js');
const TARGET = path.join(ROOT, 'mcp-server/src/utils/logError.js');

const HEADER = `// generated — 수정 금지. source: src/utils/logError.js (#1410)
// 재생성: node scripts/sync-log-error-mirror.js
`;

function render() {
  const source = fs.readFileSync(SOURCE, 'utf8');
  const exported = source.match(/^module\.exports = (\{[^}]*\});\n$/m);
  if (!exported) throw new Error('src/utils/logError.js 의 마지막 줄이 module.exports = { … }; 꼴이 아니다');
  if (/\brequire\(/.test(source)) throw new Error('src/utils/logError.js 는 다른 모듈을 불러오지 않아야 사본을 만들 수 있다');
  return HEADER + source.replace(exported[0], `export ${exported[1]};\n`);
}

if (require.main === module) {
  fs.writeFileSync(TARGET, render());
  console.log(`쓴 파일: ${path.relative(ROOT, TARGET)}`);
}

module.exports = { render, TARGET };
