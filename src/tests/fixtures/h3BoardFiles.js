const fs = require('fs');
const path = require('path');

// 배포 중인 판과 기존 설치에 남아 있는 긴 영상판 모두 코덱·SOL 호환성을 검사한다 (#1618).
module.exports = [path.resolve(__dirname, '../../../workboards/comfyui'), path.join(__dirname, 'retiredH3')]
  .flatMap(dir => fs.readdirSync(dir).filter(file => file.endsWith('.json')).map(file => ({
    file, workboard: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).workboard,
  })));
