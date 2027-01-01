const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');

// 비밀 값을 평문으로 만드는 곳과, 대기열에 넣는 데이터의 모양을 소스에서 확인한다 (#1411).
// 평문을 만드는 곳이 늘어나면 그 값이 어디로 흘러가는지 따라갈 수 없게 된다.

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const backendFiles = listSourceFiles(['src']);

describe('키를 평문으로 만드는 곳', () => {
  // 복호화 함수를 부를 수 있는 파일 — 늘릴 때는 그 값이 어디까지 가는지 먼저 본다
  const MAY_DECRYPT = [
    'src/utils/secretCrypto.js',      // 함수가 있는 곳
    'src/utils/serverSecrets.js',     // 서버(provider) 키
    'src/models/SystemSettings.js',   // 설정에 넣어 둔 외부 서비스 키
  ];

  test('검사할 파일을 찾았다', () => {
    expect(backendFiles.length).toBeGreaterThan(150);
    for (const file of MAY_DECRYPT) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
  });

  test('decryptSecret 은 정해 둔 파일에서만 쓴다', () => {
    const users = backendFiles.filter((file) => /\bdecryptSecret\b/.test(fs.readFileSync(file, 'utf8'))).map(rel).sort();
    expect(users).toEqual([...MAY_DECRYPT].sort());
  });

  test('서버 키를 읽는 함수는 값을 객체에 담아 두지 않는다 — 바로 넘기거나 변수 하나에 받는다', () => {
    const offenders = [];
    for (const file of backendFiles) {
      const code = fs.readFileSync(file, 'utf8');
      if (!code.includes('serverApiKey(') || rel(file) === 'src/utils/serverSecrets.js') continue;
      traverse(parse(code), {
        CallExpression(p) {
          if (p.node.callee.type !== 'Identifier' || p.node.callee.name !== 'serverApiKey') return;
          const parent = p.parent;
          const asVariable = parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier';
          const asArgument = (parent.type === 'CallExpression' || parent.type === 'NewExpression') && parent.arguments.includes(p.node);
          // 실행하는 동안만 드는 연결 정보({ serverUrl, apiKey, timeout })는 한 곳에서만 만든다
          const inConnection = rel(file) === 'src/services/jobConnection.js' && parent.type === 'ObjectProperty';
          if (!asVariable && !asArgument && !inConnection) offenders.push(`${rel(file)}:${p.node.loc.start.line}`);
        },
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('대기열에 넣는 데이터', () => {
  const FORBIDDEN = /apikey|secret|password|passwd|token|credential|authorization|serverurl|configuration/i;

  /** <무엇>Queue.add(이름, 데이터, …) 호출의 데이터 인자 */
  const queueAdds = () => {
    const found = [];
    for (const file of backendFiles) {
      const code = fs.readFileSync(file, 'utf8');
      if (!/Queue\b/.test(code)) continue;
      traverse(parse(code), {
        CallExpression(p) {
          const callee = p.node.callee;
          if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'add') return;
          if (callee.object.type !== 'Identifier' || !/Queue$/.test(callee.object.name)) return;
          found.push({ where: `${rel(file)}:${p.node.loc.start.line}`, path: p, code });
        },
      });
    }
    return found;
  };

  test('대기열에 넣는 곳을 찾았다', () => {
    const where = queueAdds().map((a) => a.where.split(':')[0]);
    expect(where).toContain('src/services/queueService.js');
    expect(where).toContain('src/services/pipelineRunService.js');
  });

  test('데이터는 그 자리에서 적은 객체이고, 연결 정보나 비밀로 읽히는 이름이 없다', () => {
    const problems = [];
    for (const { where, path: call } of queueAdds()) {
      const data = call.node.arguments[1];
      if (!data || data.type !== 'ObjectExpression') { problems.push(`${where} 데이터를 그 자리에서 적지 않았다 — 무엇이 들어가는지 소스에서 보이지 않는다`); continue; }
      call.get('arguments.1').traverse({
        ObjectProperty(prop) {
          const key = prop.node.key;
          const name = key.type === 'Identifier' ? key.name : (key.type === 'StringLiteral' ? key.value : '(계산된 이름)');
          if (prop.node.computed || FORBIDDEN.test(name)) problems.push(`${where} ${name}`);
        },
        CallExpression(inner) {
          const name = inner.node.callee.type === 'Identifier' ? inner.node.callee.name : '';
          if (/^(decryptSecret|serverApiKey)$/.test(name)) problems.push(`${where} ${name}() 의 결과를 싣는다`);
        },
      });
    }
    expect(problems).toEqual([]);
  });
});
