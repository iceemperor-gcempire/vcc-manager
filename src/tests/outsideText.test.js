const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');
const { outsideText, jsonErrorPlace, sentSecrets, NO_REDIRECT, MASK } = require('../utils/outsideText');

// 밖에서 온 글을 오류 문구 · 기록에 넣기 전에 거치는 곳 (#1412).
// 외부 서버가 돌려준 문구에 우리가 보낸 인증 값이 그대로 적혀 와도, 그 문구로 만든 오류에는 남지 않아야 한다.

const SECRET = 'zz-key-we-sent-must-not-come-back-zz';

describe('outsideText', () => {
  test('우리가 보낸 비밀 값이 글에 있으면 가린다 — 그대로 · 주소 인코딩 · base64', () => {
    const tricky = 'k/e+y=with spaces&more';
    const text = [
      `Incorrect API key provided: Bearer ${SECRET}.`,
      `url=/v1/x?key=${encodeURIComponent(tricky)}`,
      `basic ${Buffer.from(SECRET).toString('base64')}`,
      `raw ${tricky}`,
    ].join(' ');
    const out = outsideText(text, { secrets: [SECRET, tricky] });
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(tricky);
    expect(out).not.toContain(encodeURIComponent(tricky));
    expect(out).not.toContain(Buffer.from(SECRET).toString('base64'));
    expect(out.split(MASK).length - 1).toBe(4);
    expect(out.startsWith('Incorrect API key provided: Bearer <가림>.')).toBe(true);
  });

  test('한 값이 다른 값의 앞부분이어도 긴 쪽이 통째로 가려진다 (넘긴 순서와 무관)', () => {
    expect(outsideText('key abc123DEF456 end', { secrets: ['abc123', 'abc123DEF456'] })).toBe(`key ${MASK} end`);
    expect(outsideText('key abc123DEF456 end', { secrets: ['abc123DEF456', 'abc123'] })).toBe(`key ${MASK} end`);
  });

  test('주소 인코딩의 다른 표기(소문자 · + 로 적은 공백)와 base64url 도 가린다', () => {
    const secret = 'pa ss/wo+rd?x';
    const lower = encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    const form = encodeURIComponent(secret).replace(/%20/g, '+');
    const b64url = Buffer.from(secret).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const out = outsideText(`a ${lower} b ${form} c ${b64url} d`, { secrets: [secret] });
    expect(out).toBe(`a ${MASK} b ${MASK} c ${MASK} d`);
  });

  test('여러 번 나와도 전부 가린다', () => {
    expect(outsideText(`${SECRET} / ${SECRET} / ${SECRET}`, { secrets: [SECRET] })).toBe(`${MASK} / ${MASK} / ${MASK}`);
  });

  test('비밀 값에 정규식 글자가 있어도 글자 그대로 찾는다', () => {
    const secret = 'a.b*c+(d)[e]$^|\\';
    expect(outsideText(`x ${secret} y axbxc`, { secrets: [secret] })).toBe(`x ${MASK} y axbxc`);
  });

  test('한 줄로 만들고 길이를 자른다', () => {
    expect(outsideText('첫 줄\n둘째 줄\r\n\t셋째 넷째')).toBe('첫 줄 둘째 줄 셋째 넷째');
    const long = outsideText('a'.repeat(5000));
    expect(long.length).toBeLessThan(520);
    expect(long).toContain('(5000자)');
    expect(outsideText('a'.repeat(300), { max: 120 }).length).toBeLessThan(140);
  });

  test('가린 뒤에 자른다 — 잘린 자리에 비밀 값의 앞부분이 남지 않는다', () => {
    const out = outsideText(`${'x'.repeat(490)}${SECRET}`, { secrets: [SECRET] });
    expect(out).not.toContain(SECRET.slice(0, 8));
  });

  test('짧은 값 · 빈 값 · 글이 아닌 값은 가릴 값으로 쓰지 않는다 (문구를 망가뜨리지 않는다)', () => {
    expect(outsideText('the model is not available', { secrets: ['', 'the', null, undefined, 42, {}] })).toBe('the model is not available');
  });

  test.each([[undefined], [null], [42], [{ message: SECRET }], [[SECRET]], ['']])('글이 아니면 빈 글 (%p)', (value) => {
    expect(outsideText(value, { secrets: [SECRET] })).toBe('');
  });

  test('던지지 않는다', () => {
    const hostile = { get length() { throw new Error('x'); } };
    expect(() => outsideText('글', { secrets: hostile })).not.toThrow();
    expect(() => outsideText('글', null)).not.toThrow();
  });
});

