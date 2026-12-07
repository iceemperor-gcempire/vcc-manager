/**
 * 저장된 서버 키는 응답으로 나갈 꼴에 없다 (#1437) — src/models/Server.js 의 toJSON
 *
 * 서버 문서를 직접 싣든 다른 문서에 붙여 싣든, 응답으로 나갈 때(res.json · JSON.stringify)는 서버 스키마가 저장된 키를 뺀다.
 * 싣는 줄마다 빼는 것이 아니라 스키마 한 곳에서 뺀다 (사용자 스키마가 인증에 쓰는 칸을 빼는 것과 같다). 여기서 고정하는 것:
 *   1. 응답으로 나갈 꼴에는 그 칸이 없고, 나머지 칸은 그대로다 — 직접 실을 때도, 다른 문서에 붙어 실릴 때도
 *   2. 문서 자체 · toObject() · 키를 읽는 함수(serverApiKey)에는 그대로 있다 — 실행 · 점검 · 고치기가 읽는 값이다
 *   3. 백업에 적는 줄에는 그대로 있다 — 백업은 lean 으로 읽고(변환을 지나지 않는다), 문서를 받아도 toObject() 로 바꾼다
 *   4. lean 으로 읽은 서버는 그 변환을 지나지 않는다 — 서버 모델을 lean 으로 읽는 자리를 표로 적어 둔다.
 *      응답에 실을 서버를 lean 으로 읽을 때는 이름으로 고른 칸만 읽는다
 * 라우트의 응답 본문은 responseShapeRoutes.test.js 가 요청마다 센다.
 *
 * **못 보는 것 (4).** 서버 모델에서 한 식으로 이어 쓴 조회만 본다 (`Server.find(…).lean()`). 조회를 변수에 담았다가 lean 을
 * 부른 것, 다른 문서를 lean 으로 읽으며 붙여 읽은 서버(`populate('serverId', …)` — 고른 칸을 적는다)는 따라가지 않는다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const traverse = require('@babel/traverse').default;

// 이 파일에서만 쓰는 지어낸 키 — 백업 모듈은 불러올 때 이 값을 읽고, 저장할 키의 암호화도 따로 정한 키가 없으면 이 값을 쓴다
const previousKey = process.env.BACKUP_ENCRYPTION_KEY;
process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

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
  if (previousKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY; else process.env.BACKUP_ENCRYPTION_KEY = previousKey;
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

describe('서버 모델을 lean 으로 읽는 자리', () => {
  const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
  const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
  const isChain = (node) => ['CallExpression', 'OptionalCallExpression', 'MemberExpression', 'OptionalMemberExpression'].includes(node.type);

  /** 한 파일에서, 서버 모델에서 이어 쓴 조회 가운데 lean 을 부른 것 — 소스에 적힌 그대로 */
  function leanServerReads(code) {
    const tree = parse(code);
    const models = new Set();
    traverse(tree, {
      VariableDeclarator(at) {
        const { id, init } = at.node;
        if (id.type !== 'Identifier' || !init || init.type !== 'CallExpression' || init.callee.type !== 'Identifier' || init.callee.name !== 'require') return;
        const source = init.arguments.length === 1 && init.arguments[0].type === 'StringLiteral' ? init.arguments[0].value : '';
        if (/(^|\/)models\/Server(\.js)?$/.test(source)) models.add(at.scope.getBinding(id.name));
      },
    });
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

  test('수집기 — 서버 모델에서 이어 쓴 lean 조회만 잡는다', () => {
    const head = "const Server = require('../models/Server');\nconst Workboard = require('../models/Workboard');\n";
    expect(leanServerReads(`${head}async function a() { return await Server.find({}).select('name').lean(); }`)).toEqual(["Server.find({}).select('name').lean()"]);
    expect(leanServerReads(`${head}async function a() { for await (const doc of Server.find({}).lean().cursor()) use(doc); }`)).toEqual(['Server.find({}).lean().cursor()']);
    expect(leanServerReads(`${head}async function a() { return Server.findById(id)\n    .lean (); }`)).toEqual(['Server.findById(id) .lean ()']);
    expect(leanServerReads(`${head}async function a() { await Server.find({}).select('name'); await Workboard.find({}).lean(); }`)).toEqual([]);
    expect(leanServerReads("const Server = require('./other');\nasync function a() { await Server.find({}).lean(); }")).toEqual([]);
  });

  test('그 자리는 정해져 있다', () => {
    const table = {};
    for (const file of listSourceFiles(['src']).filter((found) => !rel(found).startsWith('src/tests/'))) {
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
});
