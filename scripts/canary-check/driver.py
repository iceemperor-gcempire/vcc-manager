# 흐름 구동: 성공·실패를 섞어 돌리고 모든 응답을 out/resp/ 에 남긴다. 표식 값은 출력하지 않는다.
import json, os, sys, time, urllib.request, urllib.error, secrets
D = os.environ['CANARY_WORK']; OUT = os.path.join(D, 'out', 'resp'); os.makedirs(OUT, exist_ok=True)
REPO = sys.argv[1]
M = json.load(open(os.path.join(D, 'markers.json')))
DYN = {}
API = 'http://127.0.0.1:3936/api'; STUB = 'http://127.0.0.1:9936'; MCP = 'http://127.0.0.1:4936/mcp'
n = [0]; steps = []
def raw(method, url, body=None, headers=None, label='', timeout=90, data=None):
    h = dict(headers or {})
    # 화면이 붙이는 헤더 — 키 없이 보내는 쓰기 요청에 필요하다. bare=True 면 붙이지 않는다 (서버가 거절하는지 볼 때)
    if url.startswith(API) and not h.pop('__bare__', None): h.setdefault('X-VCC-Request', '1')
    if body is not None: data = json.dumps(body).encode(); h.setdefault('Content-Type', 'application/json')
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        r = urllib.request.urlopen(req, timeout=timeout); code = r.status; txt = r.read(); rh = dict(r.headers)
    except urllib.error.HTTPError as e:
        code = e.code; txt = e.read(); rh = dict(e.headers)
    except Exception as e:
        code = -1; txt = ('EXC ' + type(e).__name__).encode(); rh = {}
    n[0] += 1
    open(os.path.join(OUT, '%03d-%s.txt' % (n[0], label or 'x')), 'wb').write(json.dumps(rh).encode() + b'\n' + txt)
    steps.append((label, code))
    try: return code, json.loads(txt), rh
    except Exception: return code, txt.decode('utf-8', 'replace'), rh
def api(method, path, body=None, auth='jwt', label='', **kw):
    h = {}
    if auth == 'jwt' and 'JWT_TOKEN' in DYN: h.update(as_session(DYN['JWT_TOKEN']))
    if auth == 'key': h['X-API-Key'] = DYN['API_KEY']
    return raw(method, API + path, body, h, label, **kw)
def session_of(rh):
    # 로그인 응답이 심은 쿠키에서 토큰을 꺼낸다 (본문에는 없다)
    line = next((v for k, v in rh.items() if k.lower() == 'set-cookie' and v.startswith('vcc_session=')), '')
    return line.split(';')[0].split('=', 1)[1] if line else None
SIDS = {}
def as_session(tok):
    # 화면이 하는 대로: 쿠키와 함께 그 로그인의 번호를 싣는다 (번호는 /auth/me 가 준다)
    if tok not in SIDS:
        SIDS[tok] = dig(raw('GET', API + '/auth/me', None, {'Cookie': 'vcc_session=%s' % tok}, 'whoami')[1], 'session') or ''
    return {'Cookie': 'vcc_session=%s' % tok, 'X-VCC-Session': SIDS[tok]}
def mode(m):
    c, _, _ = raw('POST', STUB + '/__mode', {'mode': m}, label='stubmode')
    if c != 200:
        print('[canary] 가짜 서버의 응답 방식을 바꾸지 못했다 (%s) — 점검이 성립하지 않는다' % m); sys.exit(2)
def sse_events(text):
    """SSE 본문을 (이벤트 이름, 데이터) 목록으로 — 빈 줄로 끝난 이벤트만 센다 (끊긴 마지막 조각은 버린다)"""
    events = []
    if not isinstance(text, str): return events
    blocks = text.replace('\r\n', '\n').split('\n\n')
    for block in blocks[:-1]:
        name, data = 'message', []
        for line in block.split('\n'):
            if line.startswith('event:'): name = line[6:].strip()
            elif line.startswith('data:'): data.append(line[5:].lstrip())
        if data: events.append((name, '\n'.join(data)))   # 데이터가 없는 덩어리(주석 · 하트비트)는 이벤트가 아니다
    return events