describe('jsonErrorPlace', () => {
  test('위치만 꺼낸다 — 읽던 원문의 조각은 옮기지 않는다', () => {
    const err = new SyntaxError(`Unexpected token 'z', "{"a": ${SECRET}" is not valid JSON at position 6 (line 1 column 7)`);
    expect(jsonErrorPlace(err)).toBe('position 6, line 1 column 7');
    expect(jsonErrorPlace(new SyntaxError('Unexpected token } in JSON at position 42'))).toBe('position 42');
  });

  test('읽던 원문에 같은 글자가 있어도 위치로 읽지 않는다 — 문구의 끝에 붙은 것만', () => {
    expect(jsonErrorPlace(new SyntaxError('Unexpected token \'p\', "position 123 line 9 column 9" is not valid JSON'))).toBe('');
    let real;
    try { JSON.parse('position 123'); } catch (e) { real = e; }
    expect(jsonErrorPlace(real)).not.toContain('123');
  });

  test('위치가 없으면 빈 글, 오류가 아니어도 던지지 않는다', () => {
    expect(jsonErrorPlace(new SyntaxError(`"${SECRET}" is not valid JSON`))).toBe('');
    expect(jsonErrorPlace(undefined)).toBe('');
    expect(jsonErrorPlace({ message: { toString() { throw new Error('x'); } } })).toBe('');
  });
});

describe('sentSecrets — 이 호출에 보낸 인증 값', () => {
  test('키와, 주소에 적힌 사용자 정보(Basic 인증으로 나간다)를 모은다', () => {
    const secrets = sentSecrets('http://us%40er:p%40ss-word@llm.example.com:8080/v1', SECRET);
    expect(secrets).toContain(SECRET);
    expect(secrets).toContain('p@ss-word');
    expect(secrets).toContain('us@er:p@ss-word');
    expect(secrets).not.toContain('us@er');   // 사용자 이름만은 가리지 않는다 — 평범한 낱말일 수 있다
    const basic = Buffer.from('us@er:p@ss-word').toString('base64');
    const out = outsideText(`denied Basic ${basic} for http://us%40er:p%40ss-word@llm.example.com:8080/v1 with p@ss-word`, { secrets });
    expect(out).not.toContain(basic);
    expect(out).not.toContain('p@ss-word');
    expect(out).not.toContain('p%40ss-word');
  });

  test('사용자 이름이나 비밀번호 한쪽만 있어도, 풀어 읽을 수 없는 꼴이어도 모은다', () => {
    expect(sentSecrets('http://onlyuser@h.example.com')).toEqual(expect.arrayContaining(['onlyuser:']));
    expect(outsideText('onlyuser-job failed', { secrets: sentSecrets('http://onlyuser:longpassword1@h.example.com') })).toBe('onlyuser-job failed');
    expect(sentSecrets('http://:onlypass123@h.example.com')).toEqual(expect.arrayContaining([':onlypass123', 'onlypass123']));
    expect(sentSecrets('http://u%ZZser:p%ZZass@h.example.com')).toEqual(expect.arrayContaining(['u%ZZser:p%ZZass', 'p%ZZass']));
  });

  test('대소문자를 가리지 않는 것은 %xx 의 16진수 글자뿐이다 — 값 자체의 글자는 그대로 견준다', () => {
    expect(outsideText('x ABC%2FDEF y', { secrets: ['AbC/DeF'] })).toBe('x ABC%2FDEF y');
    expect(outsideText('x AbC%2fDeF y', { secrets: ['AbC/DeF'] })).toBe(`x ${MASK} y`);
  });

  test('주소 인코딩은 대소문자를 섞어 적어도 가린다', () => {
    const secret = 'p@ss/word#1';
    const mixed = '%40'.toLowerCase() === '%40' ? 'p%40ss%2fword%231' : '';
    expect(outsideText(`x ${mixed} y`, { secrets: [secret] })).toBe(`x ${MASK} y`);
    expect(outsideText('x p%40ss%2Fword%231 y', { secrets: [secret] })).toBe(`x ${MASK} y`);
  });

  test('주소가 없거나 읽히지 않으면 키만', () => {
    expect(sentSecrets(undefined, SECRET)).toEqual([SECRET]);
    expect(sentSecrets('not a url', SECRET, null, '')).toEqual([SECRET]);
    expect(sentSecrets('http://plain.example.com')).toEqual([]);
  });
});

