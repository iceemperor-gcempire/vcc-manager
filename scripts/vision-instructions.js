// #1583: 기존 판의 내보내기 JSON에서 알려진 안내 문장만 바꾼다.
// stdin: 작업판 1개 export. stdout: PUT /api/workboards/:id 본문. 바뀔 내용이 없으면 출력 없음.
const replacements = require('./vision-instruction-replacements.json');

function visionInstructions(text) {
  if (!text) return text;
  return text.split(/(\r?\n)/).map(line => Object.hasOwn(replacements, line) ? replacements[line] : line).join('');
}

if (require.main === module) {
  const { workboard } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const before = workboard.promptGeneratorInstructions;
  const after = visionInstructions(before);
  if (after !== before) process.stdout.write(JSON.stringify({ promptGeneratorInstructions: after }));
}

module.exports = { visionInstructions };