def last_event(text):
    events = sse_events(text)
    return events[-1][0] if events else 'none'
def rpc_result(body, want_id):
    """MCP 응답(JSON 또는 SSE)에서 그 요청의 JSON-RPC 답을 찾는다. 돌려주는 값: 'ok' · 'tool-error' · 'rpc-error' · 'none'"""
    msgs = [body] if isinstance(body, dict) else []
    for _, data in sse_events(body if isinstance(body, str) else ''):
        try: msgs.append(json.loads(data))
        except Exception: pass
    for msg in msgs:
        if not isinstance(msg, dict) or msg.get('jsonrpc') != '2.0' or msg.get('id') != want_id: continue
        if 'error' in msg: return 'rpc-error'
        if isinstance(msg.get('result'), dict): return 'tool-error' if msg['result'].get('isError') is True else 'ok'
    return 'none'
def dig(o, *ks):
    for k in ks:
        if isinstance(o, dict): o = o.get(k)
        else: return None
    return o

# A. 계정
c, r, _ = api('POST', '/auth/signup', {'email': 'canary-admin@example.com', 'password': M['ADMIN_PASSWORD'], 'confirmPassword': M['ADMIN_PASSWORD'], 'nickname': 'canaryadmin'}, auth=None, label='signup-admin')
# 관리자 권한은 메일 소유가 확인된 계정에만 붙는다 — 설치자가 하듯 서버에서 확인 처리한 뒤 다시 로그인한다
import subprocess
COMPOSE = ['docker', 'compose', '-p', 'vcc-canary', '-f', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'docker-compose.yml'), '--env-file', os.path.join(D, 'canary.env')]
verify = subprocess.run(COMPOSE + ['exec', '-T', 'backend', 'node', 'src/scripts/verifyEmail.js', 'canary-admin@example.com', '--apply'], capture_output=True, text=True)
if verify.returncode != 0:
    print('[canary] 관리자 메일 확인 처리에 실패했다 — 점검이 성립하지 않는다'); sys.exit(2)
c, r, rh = api('POST', '/auth/signin', {'email': 'canary-admin@example.com', 'password': M['ADMIN_PASSWORD']}, auth=None, label='signin-admin')
tok = session_of(rh)
signin_line = next((v for k, v in rh.items() if k.lower() == 'set-cookie'), '')
# 로그인 토큰은 본문에 없고, 쿠키는 스크립트가 읽지 못한다
SESSION_SHAPE = ('token' not in json.dumps(r), 'httponly' in signin_line.lower(), 'samesite=lax' in signin_line.lower())
if not tok:
    print('[canary] 관리자로 로그인하지 못했다 (%s) — 점검이 성립하지 않는다' % c); sys.exit(2)