describe('인증 값을 실은 요청은 다른 주소로 넘어가지 않는다', () => {
  const fsx = require('fs');
  const pathx = require('path');

  test('NO_REDIRECT 는 리다이렉트를 따르지 않게 한다', () => {
    expect(NO_REDIRECT).toEqual({ maxRedirects: 0 });
    expect(Object.isFrozen(NO_REDIRECT)).toBe(true);
  });

  test('키를 헤더에 싣는 외부 호출은 모두 NO_REDIRECT 를 쓴다 (소스 확인)', () => {
    // 인증 헤더를 만드는 파일마다, 외부 호출의 수만큼 NO_REDIRECT(또는 maxRedirects = 0)가 있어야 한다
    const expected = {
      'services/openAIChatService.js': 2,
      'services/openAIResponsesService.js': 1,
      'services/gptImageService.js': 1,
      'services/dIceAllService.js': 1,
      'services/geminiService.js': 2,
      'services/geminiInteractionsService.js': 1, // 채팅의 Gemini 경로 (#1406)
      'services/modelMetadataService.js': 3,
      'services/loraMetadataService.js': 1,
      'models/Server.js': 1,
    };
    const counted = {};
    for (const rel of Object.keys(expected)) {
      const code = fsx.readFileSync(pathx.join(__dirname, '..', rel), 'utf8');
      counted[rel] = (code.match(/\.\.\.NO_REDIRECT|maxRedirects = 0/g) || []).length;
    }
    expect(counted).toEqual(expected);
  });

  test('인증 헤더를 만드는 파일이 위 목록 밖에 생기지 않았다', () => {
    const { listSourceFiles, ROOT } = require('../../scripts/log-call-rule');
    const where = listSourceFiles(['src'])
      .filter((file) => /['"`]?(Authorization|x-goog-api-key|x-api-key)['"`]?\]?\s*[:=]/i.test(fsx.readFileSync(file, 'utf8')))
      .map((file) => pathx.relative(ROOT, file).split(pathx.sep).join('/'))
      .sort();
    expect(where).toEqual([
      'src/models/Server.js',
      'src/services/dIceAllService.js',
      'src/services/geminiInteractionsService.js',
      'src/services/geminiService.js',
      'src/services/gptImageService.js',
      'src/services/loraMetadataService.js',
      'src/services/modelMetadataService.js',
      'src/services/openAIChatService.js',
      'src/services/openAIResponsesService.js',
    ]);
  });
});

describe('outboundGuard — 인증 값을 실은 요청은 어디서 보내든 리다이렉트를 따르지 않는다', () => {
  const axiosLib = require('axios');
  const { carriesCredentials } = require('../utils/outboundGuard');

  /** 실제 axios 를 거치되 전송만 가로채, 보내려던 요청 설정을 돌려받는다 */
  const sent = async (config) => {
    let seen = null;
    await axiosLib.request({ ...config, adapter: async (cfg) => { seen = cfg; return { data: {}, status: 200, statusText: 'OK', headers: {}, config: cfg }; } });
    return seen;
  };

  test.each([
    ['Authorization 헤더', { url: 'http://h.example.com/x', headers: { Authorization: 'Bearer abc' } }],
    ['x-goog-api-key 헤더', { url: 'http://h.example.com/x', headers: { 'X-Goog-Api-Key': 'abc' } }],
    ['x-api-key 헤더', { url: 'http://h.example.com/x', headers: { 'x-api-key': 'abc' } }],
    ['주소의 사용자 정보', { url: 'http://user:pass@h.example.com/x' }],
    ['주소의 사용자 이름만', { url: 'http://user@h.example.com/x' }],
    ['auth 옵션', { url: 'http://h.example.com/x', auth: { username: 'u', password: 'p' } }],
  ])('%s 가 있으면 리다이렉트를 끈다 — 호출하는 쪽이 따로 적지 않아도', async (_label, config) => {
    expect(carriesCredentials(config)).toBe(true);
    expect((await sent({ method: 'get', ...config })).maxRedirects).toBe(0);
  });

  test('인증 값이 없는 요청은 건드리지 않는다', async () => {
    expect(carriesCredentials({ url: 'http://h.example.com/x', headers: { Accept: 'a', Authorization: '' } })).toBe(false);
    expect((await sent({ method: 'get', url: 'http://h.example.com/x' })).maxRedirects).not.toBe(0);
  });

  test('호출하는 쪽이 리다이렉트를 켜 두어도 인증 값이 있으면 끈다', async () => {
    expect((await sent({ method: 'get', url: 'http://h.example.com/x', headers: { Authorization: 'Bearer abc' }, maxRedirects: 5 })).maxRedirects).toBe(0);
  });

  test('읽을 수 없는 주소에도 던지지 않는다', () => {
    expect(carriesCredentials({ url: 'not a url' })).toBe(false);
    expect(carriesCredentials(undefined)).toBe(false);
  });

  test('서버가 시작할 때와, 인증 값을 보내는 모듈이 스스로 불러 둔다 (소스 확인)', () => {
    const fsg = require('fs'); const pathg = require('path');
    const has = (rel) => /require\('(\.\.?\/)+utils\/outboundGuard'\)/.test(fsg.readFileSync(pathg.join(__dirname, '..', rel), 'utf8'));
    for (const rel of ['server.js', 'models/Server.js', 'services/comfyUIService.js', 'services/openAIChatService.js', 'services/openAIResponsesService.js', 'services/gptImageService.js', 'services/geminiService.js', 'services/geminiInteractionsService.js', 'services/dIceAllService.js', 'services/modelMetadataService.js', 'services/loraMetadataService.js']) {
      expect([rel, has(rel)]).toEqual([rel, true]);
    }
  });
});

describe('provider 서비스가 만드는 오류', () => {
  const axios = require('axios');
  afterEach(() => jest.restoreAllMocks());

  /** 인증 헤더를 오류 문구에 되돌려 적는 서버 */
  const echoing = (status = 401) => jest.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const sent = [config?.headers?.Authorization, config?.headers?.['x-goog-api-key'], url].filter(Boolean).join(' ');
    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data: { error: { message: `Incorrect API key provided: ${sent}` } } };
    throw err;
  });

  test('OpenAI 호환 채팅: 문구는 남고 보낸 키는 가려진다', async () => {
    echoing();
    const { complete } = require('../services/openAIChatService');
    const run = complete('http://llm.example.com', SECRET, [{ role: 'user', content: 'hi' }], { model: 'example-model' });
    await expect(run).rejects.toThrow('OpenAI: Incorrect API key provided: Bearer <가림>');
    await expect(run).rejects.not.toThrow(SECRET);
  });

  test('OpenAI 이미지: 문구는 남고 보낸 키는 가려진다', async () => {
    echoing();
    const { generateImage } = require('../services/gptImageService');
    const run = generateImage('http://img.example.com', SECRET, 'a cube', { model: 'gpt-image-2.5-flare' });
    await expect(run).rejects.toThrow('Incorrect API key provided');
    await expect(run).rejects.not.toThrow(SECRET);
  });

  test('주소에 사용자 정보가 있는 서버: 되돌아온 Basic 인증 값도 가려진다', async () => {
    jest.spyOn(axios, 'post').mockImplementation(async () => {
      const err = new Error('Request failed with status code 401');
      err.response = { status: 401, data: { error: { message: `bad credentials Basic ${Buffer.from('gateuser:gate-pass-123').toString('base64')}` } } };
      throw err;
    });
    const { complete } = require('../services/openAIChatService');
    const run = complete('http://gateuser:gate-pass-123@llm.example.com', SECRET, [{ role: 'user', content: 'hi' }], { model: 'example-model' });
    await expect(run).rejects.toThrow('OpenAI: bad credentials Basic <가림>');
  });

  test('Gemini 모델 목록 조회도 키를 헤더로 보낸다', async () => {
    const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { models: [] } });
    const { getGeminiProviderModels } = require('../services/modelMetadataService');
    await getGeminiProviderModels('http://gemini.example.com', SECRET);
    const [url, config] = get.mock.calls[0];
    expect(url).not.toContain(SECRET);
    expect(config.params).toBeUndefined();
    expect(config.headers['x-goog-api-key']).toBe(SECRET);
    expect(config.maxRedirects).toBe(0);
  });

  test('Gemini: 키를 주소가 아니라 헤더로 보낸다', async () => {
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } });
    const { complete } = require('../services/geminiService');
    await complete('http://gemini.example.com', SECRET, [{ role: 'user', content: 'hi' }], { model: 'example-model' });
    const [url, , config] = post.mock.calls[0];
    expect(url).not.toContain(SECRET);
    expect(config.params).toBeUndefined();
    expect(config.headers['x-goog-api-key']).toBe(SECRET);
    expect(config.maxRedirects).toBe(0);
  });
});

