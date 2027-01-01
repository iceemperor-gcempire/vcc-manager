const fs = require('fs');
const path = require('path');
const { visionInstructions } = require('../../scripts/vision-instructions');
const replacements = require('../../scripts/vision-instruction-replacements.json');

test('관리자가 적은 내용과 줄바꿈은 그대로 두고 기존 문장만 한 번 갱신한다', () => {
  for (const [original, updated] of Object.entries(replacements)) {
    const wrap = line => `직접 쓴 지침\r\n${line}\n추가 설명: ${original}\n`;
    expect(visionInstructions(wrap(original))).toBe(wrap(updated));
    expect(visionInstructions(wrap(updated))).toBe(wrap(updated));
  }
  for (const v of [null, undefined, '', 'constructor', '수정된 지침']) expect(visionInstructions(v)).toBe(v);
});

test('배포 작업판은 이미지 수신 여부를 단정하지 않는다', () => {
  const root = path.join(__dirname, '../../workboards');
  for (const file of fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.json'))) {
    const { workboard } = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    const text = workboard.promptGeneratorInstructions || '';
    expect(visionInstructions(text)).toBe(text);
    expect(text).not.toMatch(/너는 .*?(?:볼 수 없다|보거나 들을 수 없다)/);
  }
});