DYN['JWT_TOKEN'] = tok
# 없앤 가입 헤더를 붙여 가입해 본다 — 붙이든 말든 관리자가 되지 않아야 한다
c, r, _ = raw('POST', API + '/auth/signup', {'email': 'canary-user@example.com', 'password': M['USER_PASSWORD'], 'confirmPassword': M['USER_PASSWORD'], 'nickname': 'canaryuser'}, {'X-E2E-Admin-Secret': 'anything'}, 'signup-user')
# 가입만 한 계정은 관리자가 아니다 — 관리자였다면 바로 승인돼 로그인된다. 승인 대기라 로그인이 거절된다(403).
# 테스트용 명령을 서버에서 실행한 뒤에는 관리자 기능에 닿는다 (가입 요청으로 관리자가 되는 길은 없다)
before = api('POST', '/auth/signin', {'email': 'canary-user@example.com', 'password': M['USER_PASSWORD']}, auth=None, label='user-signin-before')[0]
c2, r2, _ = api('POST', '/auth/signup', {'email': 'canary-grant@example.com', 'password': M['USER_PASSWORD'], 'confirmPassword': M['USER_PASSWORD'], 'nickname': 'canarygrant'}, auth=None, label='signup-grant')
grant = subprocess.run(COMPOSE + ['exec', '-T', '-e', 'ALLOW_TEST_ADMIN=1', 'backend', 'node', 'src/scripts/grantTestAdmin.js', 'canary-grant@example.com', '--apply'], capture_output=True, text=True)
# 테스트 관리자는 로그인 화면으로 들어가지 않는다 — 로그인하면 관리자 여부가 ADMIN_EMAILS 기준으로 다시 정해진다.
# 서버에서 그 계정의 로그인을 직접 발급해 쓴다 (서버에서 명령을 실행할 수 있어야 하는 테스트용 경로)
MINT = "const mongoose=require('mongoose');const User=require('./src/models/User');const {generateJWT}=require('./src/middleware/auth');(async()=>{await mongoose.connect(process.env.MONGODB_URI);const u=await User.findOne({email:process.argv[1]});if(!u)process.exit(3);process.stdout.write(generateJWT(u));await mongoose.disconnect();})().catch(()=>process.exit(1));"
grant_tok = subprocess.run(COMPOSE + ['exec', '-T', 'backend', 'node', '-e', MINT, 'canary-grant@example.com'], capture_output=True, text=True).stdout.strip()
after = raw('GET', API + '/admin/users', None, as_session(grant_tok), 'grant-admin-after')[0]
refused = subprocess.run(COMPOSE + ['exec', '-T', 'backend', 'node', 'src/scripts/grantTestAdmin.js', 'canary-user@example.com', '--apply'], capture_output=True, text=True)
# 로그아웃하면 그 전에 받은 토큰이 죽는다
raw('POST', API + '/auth/logout', {}, as_session(grant_tok), 'grant-logout')
after_logout = raw('GET', API + '/admin/users', None, as_session(grant_tok), 'grant-admin-after-logout')[0]
ADMIN_GATE = (before, grant.returncode, after, refused.returncode, after_logout)
DYN['WRONG_PASSWORD'] = 'CNRYWRONG' + secrets.token_hex(10) + 'a1!'
api('POST', '/auth/signin', {'email': 'canary-admin@example.com', 'password': DYN['WRONG_PASSWORD']}, auth=None, label='signin-wrong')
DYN['BAD_BODY'] = 'CNRYBADBODY' + secrets.token_hex(10)
raw('POST', API + '/auth/signin', None, {'Content-Type': 'application/json'}, 'signin-badjson', data=('{"email":"a@example.com","password":"' + DYN['BAD_BODY'] + '"').encode())
# B. 키
for scope, name in (('api', 'API_KEY'), ('mcp', 'MCP_KEY')):
    c, r, _ = api('POST', '/apikeys', {'name': 'canary-' + scope, 'scope': scope}, label='apikey-' + scope)
    def find(o):
        if isinstance(o, str) and o.startswith('vcc') and len(o) > 30: return o
        if isinstance(o, dict):
            for v in o.values():
                f = find(v)
                if f: return f
        return None
    k = find(r); assert k, ('no key', scope, c); DYN[name] = k
api('GET', '/users/profile', auth='key', label='profile-by-key')
raw('GET', API + '/users/profile', None, {'X-API-Key': 'vcc_' + '0' * 40}, 'profile-badkey')
# C. 서버
mode('ok'); servers = {}
for st, kn in (('OpenAI', 'KEY_OPENAI'), ('OpenAI Compatible', 'KEY_COMPAT'), ('Gemini', 'KEY_GEMINI')):
    c, r, _ = api('POST', '/servers', {'name': 'canary-' + st, 'serverType': st, 'serverUrl': 'http://stub:9000', 'configuration': {'apiKey': M[kn]}}, label='server-create')
    sid = dig(r, 'data', 'server', '_id') or dig(r, 'data', '_id'); assert sid, ('no server', st, c); servers[st] = sid