describe('Error 를 만들 때 밖에서 온 글을 그대로 끼워 넣지 않는다 (소스 검사)', () => {
  // 다른 오류의 문구 · 외부 응답의 조각은 이 함수들을 거쳐서만 새 오류 문구에 들어간다
  const THROUGH = new Set(['outsideText', 'jsonErrorPlace', 'errorMessage', 'val', 'logFields']);
  const OUTSIDE_NAMES = /^(apiMessage|failure|respBody|rawText)$/;
  const OUTSIDE_PROPS = new Set(['message', 'exception_message', 'data', 'stack', 'stderr']);
  const files = listSourceFiles(['src']);

  test('검사할 파일을 찾았다', () => {
    expect(files.length).toBeGreaterThan(150);
  });

  test('src/ 에 그런 자리가 없다', () => {
    const found = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      const code = fs.readFileSync(file, 'utf8');
      if (!code.includes('new ')) continue;
      traverse(parse(code), {
        NewExpression(p) {
          const name = p.node.callee.type === 'Identifier' ? p.node.callee.name : '';
          if (!/Error$/.test(name)) return;
          const through = (inner) => !!inner.findParent((x) => x === p ? false : ((x.isCallExpression() || x.isOptionalCallExpression()) && x.node.callee.type === 'Identifier' && THROUGH.has(x.node.callee.name)));
          p.traverse({
            'MemberExpression|OptionalMemberExpression'(m) {
              const prop = m.node.property;
              if (m.node.computed || prop.type !== 'Identifier' || !OUTSIDE_PROPS.has(prop.name) || through(m)) return;
              found.push(`${rel}:${m.node.loc.start.line} ${code.slice(m.node.start, m.node.end)}`);
            },
            Identifier(i) {
              if (!OUTSIDE_NAMES.test(i.node.name) || !i.isReferencedIdentifier() || through(i)) return;
              found.push(`${rel}:${i.node.loc.start.line} ${i.node.name}`);
            },
          });
        },
      });
    }
    expect(found).toEqual([]);
  });
});
