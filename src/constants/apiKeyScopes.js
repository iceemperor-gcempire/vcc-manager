/**
 * API 키의 용도 (#995).
 *
 * - 'api' — 범용. 그 계정의 REST 를 쓴다. 관리자 계정이면 구성물 삭제·백업 실행까지 된다 (#1061).
 *           키 관리·백업 복원·반출, 계정·사용자 삭제, 무결성 정리는 어떤 키로도 안 된다 (#994)
 * - 'mcp' — MCP 전용. MCP 도구가 실제로 호출하는 요청만 허용하고 나머지는 거부한다
 *
 * 막을 걸 나열하지 않고 허용할 걸 나열한다 — 새 라우트가 생겨도 MCP 키로는 기본이 거부다.
 * 키 용도는 **라우트**를 막고 데이터는 막지 않는다. 데이터까지 나누려면 MCP 전용 계정을 쓴다.
 */

const API_KEY_SCOPES = ['api', 'mcp'];
const DEFAULT_API_KEY_SCOPE = 'api';

// 설정 파일에서 어떤 키인지 바로 보이도록 접두사를 다르게 한다
const API_KEY_PREFIX = { api: 'vcc_', mcp: 'vccm_' };

// MCP 키로 허용하는 요청 — 경로는 /api 기준.
// mcp-server/src/tools/*.js 가 호출하는 것과 정확히 같아야 한다 (apiKeyScope.test.js 가 양방향으로 대조).
// 서명 URL(/api/files/*)은 키 없이 서명으로 열리므로 여기 없다.
const MCP_KEY_ALLOWED_ROUTES = [
  ['GET', '/workboards'],
  ['GET', '/workboards/:id'],
  ['POST', '/jobs/generate'],
  ['POST', '/jobs/generate-prompt'],   // generate_text — 텍스트 작업판 (#1015)
  ['GET', '/jobs/my'],
  ['GET', '/jobs/:id'],
  ['GET', '/images/generated/:id'],
  ['GET', '/images/videos/:id'],
  ['GET', '/images/audios/:id'],
  // download_result 가 서명 주소를 쓰지 못할 때(stdio 모드 · VCC_BASE_URL_FOR_MCP 미설정) 파일을 직접 받는다 (#1420).
  // 그동안 목록에 없어서 MCP 용 키로는 그 경우의 내려받기가 403 이었다 — 경로를 도구 안에서 조립해 대조 검사가 보지 못했다
  ['POST', '/images/generated/:id/download'],
  ['POST', '/images/videos/:id/download'],
  ['POST', '/images/audios/:id/download'],
  ['POST', '/images/upload'],
  ['GET', '/projects'],
  ['GET', '/projects/:id/pipelines'],
  ['GET', '/projects/:id/pipelines/:id'],
  ['GET', '/projects/:id/pipeline-runs'],
  ['POST', '/projects/:id/pipeline-runs'],
  ['GET', '/projects/:id/pipeline-runs/:id'],
];

// `:id` 자리는 **식별자 꼴(24자리 16진수)** 일 때만 맞는다 (#1420).
// 아무 글이나 받으면 같은 깊이의 고정 경로(`/workboards/favorites` 등)까지 허용된 것으로 판정된다 —
// 목록에 없는 라우트가 MCP 키로 열린다. 이 목록의 `:id` 는 모두 Mongo 문서의 id 다.
const ID_SEGMENT = '[0-9a-fA-F]{24}';
// 식별자 자리에 무엇이 오든 맞는 느슨한 꼴 — 허용 여부가 아니라 "왜 막혔는지"를 가리는 데만 쓴다
const ANY_SEGMENT = '[^/]+';

function routePatternToRegExp(pattern, idSegment = ID_SEGMENT) {
  const body = pattern
    .split('/')
    .map((seg) => (seg.startsWith(':') ? idSegment : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body}$`);
}

const MCP_KEY_ALLOWED = MCP_KEY_ALLOWED_ROUTES.map(([method, pattern]) => ({
  method,
  pattern,
  regex: routePatternToRegExp(pattern),
  looseRegex: routePatternToRegExp(pattern, ANY_SEGMENT),
}));

function normalizePath(path) {
  const p = String(path || '').split('?')[0];
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/** MCP 키로 이 요청을 허용하는가. path 는 /api 를 뗀 경로 (Express 의 req.path, app.use('/api') 안). */
function isMcpKeyAllowed(method, path) {
  const m = String(method || '').toUpperCase();
  const p = normalizePath(path);
  return MCP_KEY_ALLOWED.some((r) => r.method === m && r.regex.test(p));
}

/**
 * 허용된 주소와 꼴은 같은데 식별자 자리가 식별자가 아니어서 막힌 요청인가.
 * 도구를 쓰는 쪽에 "이 키로는 안 된다"가 아니라 "식별자가 틀렸다"고 알려 주려고 가린다 — 허용하는 판정이 아니다.
 */
function isMcpRouteWithBadId(method, path) {
  const m = String(method || '').toUpperCase();
  const p = normalizePath(path);
  if (MCP_KEY_ALLOWED.some((r) => r.method === m && r.regex.test(p))) return false;
  return MCP_KEY_ALLOWED.some((r) => r.method === m && r.looseRegex.test(p));
}

module.exports = {
  API_KEY_SCOPES,
  DEFAULT_API_KEY_SCOPE,
  API_KEY_PREFIX,
  MCP_KEY_ALLOWED_ROUTES,
  isMcpKeyAllowed,
  isMcpRouteWithBadId,
  routePatternToRegExp,
};