# E. 작업판
boards = {}
CHAT_BOARDS = ('OpenAI-text', 'OpenAI Compatible-text', 'Gemini-text')
for st, fmt, tpl in (('OpenAI Compatible', 'text', 'OpenAI Compatible-text'), ('Gemini', 'text', 'Gemini-text'), ('OpenAI', 'text', 'OpenAI-text'), ('OpenAI', 'image', 'OpenAI-image'), ('Gemini', 'image', 'Gemini-image')):
    t = json.load(open(os.path.join(REPO, 'frontend/src/templates', tpl + '.json'))); t.pop('_template', None)
    for f in t['additionalInputFields']:
        if f['name'] == 'base_model' and tpl != 'OpenAI-image': f['defaultValue'] = 'canary-model'
    t.update({'name': 'canary ' + tpl, 'serverId': servers[st], 'outputFormat': fmt})
    c, r, _ = api('POST', '/workboards', t, label='board-create')
    bid = dig(r, 'data', 'workboard', '_id') or dig(r, 'data', '_id') or dig(r, 'workboard', '_id')
    boards[tpl] = (bid, t)
    if not bid: print('board create failed', tpl, c)
def defaults(t):
    d = {}
    for f in t['additionalInputFields']:
        if f.get('defaultValue') not in (None, '') and f['type'] != 'image': d[f['name']] = f['defaultValue']
    return d
def wait_job(jid, label):
    for _ in range(40):
        c, r, _ = api('GET', '/jobs/' + jid, label=label)
        st = dig(r, 'status') or dig(r, 'data', 'job', 'status') or dig(r, 'job', 'status') or dig(r, 'data', 'status')
        if st in ('completed', 'failed', 'cancelled'): return st
        time.sleep(1.5)
    return 'timeout'
results = []
for m in ('ok', 'e401', 'e500', 'garbage'):
    mode(m)
    for st, sid in servers.items():
        c, r, _ = api('POST', '/servers/%s/health-check' % sid, {}, label='health-' + m)
        api('POST', '/servers/%s/models/sync' % sid, {}, label='sync-' + m)
    time.sleep(3)
    for st, sid in servers.items():
        api('GET', '/servers/%s/models/status' % sid, label='syncstatus-' + m)
    for tpl in ('OpenAI Compatible-text', 'Gemini-text'):
        bid, t = boards[tpl]
        if not bid: continue
        inp = defaults(t); inp['userPrompt'] = 'say hi ' + M['PROMPT_TEXT']
        c, r, _ = api('POST', '/jobs/generate-prompt', {'workboardId': bid, 'inputData': inp}, label='text-%s' % m)
        # 응답은 늘 200 으로 열리는 SSE 다 — 끝났는지는 마지막 이벤트로 본다
        ended = last_event(r)
        results.append(('text', tpl, m, c, ended))
    for tpl in ('OpenAI-image', 'Gemini-image'):
        bid, t = boards[tpl]
        if not bid: continue
        body = {'workboardId': bid, 'prompt': 'a red cube ' + M['PROMPT_TEXT'], 'additionalParams': defaults(t)}
        body.update(defaults(t))
        c, r, _ = api('POST', '/jobs/generate', body, auth='key', label='image-%s' % m)
        jid = dig(r, 'job', 'id') or dig(r, 'data', 'job', '_id') or dig(r, 'job', '_id') or dig(r, 'data', '_id') or dig(r, 'jobId') or dig(r, 'data', 'jobId')
        st = wait_job(jid, 'jobstatus-' + m) if jid else 'nojob'
        results.append(('image', tpl, m, c, st))
        if not jid and m == 'ok': print('image submit failed', tpl, c)
