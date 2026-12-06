/**
 * API 키 용도 — MCP 키는 MCP 도구가 쓰는 요청만 (#995).
 *
 * 허용 목록(src/constants/apiKeyScopes.js)과 MCP 도구가 실제로 호출하는 경로를 **양방향으로** 대조한다.
 * 도구가 새 경로를 쓰면 목록에 넣으라고, 도구가 더는 안 쓰는 경로가 목록에 남으면 빼라고 여기서 깨진다.
 */
const fs = require('fs');
const path = require('path');
const { isMcpKeyAllowed, isMcpRouteWithBadId, MCP_KEY_ALLOWED_ROUTES, API_KEY_PREFIX, API_KEY_SCOPES } = require('../constants/apiKeyScopes');
const { enforceApiKeyScope } = require('../middleware/auth');
const ApiKey = require('../models/ApiKey');

const TOOLS_DIR = path.join(__dirname, '../../mcp-server/src/tools');

// 식별자 자리에 넣을 견본 — 허용 목록의 `:id` 는 이 꼴(24자리 16진수)일 때만 맞는다 (#1420)
const ID = '5f0000000000000000000001';
const sample = (pattern) => pattern.replace(/:\w+/g, ID);

// MCP 도구 소스에서 (메서드, 경로 패턴) 을 뽑는다. `${…}` 는 :id 로 바꾼다.
// unknown: 경로를 읽어 내지 못한 호출 — 경로를 조립해 넘기면 대조에서 빠지므로, 모르는 꼴이 생기면 테스트가 깨진다
function toolRoutes() {
  const toPattern = (p) => p.replace(/\$\{[^}]+\}/g, ':id');
  const methodOf = (options) => (/method:\s*'([A-Z]+)'/.exec(options || '') || [])[1] || 'GET';
  const found = new Set();
  const unknown = [];
  for (const file of fs.readdirSync(TOOLS_DIR).filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(TOOLS_DIR, file), 'utf8');
    let m;
    // 1) 글로 적은 경로: apiRequest('/x', { method: 'POST', … })
    const call = /apiRequest\(\s*([`'])(\/[^`']+)\1\s*(?:,\s*\{([\s\S]{0,400}?)\})?\s*\)/g;
    while ((m = call.exec(src))) found.add(`${methodOf(m[3])} ${toPattern(m[2])}`);
    // 2) 표에 적어 둔 경로 함수: apiRequest(spec.path(id)) · apiRequest(spec.downloadPath(id), { method: 'POST', … })
    //    표의 `이름: (id) => `/…`` 항목마다 그 메서드로 부르는 것으로 본다
    const viaSpec = /apiRequest\(\s*spec\.(\w+)\([^)]*\)\s*(?:,\s*\{([\s\S]{0,400}?)\})?\s*\)/g;
    while ((m = viaSpec.exec(src))) {
      const entry = new RegExp(`\\b${m[1]}:\\s*\\([^)]*\\)\\s*=>\\s*\`(\\/[^\`]+)\``, 'g');
      let e;
      let entries = 0;
      while ((e = entry.exec(src))) { found.add(`${methodOf(m[2])} ${toPattern(e[1])}`); entries += 1; }
      if (!entries) unknown.push(`${file}: spec.${m[1]} — 표에 경로가 없다`);
    }
    // 3) 그 밖의 꼴은 읽어 내지 못한다 — 경로를 조립해 넘기거나, 옵션(메서드)을 변수로 넘기는 호출
    const every = /apiRequest\(/g;
    const readable = /^\s*(?:([`'])\/[^`']+\1|spec\.\w+\([^)]*\))\s*(?:\)|,\s*\{)/;
    while ((m = every.exec(src))) {
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 200);
      if (!readable.test(after)) unknown.push(`${file}: apiRequest(${after.slice(0, 40).replace(/\s+/g, ' ')}`);
    }
  }
  return { found, unknown };
}

describe('MCP 키 허용 목록 (#995)', () => {
  test('MCP 도구의 호출은 모두 경로를 읽어 낼 수 있는 꼴이다 — 조립한 경로를 넘기지 않는다', () => {
    const { found, unknown } = toolRoutes();
    expect(unknown).toEqual([]);
    expect(found.size).toBeGreaterThanOrEqual(15);
  });

  test('MCP 도구가 호출하는 모든 경로가 허용 목록에 있다', () => {
    const missing = [...toolRoutes().found].filter((r) => {
      const [method, p] = r.split(' ');
      return !isMcpKeyAllowed(method, sample(p));
    });
    expect(missing).toEqual([]);
  });

  test('허용 목록에 도구가 안 쓰는 경로가 남아 있지 않다', () => {
    const used = toolRoutes().found;
    const stale = MCP_KEY_ALLOWED_ROUTES
      .map(([m, p]) => `${m} ${p}`)
      .filter((r) => !used.has(r));
    expect(stale).toEqual([]);
  });

  test.each([
    ['GET', '/workboards'],
    ['GET', `/workboards/${ID}`],
    ['GET', `/workboards/${ID}/`],
    ['GET', `/workboards/${ID.toUpperCase()}`],
    ['post', '/jobs/generate'],
    ['GET', '/jobs/my'],
    ['GET', `/jobs/${ID}`],
    ['GET', `/images/videos/${ID}`],
    ['POST', `/images/generated/${ID}/download`],
    ['POST', `/projects/${ID}/pipeline-runs`],
    ['GET', `/projects/${ID}/pipelines/${ID}`],
  ])('허용: %s %s', (method, p) => {
    expect(isMcpKeyAllowed(method, p)).toBe(true);
    expect(isMcpRouteWithBadId(method, p)).toBe(false);
  });

  test.each([
    ['DELETE', `/jobs/${ID}`],
    ['POST', '/jobs/bulk-delete'],
    ['PUT', `/workboards/${ID}`],
    ['POST', '/workboards/import'],
    ['GET', '/admin/stats'],
    ['GET', '/users/profile'],
    ['DELETE', '/users/account'],
    ['GET', '/apikeys'],
    ['POST', '/images/bulk-delete'],
    ['GET', `/workboards/${ID}/extra`],
    ['GET', `/workboards/${ID}/export`],
    ['GET', `/Workboards/${ID}`],
    ['GET', `/images/generated/${ID}/download`],
  ])('거부: %s %s', (method, p) => {
    expect(isMcpKeyAllowed(method, p)).toBe(false);
    expect(isMcpRouteWithBadId(method, p)).toBe(false);
  });

  // `:id` 자리에 아무 글이나 받으면 같은 깊이의 고정 경로까지 허용된 것으로 판정된다 (#1420)
  test.each([
    ['GET', '/workboards/favorites'],
    ['GET', '/workboards/install-status'],
    ['GET', '/jobs/queue'],
    ['GET', '/jobs/not-an-id'],
    ['GET', `/jobs/${ID.slice(1)}`],
    ['GET', `/jobs/${ID}0`],
    ['GET', `/jobs/${ID}\n`],
    ['GET', `/jobs/g${ID.slice(1)}`],
    ['GET', '/jobs/%35f0000000000000000000001'],
    ['GET', `/projects/favorites/pipelines`],
    ['GET', `/projects/${ID}/pipelines/latest`],
    ['POST', '/images/generated/all/download'],
  ])('식별자 꼴이 아니면 허용하지 않는다: %s %s', (method, p) => {
    expect(isMcpKeyAllowed(method, p)).toBe(false);
    expect(isMcpRouteWithBadId(method, p)).toBe(true);
  });
});

// 허용 목록은 경로의 꼴로 판정하고, 실제로 무엇이 실행되는지는 Express 의 라우트가 정한다.
// 둘이 어긋나면 목록에 없는 라우트가 MCP 키로 열린다 — 그래서 **실제 라우트 전부**를 놓고 대조한다 (#1420)
describe('MCP 키로 닿는 라우트는 허용 목록에 적힌 것과 정확히 같다', () => {
  const { isOpenPath } = require('../middleware/apiAuth');
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const fileOf = Object.fromEntries([...server.matchAll(/const (\w+) = require\('\.\/routes\/(\w+)'\);/g)].map((m) => [m[1], m[2]]));
  const mounts = [...server.matchAll(/app\.use\('\/api(\/[^']*)',\s*(\w+)\);/g)]
    .filter((m) => fileOf[m[2]])
    .map((m) => ({ prefix: m[1], file: fileOf[m[2]] }));

  /** 키 인증을 거치는 라우트 전부 — { method, pattern } (pattern 은 /api 를 뗀 경로, 인자 이름은 :id 로 통일) */
  const allRoutes = () => {
    const routes = [];
    for (const { prefix, file } of mounts) {
      if (isOpenPath(prefix)) continue;   // /auth · /files — 키 인증을 거치지 않는다 (스스로 확인한다)
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const router = require(`../routes/${file}`);
      for (const layer of router.stack) {
        if (!layer.route) {
          // 라우터 안에 또 라우터를 달면 여기서 읽지 못한다 — 그런 구조가 생기면 이 검사를 먼저 고친다
          if (layer.name === 'router') throw new Error(`${file}: 라우터 안의 라우터는 읽지 못한다`);
          continue;
        }
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const routePath of paths) {
          if (typeof routePath !== 'string' || /[*?()+]/.test(routePath)) throw new Error(`${file}: 읽지 못하는 꼴의 경로 ${String(routePath)}`);
          const full = `${prefix}${routePath === '/' ? '' : routePath}`;
          for (const method of Object.keys(layer.route.methods).filter((name) => name !== '_all')) {
            routes.push({ method: method.toUpperCase(), pattern: full.replace(/:\w+/g, ':id'), file });
          }
        }
      }
    }
    return routes;
  };

  test('라우트 파일을 빠짐없이 읽었다', () => {
    const required = [...server.matchAll(/require\('\.\/routes\/(\w+)'\)/g)].map((m) => m[1]).sort();
    expect(mounts.map((m) => m.file).sort()).toEqual(required);
    expect(mounts.filter((m) => isOpenPath(m.prefix)).map((m) => m.prefix).sort()).toEqual(['/auth', '/files']);
    expect(allRoutes().length).toBeGreaterThan(150);
  });

  // 아래 대조가 보는 것은 "라우터에 등록된 라우트"다. 그 밖의 방법으로 /api 요청에 답하는 자리가 생기면 대조에서 빠지므로,
  // 그런 자리가 없다는 것도 함께 고정한다
  test('대조가 읽지 못하는 방식으로 /api 요청에 답하는 곳이 없다', () => {
    // 앱에 직접 단 /api 라우트
    expect(server.match(/app\.(get|post|put|patch|delete|all)\(\s*['"`]\/api/g)).toBeNull();
    // 용도 확인은 모든 라우터보다 먼저 걸려 있다
    const scopeAt = server.indexOf("app.use('/api', enforceApiKeyScope);");
    const firstRouter = Math.min(...[...server.matchAll(/app\.use\('\/api\/[^']*',\s*\w+Routes\);/g)].map((m) => m.index));
    expect(scopeAt).toBeGreaterThan(0);
    expect(scopeAt).toBeLessThan(firstRouter);
    // 라우터 파일: 인자 처리기(router.param)와, 스스로 응답을 끝내는 미들웨어를 router.use 로 달지 않는다
    const routesDir = path.join(__dirname, '../routes');
    for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(routesDir, file), 'utf8');
      expect(`${file}: ${/router\.param\(/.test(src)}`).toBe(`${file}: false`);
      // router.use 는 이름 있는 미들웨어만 (인증 · 권한 확인). 그 자리에서 함수를 적어 응답하지 않는다
      for (const use of src.match(/router\.use\([^\n]*/g) || []) {
        expect(`${file}: ${use}`).toMatch(/router\.use\((?:'[^']*',\s*)?[A-Za-z_]\w*(?:\([^)]*\))?(?:,\s*[A-Za-z_]\w*(?:\([^)]*\))?)*\);/);
      }
    }
  });

  test('모든 라우트에 대해: MCP 키로 통과 ⇔ 허용 목록에 그 라우트가 적혀 있다', () => {
    const listed = new Set(MCP_KEY_ALLOWED_ROUTES.map(([m, p]) => `${m} ${p}`));
    const wrong = allRoutes()
      .filter((r) => isMcpKeyAllowed(r.method, sample(r.pattern)) !== listed.has(`${r.method} ${r.pattern}`))
      .map((r) => `${r.method} ${r.pattern} (${r.file})`);
    expect(wrong).toEqual([]);
  });

  test('허용 목록의 항목은 모두 실제로 있는 라우트다', () => {
    const real = new Set(allRoutes().map((r) => `${r.method} ${r.pattern}`));
    expect(MCP_KEY_ALLOWED_ROUTES.map(([m, p]) => `${m} ${p}`).filter((r) => !real.has(r))).toEqual([]);
  });

  test('`:id` 자리를 느슨하게 보면 걸리는 라우트가 실제로 있다 — 이 검사가 빈 것을 보고 있지 않다', () => {
    const { routePatternToRegExp } = require('../constants/apiKeyScopes');
    const loose = MCP_KEY_ALLOWED_ROUTES.map(([m, p]) => ({ m, regex: routePatternToRegExp(p, '[^/]+') }));
    const listed = new Set(MCP_KEY_ALLOWED_ROUTES.map(([m, p]) => `${m} ${p}`));
    const shadowed = allRoutes()
      .filter((r) => !r.pattern.includes(':id') && !listed.has(`${r.method} ${r.pattern}`))
      .filter((r) => loose.some((l) => l.m === r.method && l.regex.test(r.pattern)))
      .map((r) => `${r.method} ${r.pattern}`)
      .sort();
    // 목록을 고정하지 않는다 — 고정 경로는 앞으로도 생긴다. 지금 그런 라우트가 있고(빈 것을 보고 있지 않다), 하나도 열리지 않는다는 것만 본다
    expect(shadowed).toEqual(expect.arrayContaining(['GET /workboards/favorites', 'GET /workboards/install-status']));
    for (const r of shadowed) { const [m, p] = r.split(' '); expect(`${r}: ${isMcpKeyAllowed(m, p)}`).toBe(`${r}: false`); }
  });
});

describe('enforceApiKeyScope', () => {
  const run = (req) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const next = jest.fn();
    enforceApiKeyScope({ method: 'GET', path: '/', ...req }, res, next);
    return { res, next };
  };

  test('MCP 키 + 허용 경로 → 통과', () => {
    const { next, res } = run({ authMethod: 'apikey', apiKeyScope: 'mcp', method: 'GET', path: '/workboards' });
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('MCP 키 + 허용 밖 → 403, 다음으로 안 넘김', () => {
    const { next, res } = run({ authMethod: 'apikey', apiKeyScope: 'mcp', method: 'GET', path: '/admin/stats' });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('MCP 키 + 허용된 주소인데 식별자 꼴이 아님 → 403 이고, 식별자를 고치라고 알린다. 다음으로 안 넘김', () => {
    for (const p of ['/workboards/favorites', '/workboards/install-status', '/jobs/not-an-id']) {
      const { next, res } = run({ authMethod: 'apikey', apiKeyScope: 'mcp', method: 'GET', path: p });
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json.mock.calls[0][0].message).toMatch(/식별자/);
      expect(res.json.mock.calls[0][0].message).not.toMatch(/API 용 키/);
      expect(next).not.toHaveBeenCalled();
    }
  });

  test('MCP 키 + 식별자 꼴의 허용 경로 → 통과', () => {
    const { next, res } = run({ authMethod: 'apikey', apiKeyScope: 'mcp', method: 'GET', path: `/workboards/${ID}` });
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('범용 키는 영향 없음', () => {
    const { next } = run({ authMethod: 'apikey', apiKeyScope: 'api', method: 'GET', path: '/admin/stats' });
    expect(next).toHaveBeenCalled();
  });

  test('로그인 세션(JWT)은 영향 없음', () => {
    const { next } = run({ method: 'DELETE', path: '/jobs/j1' });
    expect(next).toHaveBeenCalled();
  });
});

describe('키 발급 — 용도별 접두사', () => {
  test.each(['api', 'mcp'])('%s 키의 접두사', (scope) => {
    const { fullKey, prefix } = ApiKey.generateKey(scope);
    expect(fullKey.startsWith(API_KEY_PREFIX[scope])).toBe(true);
    expect(fullKey).toMatch(/^vccm?_[0-9a-f]{40}$/);
    expect(prefix).toBe(fullKey.substring(0, 8));
  });

  test('용도를 안 주면 범용', () => {
    expect(ApiKey.generateKey().fullKey.startsWith('vcc_')).toBe(true);
  });

  test('용도마다 접두사가 다르다', () => {
    const prefixes = API_KEY_SCOPES.map((scope) => API_KEY_PREFIX[scope]);
    expect(new Set(prefixes).size).toBe(API_KEY_SCOPES.length);
  });

  test('모르는 용도는 거부 — 전체 제어(full)는 #1061 에서 없앴다', () => {
    expect(() => ApiKey.generateKey('admin')).toThrow();
    expect(() => ApiKey.generateKey('full')).toThrow();
  });
});

describe('프론트 화면 문구의 용도 값이 백엔드와 같다', () => {
  test('frontend/src/utils/apiKeyScope.js 의 선택지 값 = API_KEY_SCOPES', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../frontend/src/utils/apiKeyScope.js'), 'utf8');
    const values = [...src.matchAll(/value:\s*'([a-z]+)'/g)].map((m) => m[1]).sort();
    expect(values).toEqual([...API_KEY_SCOPES].sort());
  });
});
