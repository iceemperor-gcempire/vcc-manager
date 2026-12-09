import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from './server.js';
import { checkApiKey } from './utils/apiClient.js';
import { val } from './utils/logError.js';

/**
 * Simple in-memory event store for SSE stream resumability.
 * Based on the SDK's InMemoryEventStore example.
 */
class InMemoryEventStore {
  constructor() { this.events = new Map(); }

  generateEventId(streamId) {
    return `${streamId}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  getStreamIdFromEventId(eventId) {
    return eventId.split('_')[0] || '';
  }

  async storeEvent(streamId, message) {
    const eventId = this.generateEventId(streamId);
    this.events.set(eventId, { streamId, message });
    return eventId;
  }

  async replayEventsAfter(lastEventId, { send }) {
    if (!lastEventId || !this.events.has(lastEventId)) return '';
    const streamId = this.getStreamIdFromEventId(lastEventId);
    if (!streamId) return '';

    let found = false;
    const sorted = [...this.events.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [eventId, { streamId: sid, message }] of sorted) {
      if (sid !== streamId) continue;
      if (eventId === lastEventId) { found = true; continue; }
      if (found) await send(eventId, message);
    }
    return streamId;
  }
}

/**
 * Extract Bearer token from Authorization header.
 * @returns {string|null}
 */
function extractBearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return null;
  // 인증 방식 이름은 대소문자를 가리지 않는다 (bearer · BEARER). 값이 여럿이 합쳐져 온 것(쉼표)은 받지 않는다
  const found = auth.match(/^Bearer +([^\s,]+)\s*$/i);
  return found ? found[1] : null;
}

/**
 * VCC_BASE_URL_FOR_MCP 가 없으면 download_result 가 영상·오디오를 메타데이터만, 이미지는 base64 로 돌려준다.
 * 설치자가 원인을 알 수 있게 기동 시 알린다 (#993). 설정돼 있으면 null.
 * @returns {string|null}
 */
export function mediaBaseUrlWarning(env = process.env) {
  if (env.VCC_BASE_URL_FOR_MCP) return null;
  return [
    'VCC_BASE_URL_FOR_MCP 가 설정되지 않았습니다.',
    '  download_result 가 영상·오디오는 메타데이터만(파일 없음), 이미지는 base64 로 돌려줍니다.',
    '  MCP 클라이언트가 닿을 수 있는 VCC 주소로 설정하면 이미지·영상·오디오 모두 서명된 링크로 받습니다.',
  ].join('\n');
}

/** 키의 지문 — 세션에 키 자체를 하나 더 들고 있지 않고 지문만 견준다 */
const keyDigest = (apiKey) => createHash('sha256').update(String(apiKey)).digest();

const SESSION_KEY_MESSAGE = 'Authorization header with the Bearer token (VCC API Key) that opened this session is required. If the key was replaced, open a new session: send an initialize request without the mcp-session-id header.';

/**
 * 이미 열린 세션으로 온 요청이 세션을 연 쪽의 것인지 확인한다 (#1414).
 * 세션 번호는 열쇠가 아니다 — 번호만 알아서는 그 세션(과 세션을 연 키의 권한)을 쓸 수 없어야 한다.
 * 요청마다 세션을 연 키와 같은 키를 실어 와야 받는다. 어긋나면 401 이고 세션은 그대로 둔다
 * (남이 번호를 맞혀 보는 것으로 주인의 세션이 닫히지 않게).
 * @returns {boolean} 401 로 응답했으면 true
 */
function rejectIfNotOwner(req, session, res) {
  const apiKey = extractBearerToken(req);
  const owner = session.keyDigest;
  if (apiKey && owner && timingSafeEqual(keyDigest(apiKey), owner)) return false;
  res.set('WWW-Authenticate', 'Bearer');
  res.status(401).json({ error: SESSION_KEY_MESSAGE });
  return true;
}

const REJECTED_KEY_MESSAGE = 'VCC API Key 가 거부됐습니다 (폐기·교체됐거나 잘못된 키). 새 키로 다시 연결하세요.';

/**
 * 세션이 붙잡은 키가 백엔드에서 거부됐으면 세션을 닫고 전송 단에서 401 을 돌려준다 (#993).
 * 도구 응답 안의 오류로만 두면 클라이언트는 인증 실패로 보지 않아 다시 인증하지 않는다.
 * @returns {Promise<boolean>} 401 로 응답했으면 true
 */
async function rejectIfKeyRevoked(sessions, sessionId, session, res) {
  if (!session.state?.authFailed) return false;
  sessions.delete(sessionId);
  try { await session.transport.close(); } catch { /* ignore */ }
  res.status(401).json({ error: REJECTED_KEY_MESSAGE });
  return true;
}

// 요청 본문의 상한 (#1470). upload_image 는 이미지를 base64 로 본문에 실어 받는다 —
// 백엔드의 업로드 상한(30MB)이 base64 로 3분의 4 가 되는 크기에 여유를 둔 값이다
export const BODY_LIMIT = '45mb';

// 응답을 이미 내보내기 시작했으면 오류 응답을 쓸 수 없다 — 다 보내지 못한 응답이면 연결을 끊는다
const jsonRpcError = (req, res, status, message) => {
  if (res.headersSent) {
    if (!res.writableEnded && req.socket) req.socket.destroy();
    return;
  }
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
};

// 본문을 읽다 난 오류 — 상태 코드는 본문 해석기가 정한 4xx 를 쓴다 (너무 크면 413, 지원하지 않는 인코딩이면 415, 그 밖에는 400).
// 읽던 원문과 오류의 문구는 응답에 싣지 않는다
function bodyErrorAsJson(err, req, res, next) {
  if (!err) return next();
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status <= 499 ? err.status : 400;
  return jsonRpcError(req, res, status, status === 413 ? `Request body too large (limit ${BODY_LIMIT})` : 'Invalid request body');
}

// 그 밖의 오류 — 상태 코드는 오류에 적힌 400~599 의 정수일 때만 쓰고, 문구는 일반 문구다
function errorAsJson(err, req, res, _next) {
  console.error(`MCP request failed: ${val(err?.name || 'Error')}`);
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
  jsonRpcError(req, res, status, status === 500 ? 'Internal server error' : 'Request failed');
}

/**
 * HTTP 앱과 세션 저장소를 만든다 (리슨은 하지 않는다 — 테스트에서 그대로 쓴다).
 * @param {{ checkKey?: (apiKey: string) => Promise<'ok'|'invalid'|'unknown'> }} [deps]
 */
export function createHttpApp({ checkKey = checkApiKey } = {}) {
  // SDK 의 기본 앱(createMcpExpressApp)을 쓰지 않는다 — 그 앱은 본문 상한이 100KB 로 고정이다 (#1470)
  const app = express();
  app.use(express.json({ limit: BODY_LIMIT }));
  app.use(bodyErrorAsJson);

  // ── Session management ───────────────────────────────────────────────
  /** @type {Map<string, { transport: StreamableHTTPServerTransport, server: import('@modelcontextprotocol/sdk/server/mcp.js').McpServer, state: { authFailed: boolean } }>} */
  const sessions = new Map();

  // ── POST /mcp ── handle JSON-RPC requests ────────────────────────────
  app.post('/mcp', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];

    // Existing session
    if (sessionId) {
      const session = sessions.get(sessionId);
      if (!session) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }
      if (rejectIfNotOwner(req, session, res)) return;
      if (await rejectIfKeyRevoked(sessions, sessionId, session, res)) return;
      await session.transport.handleRequest(req, res, req.body);
      return;
    }

    // New session — only allowed for initialize requests
    if (!isInitializeRequest(req.body)) {
      res.status(400).json({ error: 'First request must be an initialize request' });
      return;
    }

    // Extract API key from Bearer token
    const apiKey = extractBearerToken(req);
    if (!apiKey) {
      res.status(401).json({ error: 'Authorization header with Bearer token (VCC API Key) is required' });
      return;
    }

    // 세션을 열기 전에 키가 통하는지 — 폐기·오타 키는 여기서 401 (백엔드가 안 닿으면 막지 않음)
    if ((await checkKey(apiKey)) === 'invalid') {
      res.status(401).json({ error: REJECTED_KEY_MESSAGE });
      return;
    }

    const state = { authFailed: false };
    const eventStore = new InMemoryEventStore();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      eventStore,
      onsessioninitialized: (sessionId) => {
        // Store session when initialized (avoids race condition with transport.sessionId)
        sessions.set(sessionId, { transport, server: mcpServer, state, keyDigest: keyDigest(apiKey) });
      },
    });

    // Clean up when the transport closes
    transport.onclose = () => {
      const sid = transport.sessionId;
      if (sid) sessions.delete(sid);
    };

    const mcpServer = createServer({ transport: 'http', apiKey, onAuthFailure: () => { state.authFailed = true; } });
    await mcpServer.connect(transport);

    await transport.handleRequest(req, res, req.body);
  });

  // ── GET /mcp ── SSE stream for server-initiated messages ─────────────
  app.get('/mcp', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (!sessionId) {
      res.status(400).json({ error: 'mcp-session-id header is required' });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (rejectIfNotOwner(req, session, res)) return;
    if (await rejectIfKeyRevoked(sessions, sessionId, session, res)) return;

    await session.transport.handleRequest(req, res);
  });

  // ── DELETE /mcp ── terminate session ─────────────────────────────────
  app.delete('/mcp', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (!sessionId) {
      res.status(400).json({ error: 'mcp-session-id header is required' });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    // 세션을 닫는 것도 연 쪽만 할 수 있다
    if (rejectIfNotOwner(req, session, res)) return;

    await session.transport.handleRequest(req, res);
  });

  // ── GET /health ── health check ──────────────────────────────────────
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      transport: 'streamable-http',
      activeSessions: sessions.size,
    });
  });

  // 처리하다 난 오류는 JSON 으로 답한다 — Express 의 기본 오류 페이지를 내보내지 않는다 (#1470)
  app.use(errorAsJson);

  return { app, sessions };
}

/**
 * Start the MCP server in HTTP (Streamable HTTP) mode.
 *
 * Authentication: Clients must provide their VCC API Key as a Bearer token.
 * The MCP server forwards it as X-API-Key to the backend for per-user auth.
 */
export async function startHttpServer() {
  const port = parseInt(process.env.MCP_PORT, 10) || 3100;

  const { app, sessions } = createHttpApp();

  // ── Start listening ──────────────────────────────────────────────────
  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`MCP HTTP server listening on port ${val(port)}`);
    console.log(`  Endpoint: http://0.0.0.0:${val(port)}/mcp`);
    console.log(`  Health:   http://0.0.0.0:${val(port)}/health`);
    console.log('  Auth:     Bearer token (VCC API Key) required');
    const warning = mediaBaseUrlWarning();
    if (warning) console.warn(`\n⚠️  ${val(warning)}\n`);
  });

  // ── Graceful shutdown ────────────────────────────────────────────────
  const shutdown = async () => {
    console.log('\nShutting down MCP HTTP server...');

    // Close all active sessions
    for (const [id, session] of sessions) {
      try {
        await session.transport.close();
      } catch { /* ignore */ }
      sessions.delete(id);
    }

    httpServer.close(() => {
      console.log('MCP HTTP server stopped.');
      process.exit(0);
    });

    // Force exit after 5 seconds
    setTimeout(() => process.exit(1), 5000);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