# H. 채팅 — 세 종류 서버의 텍스트 판으로 대화한다 (OpenAI 는 Responses, Gemini 는 Interactions, OpenAI Compatible 은 chat/completions).
# 정상 · 401 · 500 · HTML · 200 으로 연 스트림 안의 오류. 실패한 대화도 저장되니, 저장된 대화와 목록을 응답으로 남긴다
chat_seen = []; chat_sessions = []
CHAT_MODES = ('ok', 'e401', 'e500', 'garbage', 'sse_error')
# 서버 종류마다 채팅이 부르는 경로. 요청마다 글에 표시(canaryreq-…)를 넣고, 흉내 서버가 그 표시를 그 경로에서 받았는지 본다
# — 흉내 서버를 부르기 전에 백엔드 안에서 끝난 대화를 "실패 대화"로 세지 않게. 다른 흐름 · 다른 요청의 표시는 섞이지 않는다
CHAT_PATHS = {'OpenAI-text': '/v1/responses', 'OpenAI Compatible-text': '/v1/chat/completions', 'Gemini-text': '/v1beta/interactions'}
seen_reset = raw('POST', STUB + '/__seen_reset', {}, label='stubseen')[0]
for m in CHAT_MODES:
    mode(m)
    for tpl in CHAT_BOARDS:
        bid, t = boards[tpl]
        if not bid: continue
        tag = 'canaryreq-' + secrets.token_hex(8)
        c, r, _ = api('POST', '/chat/messages', {'workboardId': bid, 'text': 'hello %s %s' % (tag, M['PROMPT_TEXT']), 'requestId': 'canary' + secrets.token_hex(8)}, label='chat-%s' % m, timeout=120)
        chat_seen.append((tpl, m, c, last_event(r), tag))
        for name, data in sse_events(r):
            if name == 'session':
                try: sid_ = json.loads(data).get('sessionId')
                except Exception: sid_ = None
                # 글 말고 다른 꼴이 오면 세지 않는다 — 아래의 개수 확인에서 모자란 것으로 드러난다
                if isinstance(sid_, str) and sid_: chat_sessions.append(sid_)
seen_code, stub_seen, _ = raw('GET', STUB + '/__seen', label='stubseen')
stub_seen = stub_seen if seen_code == 200 and isinstance(stub_seen, dict) else {}
def reached(tag, m, path):
    # 그 요청의 표시를, 그 응답 방식일 때, 그 서버 종류의 경로에서 받았는가
    v = stub_seen.get('%s %s %s' % (tag, m, path))
    return isinstance(v, int) and not isinstance(v, bool) and v > 0
chat_missing = ['%s %s' % (m, tpl) for tpl, m, _, _, tag in chat_seen if not reached(tag, m, CHAT_PATHS[tpl])]
mode('ok')
api('GET', '/chat/sessions?limit=50', label='chat-list')
chat_got = sum(1 for cs in set(chat_sessions) if api('GET', '/chat/sessions/' + cs, label='chat-get')[0] == 200)
# G. 비밀번호 재설정 (메일 성공·실패)
mode('ok'); api('POST', '/auth/forgot-password', {'email': 'canary-admin@example.com'}, auth=None, label='forgot-ok')
mode('smtpfail'); api('POST', '/auth/forgot-password', {'email': 'canary-user@example.com'}, auth=None, label='forgot-smtpfail')
# K. 조회 응답
mode('e500')
for p in ('/servers', '/servers/' + servers['OpenAI'], '/workboards?limit=50', '/jobs?limit=50', '/history?limit=50', '/users/profile', '/admin/users', '/conversations?limit=50', '/apikeys', '/dashboard', '/auth/me'):
    api('GET', p, label='get')
for tpl, (bid, t) in boards.items():
    if bid: api('GET', '/workboards/' + bid, label='board-get')
api('PUT', '/servers/' + servers['Gemini'], {'serverUrl': 'http://stub:9000/'}, label='server-update')
# J. MCP
def mcp(body, sid=None, label='mcp'):
    h = {'Authorization': 'Bearer ' + DYN['MCP_KEY'], 'Accept': 'application/json, text/event-stream'}
    if sid: h['mcp-session-id'] = sid
    return raw('POST', MCP, body, h, label)
