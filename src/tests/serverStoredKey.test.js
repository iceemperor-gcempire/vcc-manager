/**
 * 저장된 서버 키는 응답으로 나갈 꼴에 없다 (#1437) — src/models/Server.js 의 toJSON
 *
 * 서버 문서를 직접 싣든 다른 문서에 붙여 싣든, 응답으로 나갈 때(res.json · JSON.stringify)는 서버 스키마가 저장된 키를 뺀다.
 * 싣는 줄마다 빼는 것이 아니라 스키마 한 곳에서 뺀다 (사용자 스키마가 인증에 쓰는 칸을 빼는 것과 같다). 여기서 고정하는 것:
 *   1. 응답으로 나갈 꼴에는 그 칸이 없고, 나머지 칸은 그대로다 — 직접 실을 때도, 다른 문서에 붙어 실릴 때도
 *   2. 문서 자체 · toObject() · 키를 읽는 함수(serverApiKey)에는 그대로 있다 — 실행 · 점검 · 고치기가 읽는 값이다
 *   3. 백업에 적는 줄에는 그대로 있다 — 백업은 lean 으로 읽고(변환을 지나지 않는다), 문서를 받아도 toObject() 로 바꾼다
 *   4. lean 으로 읽은 서버는 그 변환을 지나지 않는다 — 응답에 실을 서버를 lean 으로 읽을 때는 이름으로 고른 칸만 읽는다.
 *      그 자리를 표 둘로 적어 둔다: 서버 모델에서 바로 이어 쓴 lean 조회, 그리고 서버 모델을 다른 이름에 넘기는 자리
 *      (넘겨받은 이름으로 하는 조회는 첫째 표가 보지 못하므로, 넘기는 자리를 고정하고 그쪽이 어떻게 읽는지를 옆에 적는다)
 * 라우트의 응답 본문은 responseShapeRoutes.test.js 가 요청마다 센다.
 *
 * **못 보는 것 (4).** 첫째 표는 서버 모델을 담은 이름에서 한 식으로 이어 쓴 조회만 본다 (`Server.find(…).lean()`). 조회를 변수에
 * 담았다가 lean 을 부른 것, 계산한 이름으로 부른 것(`Server[이름](…)`)은 따라가지 않는다. 둘째 표는 넘기는 자리만 적고
 * 넘겨받은 쪽의 조회는 읽지 않는다 — 옆에 적은 설명은 사람이 읽어 확인한 것이다. 다른 문서를 lean 으로 읽으며 붙여 읽은
 * 서버(`populate('serverId', …)` — 고른 칸을 적는다)는 두 표 모두 보지 않는다. 서버 모델을 들이는 꼴
 * (`const 이름 = require('…/models/Server')`)은 workboardUseGuard.test.js 가 고정한다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const traverse = require('@babel/traverse').default;

// 이 파일에서만 쓰는 지어낸 키 둘 — 백업 모듈은 불러올 때 백업 키를 읽고, 저장할 키의 암호화는 설정 키를 먼저 읽는다.
// 둘 다 여기서 정한다 (돌리는 환경에 어느 하나가 다른 꼴로 들어 있어도 결과가 같게)
const KEY_NAMES = ['BACKUP_ENCRYPTION_KEY', 'CONFIG_ENCRYPTION_KEY'];
const previousKeys = KEY_NAMES.map((name) => process.env[name]);
for (const name of KEY_NAMES) process.env[name] = crypto.randomBytes(32).toString('hex');

const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');
const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const PromptGuide = require('../models/PromptGuide');
const User = require('../models/User');
const Group = require('../models/Group');
const { encryptSecret } = require('../utils/secretCrypto');
const { serverApiKey } = require('../utils/serverSecrets');
const { processDoc, writeCollectionNdjson } = require('../services/backupService');
const { BACKUP_COLLECTIONS } = require('../services/backupCollections');
const { SERVER_STATUS_FIELDS } = require('../services/workboardView');
const { fullDoc, fullPerson, fullBoard, sent, marksIn } = require('./setup/fullDocument');

afterAll(() => {
  KEY_NAMES.forEach((name, index) => {
    if (previousKeys[index] === undefined) delete process.env[name]; else process.env[name] = previousKeys[index];
  });
});

const PLAIN = 'plain-key-for-this-test';
const count = (text, needle) => text.split(needle).length - 1;
// 저장된 키만 뺀 것 — 스키마의 변환을 쓰지 않고 따로 만든다 (견줄 대상이 같은 코드에서 나오지 않게)
const keyless = ({ configuration: { apiKey: _stored, ...configuration }, ...rest }) => ({ ...rest, configuration });
// 키가 암호문으로 저장된 서버 문서
function storedServer() {
  const server = fullDoc(Server);
  server.createdBy = fullPerson(User);
  server.configuration.apiKey = encryptSecret(PLAIN);
  return server;
}

describe('응답으로 나갈 꼴에는 저장된 키가 없다', () => {
  test('문서 한 건 · 목록 · 다른 값 안에 든 문서 — 나머지 칸은 그대로다', () => {
    const server = storedServer();
    const stored = server.configuration.apiKey;
    expect(stored.startsWith('enc:')).toBe(true);
    // 그 칸만 빠진다 — 통째로 읽힌 꼴에서 그 칸만 뺀 것과 같다 (붙은 사용자의 인증에 쓰는 칸은 사용자 스키마가 뺀다)
    const whole = sent(server.toObject());
    const wire = sent(server);
    expect(whole.configuration.apiKey).toBe(stored);
    const { createdBy: _a, ...wireRest } = wire;
    const { createdBy: _b, ...wholeRest } = keyless(whole);
    expect(wireRest).toEqual(wholeRest);
    expect(wire.configuration).toEqual({ timeout: whole.configuration.timeout });
    for (const text of [JSON.stringify(server), JSON.stringify({ data: { servers: [server, storedServer()] } }), JSON.stringify(server.toJSON())]) {
      expect({ apiKey: count(text, 'apiKey'), cipher: count(text, 'enc:'), plain: count(text, PLAIN) }).toEqual({ apiKey: 0, cipher: 0, plain: 0 });
    }
  });

  test('다른 문서에 붙어 실릴 때도 없다 — 통째로 붙여 읽은 서버', () => {
    const board = fullBoard({ Workboard, Server, PromptGuide, User, Group });
    board.serverId.configuration.apiKey = encryptSecret(PLAIN);
    expect(sent(board.toObject()).serverId.configuration.apiKey.startsWith('enc:')).toBe(true);
    const text = JSON.stringify({ workboards: [board] });
    expect({ apiKey: count(text, 'apiKey'), cipher: count(text, 'enc:') }).toEqual({ apiKey: 0, cipher: 0 });
    // 붙은 서버의 다른 칸은 실린다
    expect(marksIn(text)).toEqual(expect.arrayContaining(['Server:name', 'Server:serverUrl']));
    expect(sent(board).serverId.configuration).toEqual({ timeout: 7 });
  });

  test('설정을 읽지 않은 문서 — 던지지 않고, 빈 설정 칸이 생기지도 않는다', () => {
    const id = 'a'.repeat(24);
    // 일반 사용자의 서버 목록이 읽는 칸 그대로 (조회는 _id 를 늘 함께 읽는다)
    const fields = Object.fromEntries(['_id', ...SERVER_STATUS_FIELDS.split(' ')].map((name) => [name, 1]));
    const read = { _id: id, name: '서버', serverType: 'ComfyUI', healthCheck: { status: 'healthy', responseTime: 3 } };
    expect(sent(Server.hydrate(read, fields))).toEqual(read);
    // 키를 빼고 읽은 문서 (관리자의 목록 · 상세) — 나머지 설정은 그대로다
    const minus = Server.hydrate({ _id: id, name: '서버', configuration: { timeout: 5 } }, { 'configuration.apiKey': 0 });
    expect(sent(minus).configuration).toEqual({ timeout: 5 });
  });
});

describe('문서에는 그대로 있다 — 실행 · 점검 · 고치기가 읽는 값', () => {
  test('문서 · toObject() · 키 읽기', () => {
    const server = storedServer();
    const stored = server.configuration.apiKey;
    JSON.stringify(server);
    server.toJSON();
    // 응답으로 나갈 꼴로 바꾼 뒤에도 문서의 값은 그대로다
    expect(server.configuration.apiKey).toBe(stored);
    expect(server.toObject().configuration.apiKey).toBe(stored);
    expect(serverApiKey(server)).toBe(PLAIN);
    // 다른 문서에 붙은 서버도 같다 (작업을 실행할 때 붙여 읽은 서버에서 키를 읽는다)
    const board = fullBoard({ Workboard, Server, PromptGuide, User, Group });
    board.serverId.configuration.apiKey = stored;
    JSON.stringify(board);
    expect(serverApiKey(board.serverId)).toBe(PLAIN);
  });
});

describe('백업에 적는 줄에는 그대로 있다', () => {
  const config = BACKUP_COLLECTIONS.find((entry) => entry.name === 'Server');

  test('서버의 백업 설정은 그 칸을 한 번 더 암호화해 적는다', () => {
    expect(config.model).toBe(Server);
    expect(config.encryptFields).toEqual(['configuration.apiKey']);
    expect(config.sensitiveFields || []).toEqual([]);
  });

  test('문서를 받아도 그 칸이 남는다 — toObject() 로 바꿔 적는다', () => {
    const line = JSON.parse(JSON.stringify(processDoc(storedServer(), config)));
    // 백업 키로 한 번 더 암호화한 값이다 (저장된 암호문 그대로가 아니다)
    expect(Object.keys(line.configuration.apiKey).sort()).toEqual(['authTag', 'encrypted', 'iv']);
    expect(line.configuration.timeout).toBe(7);
  });

  test('백업은 lean 으로 읽는다 — 읽은 줄마다 그 칸이 실린다', async () => {
    const stored = [storedServer().toObject(), storedServer().toObject()];
    // lean() 을 부르지 않으면 이 흉내가 던진다
    const model = { find: () => ({ lean: () => ({ cursor: () => ({ async* [Symbol.asyncIterator]() { yield* stored; }, close: async () => {} }) }) }) };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-server-key-test-'));
    try {
      const file = path.join(dir, 'Server.ndjson');
      expect(await writeCollectionNdjson({ ...config, model }, file)).toBe(2);
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(lines.map((line) => Object.keys(line.configuration.apiKey).sort())).toEqual([['authTag', 'encrypted', 'iv'], ['authTag', 'encrypted', 'iv']]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('서버 모델을 lean 으로 읽는 자리 — 바로 이어 쓴 조회와, 모델을 다른 이름에 넘기는 자리', () => {
  const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
  const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
  const isChain = (node) => ['CallExpression', 'OptionalCallExpression', 'MemberExpression', 'OptionalMemberExpression'].includes(node.type);
  const isMember = (node) => ['MemberExpression', 'OptionalMemberExpression'].includes(node.type);
  const sourceFiles = () => listSourceFiles(['src']).filter((found) => !rel(found).startsWith('src/tests/'));

  /** 서버 모델을 담은 이름들 — `const 이름 = require('…/models/Server')` */
  function serverModelBindings(tree) {
    const models = new Set();
    traverse(tree, {
      VariableDeclarator(at) {
        const { id, init } = at.node;
        if (id.type !== 'Identifier' || !init || init.type !== 'CallExpression' || init.callee.type !== 'Identifier' || init.callee.name !== 'require') return;
        const source = init.arguments.length === 1 && init.arguments[0].type === 'StringLiteral' ? init.arguments[0].value : '';
        if (/(^|\/)models\/Server(\.js)?$/.test(source)) models.add(at.scope.getBinding(id.name));
      },
    });
    return models;
  }

  /** 한 파일에서, 서버 모델에서 이어 쓴 조회 가운데 lean 을 부른 것 — 소스에 적힌 그대로 */
  function leanServerReads(code) {
    const tree = parse(code);
    const models = serverModelBindings(tree);
    const rows = [];
    if (models.size === 0) return rows;
    traverse(tree, {
      enter(at) {
        if (!['CallExpression', 'OptionalCallExpression'].includes(at.node.type)) return;
        // 이어 쓴 식의 맨 바깥에서 한 번만 본다
        if (isChain(at.parent) && (at.parent.object === at.node || at.parent.callee === at.node)) return;
        const names = [];
        let root = at.node;
        while (isChain(root)) {
          if (root.type.endsWith('MemberExpression')) { names.push(root.computed ? null : root.property.name); root = root.object; } else root = root.callee;
        }
        if (root.type !== 'Identifier' || !models.has(at.scope.getBinding(root.name)) || !names.includes('lean')) return;
        rows.push(flat(code, at.node));
      },
    });
    return rows;
  }

  /**
   * 한 파일에서, 서버 모델을 값으로 넘기는 자리 — `Server.이름` 으로 이어 쓰지도 `new Server(…)` 로 만들지도 않는 쓰임.
   * 객체에 담는 자리는 그 객체를 통째로 적는다 (어느 표의 어느 줄인지 보이게).
   */
  function serverModelHandoffs(code) {
    const rows = [];
    for (const binding of serverModelBindings(parse(code))) {
      for (const ref of binding.referencePaths) {
        const { parent } = ref;
        if (isMember(parent) && parent.object === ref.node) continue;
        if (parent.type === 'NewExpression' && parent.callee === ref.node) continue;
        rows.push(flat(code, parent.type === 'ObjectProperty' ? ref.parentPath.parent : parent));
      }
    }
    return rows;
  }

  test('수집기 — 서버 모델에서 이어 쓴 lean 조회만 잡는다', () => {
    const head = "const Server = require('../models/Server');\nconst Workboard = require('../models/Workboard');\n";
    expect(leanServerReads(`${head}async function a() { return await Server.find({}).select('name').lean(); }`)).toEqual(["Server.find({}).select('name').lean()"]);
    expect(leanServerReads(`${head}async function a() { for await (const doc of Server.find({}).lean().cursor()) use(doc); }`)).toEqual(['Server.find({}).lean().cursor()']);
    expect(leanServerReads(`${head}async function a() { return Server.findById(id)\n    .lean (); }`)).toEqual(['Server.findById(id) .lean ()']);
    expect(leanServerReads(`${head}async function a() { await Server.find({}).select('name'); await Workboard.find({}).lean(); }`)).toEqual([]);
    expect(leanServerReads("const Server = require('./other');\nasync function a() { await Server.find({}).lean(); }")).toEqual([]);
  });

  test('수집기 — 서버 모델을 값으로 넘기는 자리만 잡는다', () => {
    const head = "const Server = require('../models/Server');\nconst Workboard = require('../models/Workboard');\n";
    expect(serverModelHandoffs(`${head}const TABLE = [{ name: 'Server', model: Server }, { name: 'Workboard', model: Workboard }];`)).toEqual(["{ name: 'Server', model: Server }"]);
    expect(serverModelHandoffs(`${head}readAll(Server);\nconst Model = Server;\nmodule.exports = { Server };`)).toEqual(['readAll(Server)', 'Model = Server', '{ Server }']);
    expect(serverModelHandoffs(`${head}async function a() { await Server.find({}).lean(); await Server?.findById(id); return new Server({}); }`)).toEqual([]);
    expect(serverModelHandoffs(`${head}readAll(Workboard);`)).toEqual([]);
    expect(serverModelHandoffs("const Server = require('./other');\nreadAll(Server);")).toEqual([]);
  });

  test('바로 이어 쓴 lean 조회는 정해져 있다', () => {
    const table = {};
    for (const file of sourceFiles()) {
      const rows = leanServerReads(fs.readFileSync(file, 'utf8'));
      if (rows.length > 0) table[rel(file)] = rows;
    }
    // 줄이 생기면: 그 값이 응답에 실리는가를 본다 — 실린다면 이름으로 고른 칸만 읽는다 (`.select('이름 …')`)
    expect(table).toEqual({
      'src/routes/projects.js': [
        // 프로젝트 내보내기 — 내보내는 파일에 서버의 이름 · 종류만 꺼내 적는다 (읽은 것을 싣지 않는다)
        'Server.find({ _id: { $in: workboards.map((w) => w.serverId).filter(Boolean) } }).lean()',
        // 프로젝트 가져오기의 서버 후보 — 이름으로 고른 칸만 읽어 싣는다
        "Server.find({ isActive: true }).select('name serverType serverUrl').lean()",
      ],
    });
  });

  test('모델을 다른 이름에 넘기는 자리는 정해져 있다 — 넘겨받은 이름으로 하는 조회는 위 표에 잡히지 않는다', () => {
    const table = {};
    for (const file of sourceFiles()) {
      const rows = serverModelHandoffs(fs.readFileSync(file, 'utf8'));
      if (rows.length > 0) table[rel(file)] = rows;
    }
    // 줄이 생기면: 넘겨받은 쪽이 그 모델을 어떻게 읽는지 본다 — lean 으로 읽어 응답에 싣는다면 이름으로 고른 칸만 읽는다
    expect(table).toEqual({
      // 백업 대상 표 — 백업이 lean 커서로 통째로 읽어 파일에 적는다 (위 "백업에 적는 줄에는 그대로 있다"). 응답에 싣지 않는다.
      // 복원은 이 이름으로 문서가 있는지 보고 쓴다 (읽은 문서를 싣지 않는다)
      'src/services/backupCollections.js': ["{ name: 'Server', model: Server, encryptFields: ['configuration.apiKey'] }"],
      // 주인이 없어진 문서의 점검 표 — 수를 세고, 견본은 lean 으로 읽되 이름으로 고른 칸(_id · 주인 칸 · name)만 읽는다
      'src/services/integrityService.js': ["{ Model: Server, field: 'createdBy' }"],
    });
  });
});
