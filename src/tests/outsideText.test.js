const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');
const { outsideText, jsonErrorPlace, MASK } = require('../utils/outsideText');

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

  test('위치가 없으면 빈 글, 오류가 아니어도 던지지 않는다', () => {
    expect(jsonErrorPlace(new SyntaxError(`"${SECRET}" is not valid JSON`))).toBe('');
    expect(jsonErrorPlace(undefined)).toBe('');
    expect(jsonErrorPlace({ message: { toString() { throw new Error('x'); } } })).toBe('');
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

  test('Gemini: 키를 주소가 아니라 헤더로 보낸다', async () => {
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } });
    const { complete } = require('../services/geminiService');
    await complete('http://gemini.example.com', SECRET, [{ role: 'user', content: 'hi' }], { model: 'example-model' });
    const [url, , config] = post.mock.calls[0];
    expect(url).not.toContain(SECRET);
    expect(config.params).toBeUndefined();
    expect(config.headers['x-goog-api-key']).toBe(SECRET);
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