mcp_seen = []
MCP_OWNER = (None, None)
c, r, rh = mcp({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-03-26', 'capabilities': {}, 'clientInfo': {'name': 'canary', 'version': '0'}}}, label='mcp-init')
sid = rh.get('mcp-session-id') or rh.get('Mcp-Session-Id')
if sid:
    mcp({'jsonrpc': '2.0', 'method': 'notifications/initialized'}, sid, 'mcp-inited')
    mcp({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_workboards', 'arguments': {}}}, sid, 'mcp-list')
    # 세션 번호만으로는 그 세션을 쓸 수 없다 — 키 없이, 다른 키(범용 키)로 불러 본다
    no_key = raw('POST', MCP, {'jsonrpc': '2.0', 'id': 20, 'method': 'tools/call', 'params': {'name': 'list_workboards', 'arguments': {}}}, {'mcp-session-id': sid, 'Accept': 'application/json, text/event-stream'}, 'mcp-nokey')[0]
    other_key = raw('POST', MCP, {'jsonrpc': '2.0', 'id': 21, 'method': 'tools/call', 'params': {'name': 'list_workboards', 'arguments': {}}}, {'mcp-session-id': sid, 'Authorization': 'Bearer ' + DYN['API_KEY'], 'Accept': 'application/json, text/event-stream'}, 'mcp-otherkey')[0]
    MCP_OWNER = (no_key, other_key)
    b = boards['OpenAI Compatible-text'][0]
    for m in ('e500', 'e401', 'garbage', 'ok'):
        mode(m)
        mc, mr, _ = mcp({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'generate_text', 'arguments': {'workboard_id': b, 'workboardId': b, 'prompt': 'hi ' + M['PROMPT_TEXT'], 'user_prompt': 'hi ' + M['PROMPT_TEXT']}}}, sid, 'mcp-text-' + m)
        mcp_seen.append((m, rpc_result(mr, 3) if mc == 200 else 'none'))
        mcp({'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'list_jobs', 'arguments': {}}}, sid, 'mcp-jobs-' + m)
else: print('mcp init failed', c)
# I. 백업
mode('ok'); c, r, _ = api('POST', '/admin/backup', {}, label='backup-start')
bj = dig(r, 'data', 'backupJobId') or dig(r, 'backupJobId') or dig(r, 'data', 'jobId') or dig(r, 'data', '_id') or dig(r, 'data', 'job', '_id')
bst = 'nojob'
if bj:
    for _ in range(60):
        c, r, _ = api('GET', '/admin/backup/status/' + bj, label='backup-status')
        bst = dig(r, 'data', 'status') or dig(r, 'status') or dig(r, 'data', 'job', 'status')
        if bst in ('completed', 'failed'): break
        time.sleep(2)
else: print('backup start failed', c)
# 로그아웃은 그 로그인 하나만 끊는다 — 같은 계정으로 한 번 더 로그인해 그쪽만 로그아웃해 본다
c, r, rh = api('POST', '/auth/signin', {'email': 'canary-admin@example.com', 'password': M['ADMIN_PASSWORD']}, auth=None, label='signin-admin-second')
second = session_of(rh)
out = raw('POST', API + '/auth/logout', {}, as_session(second), 'second-logout')[0] if second else -2
second_after = raw('GET', API + '/users/profile', None, as_session(second), 'second-after-logout')[0] if second else -2
first_after = api('GET', '/users/profile', label='first-after-second-logout')[0]
LOGOUT_SCOPE = (out, second_after, first_after)
# 브라우저 로그인의 문 (#1417): 로그인 토큰을 헤더로 보내면 받지 않고, 화면 헤더가 없는 쓰기 요청도 받지 않는다. 키로 온 요청은 헤더 없이도 된다
by_header = raw('GET', API + '/users/profile', None, {'Authorization': 'Bearer %s' % DYN['JWT_TOKEN']}, 'gate-bearer')[0]
bare_write = raw('PUT', API + '/users/profile', {}, {'Cookie': 'vcc_session=' + DYN['JWT_TOKEN'], '__bare__': 1}, 'gate-bare-write')[0]
bare_signin = raw('POST', API + '/auth/signin', {'email': 'canary-admin@example.com', 'password': M['ADMIN_PASSWORD']}, {'__bare__': 1}, 'gate-bare-signin')[0]
key_write = raw('PUT', API + '/users/profile', {}, {'X-API-Key': DYN['API_KEY'], '__bare__': 1}, 'gate-key-write')[0]
# 읽기 요청도 화면 헤더가 없으면 받지 않는다 (링크 · 주소 이동으로는 못 붙인다). 키 헤더만 붙여 로그아웃시키는 것도 안 된다
bare_read = raw('GET', API + '/users/profile', None, {'Cookie': 'vcc_session=' + DYN['JWT_TOKEN'], '__bare__': 1}, 'gate-bare-read')[0]
fake_key_logout = raw('POST', API + '/auth/logout', {}, {'Cookie': 'vcc_session=' + DYN['JWT_TOKEN'], 'X-API-Key': 'x', '__bare__': 1}, 'gate-fakekey-logout')[0]
# 다른 탭에서 로그인이 바뀐 화면의 쓰기 — 번호가 없거나 다른 로그인의 번호면 받지 않는다
no_sid_write = raw('PUT', API + '/users/profile', {}, {'Cookie': 'vcc_session=' + DYN['JWT_TOKEN']}, 'gate-nosid-write')[0]
old_sid_write = raw('PUT', API + '/users/profile', {}, {'Cookie': 'vcc_session=' + DYN['JWT_TOKEN'], 'X-VCC-Session': SIDS.get(second, 'x') or 'x'}, 'gate-oldsid-write')[0]
# 다른 로그인의 번호를 실은 로그아웃은 지금의 로그인을 끊지 못한다
old_sid_logout = raw('POST', API + '/auth/logout', {}, {'Cookie': 'vcc_session=' + DYN['JWT_TOKEN'], 'X-VCC-Session': SIDS.get(second, 'x') or 'x'}, 'gate-oldsid-logout')[0]
still_in = api('GET', '/users/profile', label='gate-still-in')[0]
BROWSER_GATE = (by_header, bare_write, bare_signin, key_write, bare_read, fake_key_logout, no_sid_write, old_sid_write, old_sid_logout, still_in)
# Google 로그인 — 시작한 브라우저와 돌아온 브라우저가 같은지 (제공자에게 가기 전에 우리 쪽에서 끝나는 확인만 본다)
import http.client, urllib.parse
def hop(path, cookie=None):
    c = http.client.HTTPConnection('127.0.0.1', 3936, timeout=30)
    c.request('GET', '/api' + path, headers=({'Cookie': cookie} if cookie else {}))
    r = c.getresponse(); r.read(); out = (r.status, r.getheader('Location') or '', r.getheader('Set-Cookie') or ''); c.close()
    steps.append(('google' + path.split('?')[0], out[0])); return out
g_code, g_loc, g_cookie = hop('/auth/google')
g_state = (urllib.parse.parse_qs(urllib.parse.urlparse(g_loc).query).get('state') or [''])[0]
g_pair = g_cookie.split(';')[0]
g_bound = len(g_state) == 43 and g_pair == 'vcc_oauth_state=' + g_state
no_cookie = hop('/auth/google/callback?code=x&state=' + g_state)
other = hop('/auth/google/callback?code=x&state=' + 'A' * 43, g_pair)
turned = lambda r: r[0] == 302 and 'error=auth_failed' in r[1]
with_code = hop('/auth/google?code=x')
GOOGLE_STATE = (g_code, g_bound, turned(no_cookie), turned(other), turned(with_code) and not with_code[2])
json.dump(DYN, open(os.path.join(D, 'dynamic.json'), 'w'))
from collections import Counter
print('steps', len(steps)); print('codes', sorted(Counter('%s:%s' % (l.split('-')[0], c) for l, c in steps).items()))
print('results', results); print('backup', bst)

# 흐름이 실제로 돌았는지 — 돌지 않았으면 "표식이 없다"가 아니라 "안 봤다"다. 그때는 실패로 끝낸다
ok_text = sum(1 for r in results if r[0] == 'text' and r[2] == 'ok' and r[3] == 200 and r[4] == 'done')
failed_text = sum(1 for r in results if r[0] == 'text' and r[2] != 'ok' and r[4] == 'error')
done_image = sum(1 for r in results if r[0] == 'image' and r[2] == 'ok' and r[4] == 'completed')
failed_image = sum(1 for r in results if r[0] == 'image' and r[2] != 'ok' and r[4] == 'failed')
mcp_calls = sum(1 for m, outcome in mcp_seen if outcome == ('ok' if m == 'ok' else 'tool-error'))
ok_chat = sum(1 for _, m, c, ended, _ in chat_seen if m == 'ok' and c == 200 and ended == 'done')
failed_chat = sum(1 for _, m, c, ended, _ in chat_seen if m != 'ok' and c == 200 and ended == 'error')
print('chat', [x[:4] for x in chat_seen]); print('chat stub reached %d/%d' % (len(chat_seen) - len(chat_missing), len(chat_seen)), 'missing', chat_missing)
problems = []
if len(boards) != 5 or not all(b[0] for b in boards.values()): problems.append('작업판 5개를 만들지 못했다')
if ok_chat != 3: problems.append('정상 채팅 %d/3' % ok_chat)
if failed_chat != 12: problems.append('실패 채팅 %d/12' % failed_chat)
if len(chat_sessions) != 15 or len(set(chat_sessions)) != 15 or chat_got != 15: problems.append('저장된 대화 %d/15 (서로 다른 것 %d) · 조회된 대화 %d/15' % (len(chat_sessions), len(set(chat_sessions)), chat_got))
if seen_reset != 200 or len(chat_seen) != 15 or chat_missing: problems.append('흉내 서버가 받은 채팅 요청 %d/15 (초기화 %s · 받지 못한 것: %s)' % (len(chat_seen) - len(chat_missing), seen_reset, ', '.join(chat_missing) or '없음'))
if ok_text != 2: problems.append('정상 텍스트 작업 %d/2' % ok_text)
if failed_text != 6: problems.append('실패 텍스트 작업 %d/6' % failed_text)
if done_image != 2: problems.append('정상 이미지 작업 %d/2' % done_image)
if failed_image != 6: problems.append('실패 이미지 작업 %d/6' % failed_image)
if not sid or mcp_calls != 4: problems.append('MCP 도구 호출(정상 1 · 실패 3) %d/4' % mcp_calls)
if bst != 'completed': problems.append('백업이 끝나지 않았다')
if not sid or MCP_OWNER != (401, 401): problems.append('MCP 세션 주인 확인 실패 (키 없이 %s · 다른 키로 %s — 기대 401 · 401)' % (MCP_OWNER if sid else ('?', '?')))
if LOGOUT_SCOPE != (204, 401, 200): problems.append('로그아웃 범위 확인 실패 (로그아웃 %s · 로그아웃한 토큰 %s · 같은 계정의 다른 토큰 %s — 기대 204 · 401 · 200)' % LOGOUT_SCOPE)
if ADMIN_GATE != (403, 0, 200, 2, 401): problems.append('관리자 문 확인 실패 (가입만 한 계정 %s · 명령 %s · 명령 뒤 %s · 표시 없이 실행 %s · 로그아웃 뒤 %s — 기대 403 · 0 · 200 · 2 · 401)' % ADMIN_GATE)
if GOOGLE_STATE != (302, True, True, True, True): problems.append('Google 로그인 확인 실패 (시작 %s · 쿠키와 같은 값 %s · 쿠키 없이 거절 %s · 다른 값 거절 %s · 시작 주소의 code 거절 %s — 기대 302 · True · True · True · True)' % GOOGLE_STATE)
if SESSION_SHAPE != (True, True, True): problems.append('로그인 응답 확인 실패 (본문에 토큰 없음 %s · HttpOnly %s · SameSite=Lax %s)' % SESSION_SHAPE)
if BROWSER_GATE != (401, 403, 403, 200, 403, 403, 409, 409, 409, 200): problems.append('브라우저 로그인의 문 확인 실패 (헤더로 보낸 토큰 %s · 화면 헤더 없는 쓰기 %s · 화면 헤더 없는 로그인 %s · 키로 온 쓰기 %s · 화면 헤더 없는 읽기 %s · 가짜 키 헤더로 로그아웃 %s · 번호 없는 쓰기 %s · 다른 로그인의 번호로 쓰기 %s · 다른 로그인의 번호로 로그아웃 %s · 그 뒤 로그인 상태 %s — 기대 401 · 403 · 403 · 200 · 403 · 403 · 409 · 409 · 409 · 200)' % BROWSER_GATE)
if not any(l == 'forgot-ok' and c == 200 for l, c in steps): problems.append('재설정 메일을 보내지 못했다')
if problems:
    print('[canary] 점검이 성립하지 않는다: ' + ' · '.join(problems))
    sys.exit(2)
