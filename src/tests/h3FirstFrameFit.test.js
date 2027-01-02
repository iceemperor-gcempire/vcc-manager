const fs = require('fs');
const path = require('path');
const { injectInputsIntoWorkflow } = require('../services/queueService');

// MiniMax H3 판의 "첫 프레임 맞춤 방식" — 크롭 · 늘리기 · 전부 넣기 (#1530).
// ImageScale 의 crop 은 disabled · center 만 받으므로, 칸 값을 StringCompare 로 비교하고 ComfySwitchNode 로 경로를 고른다
// (#1252 샘플링 선택과 같은 방식). 크롭 · 늘리기를 고른 요청은 전과 같은 노드 · 같은 입력으로 첫 프레임을 맞춰야 한다.
// H3 노드는 끝 프레임을 늘 중앙 크롭하므로, 전부 넣기일 때만 끝 프레임에도 같은 여백을 넣는다.
const FL2V = [
  'minimax-h3-fl2v-turbo',
  'minimax-h3-fl2v-av1',
  'minimax-h3-fl2v-prism',
  'minimax-h3-fl2v-pika-flex',
  'minimax-h3-fl2v-pi-h3',
];
const I2V_LONG = ['minimax-h3-i2v-long-context', 'minimax-h3-i2v-long-context-turbo'];
const load = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, I2V_LONG.includes(name) ? 'fixtures/retiredH3' : '../../workboards/comfyui', `${name}.json`), 'utf8')).workboard;
const BOARDS = [...FL2V, ...I2V_LONG].map((name) => [name, load(name), FL2V.includes(name)]);

const FIRST = 'vcc_first.png';
const LAST = 'vcc_last.png';

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const run = async (board, { fit, first = true, last = false, size } = {}) => {
  const additionalParams = {};
  const uploaded = {};
  // I2V 긴 영상 판은 구간 프롬프트를 채워야 구간 2~4 의 조건화 노드(105~107)가 남는다 — 넷 다 같은 첫 프레임을 받는지 본다
  for (const f of board.additionalInputFields) if (/^prompt_\d$/.test(f.name)) additionalParams[f.name] = `segment ${f.name}`;
  if (fit !== undefined) additionalParams.first_frame_fit = fit;
  if (size) additionalParams.image_size = size;
  if (first) { additionalParams.first_frame = [{ imageId: 'a'.repeat(24) }]; uploaded.first_frame = FIRST; }
  if (last) { additionalParams.last_frame = [{ imageId: 'b'.repeat(24) }]; uploaded.last_frame = LAST; }
  const { workflowJson } = await injectInputsIntoWorkflow(board.workflowData, { prompt: 'p', additionalParams }, board, uploaded);
  return workflowJson;
};

// ComfyUI 가 실행할 때처럼 분기를 따라간다 — 비교 노드의 결과로 on_true / on_false 를 고른다.
// 맞춤 경로의 노드는 모두 출력이 0번 하나(IMAGE · BOOLEAN)를 쓴다. LoadImage 의 1번은 MASK 라 다른 번호가 끼면 틀린 것이다
const follow = (wf, link) => {
  let cur = link;
  for (let i = 0; i < 10; i += 1) {
    expect(cur[1]).toBe(0);
    const node = wf[cur[0]];
    if (!node) throw new Error(`없는 노드 ${cur[0]} 를 가리킨다`);
    if (node.class_type !== 'ComfySwitchNode') {
      if (node.inputs.image && Array.isArray(node.inputs.image)) expect(node.inputs.image[1]).toBe(0);
      return node;
    }
    expect(node.inputs.switch[1]).toBe(0);
    const cmp = wf[node.inputs.switch[0]];
    expect(cmp).toMatchObject({ class_type: 'StringCompare', inputs: { mode: 'Equal', case_sensitive: true } });
    cur = cmp.inputs.string_a === cmp.inputs.string_b ? node.inputs.on_true : node.inputs.on_false;
  }
  throw new Error('분기가 돌고 있다');
};

const h3Nodes = (wf) => Object.values(wf).filter((n) => n.class_type === 'MiniMaxH3ImageToVideo');
const loadImage = (name) => ({ class_type: 'LoadImage', inputs: { image: name } });
const scale = (crop, w, h) => ({ class_type: 'ImageScale', inputs: { upscale_method: 'lanczos', width: w, height: h, crop } });
const padded = (w, h) => ({ class_type: 'ResizeAndPadImage', inputs: { target_width: w, target_height: h, padding_color: 'black', interpolation: 'lanczos' } });

describe.each(BOARDS)('%s — 첫 프레임 맞춤 방식 (#1530)', (_name, board, hasLast) => {
  const field = board.additionalInputFields.find((f) => f.name === 'first_frame_fit');

  test('선택지는 크롭 · 늘리기 · 전부 넣기이고 기본은 크롭이다', () => {
    expect(field.options.map((o) => o.value)).toEqual(['center', 'disabled', 'pad']);
    expect(field.options[2].key).toMatch(/^전부 넣기 .*검은 여백/);
    expect(field.defaultValue).toBe('center');
    expect(field.description).toContain('전부 넣기');
    // 방향 확인은 늘리기(disabled)일 때만 건다 — 전부 넣기는 비율을 지킨다
    const anchor = board.additionalInputFields.find((f) => f.name === 'first_frame');
    expect(anchor.anchorFitField).toBe('first_frame_fit');
  });

  test.each([
    ['보내지 않음 (기본값 크롭)', undefined, 'center'],
    ['크롭', 'center', 'center'],
    ['늘리기', 'disabled', 'disabled'],
  ])('%s — 전과 같은 ImageScale 로 첫 프레임을 맞춘다', async (_label, fit, crop) => {
    const wf = await run(board, { fit, last: hasLast });
    const h3 = h3Nodes(wf);
    expect(h3).toHaveLength(hasLast ? 1 : 4);
    for (const n of h3) {
      const resized = follow(wf, n.inputs.first_frame);
      expect(resized).toMatchObject(scale(crop, 1344, 768));
      expect(Object.keys(resized.inputs).sort()).toEqual(['crop', 'height', 'image', 'upscale_method', 'width']);
      expect(wf[resized.inputs.image[0]]).toMatchObject(loadImage(FIRST));
      // 끝 프레임은 전처럼 그대로 H3 노드에 들어간다 (노드가 중앙 크롭한다)
      if (hasLast) expect(follow(wf, n.inputs.last_frame)).toMatchObject(loadImage(LAST));
    }
  });

  test('전부 넣기 — 첫 프레임을 영상 크기에 맞춰 검은 여백으로 채운다', async () => {
    const wf = await run(board, { fit: 'pad', last: hasLast, size: '768x1344' });
    expect(h3Nodes(wf)).toHaveLength(hasLast ? 1 : 4);
    for (const n of h3Nodes(wf)) {
      const resized = follow(wf, n.inputs.first_frame);
      expect(resized).toMatchObject(padded(768, 1344));
      expect(wf[resized.inputs.image[0]]).toMatchObject(loadImage(FIRST));
      if (hasLast) {
        const lastResized = follow(wf, n.inputs.last_frame);
        expect(lastResized).toMatchObject(padded(768, 1344));
        expect(wf[lastResized.inputs.image[0]]).toMatchObject(loadImage(LAST));
      }
    }
  });

  test('모르는 값은 크롭으로 간다 — ImageScale 에 그 값이 들어가지 않는다', async () => {
    const wf = await run(board, { fit: 'PAD', last: hasLast });
    expect(h3Nodes(wf)).toHaveLength(hasLast ? 1 : 4);
    for (const n of h3Nodes(wf)) expect(follow(wf, n.inputs.first_frame)).toMatchObject(scale('center', 1344, 768));
    const crops = Object.values(wf).filter((n) => n.class_type === 'ImageScale').map((n) => n.inputs.crop);
    expect(crops.filter((c) => !['center', 'disabled'].includes(c))).toEqual([]);
  });

  test('나가는 워크플로에 자리표 · _vcc 지시가 남지 않는다', async () => {
    const wf = await run(board, { fit: 'pad', last: hasLast });
    expect(JSON.stringify(wf)).not.toContain('{{##');
    expect(Object.values(wf).some((n) => n._vcc)).toBe(false);
  });
});

// FL2V 는 첫 · 끝 프레임이 모두 선택이다. 첨부하지 않은 프레임의 맞춤 노드는 요청에 남지 않아야 한다 (#1102 — 빈 LoadImage 경고)
describe.each(BOARDS.filter(([, , hasLast]) => hasLast))('%s — 첨부하지 않은 프레임 (#1530)', (_name, board) => {
  // 맞춤에 쓰는 노드 — 불러오기(114 · 115), 크롭 · 늘리기 · 여백(116 · 117 · 118), 비교(160 · 161), 분기(162 · 163), 끝 프레임 여백 · 분기(164 · 165)
  const FIT_IDS = ['114', '115', '116', '117', '118', '160', '161', '162', '163', '164', '165'];
  const kinds = (wf) => Object.values(wf).map((n) => n.class_type);
  const emptyLoads = (wf) => Object.values(wf).filter((n) => n.class_type === 'LoadImage' && !n.inputs.image);

  test('판의 맞춤 노드 번호가 테스트가 아는 것과 같다', () => {
    const wf = JSON.parse(board.workflowData);
    expect(FIT_IDS.map((id) => wf[id] && wf[id].class_type)).toEqual([
      'LoadImage', 'LoadImage', 'ImageScale', 'ImageScale', 'ResizeAndPadImage',
      'StringCompare', 'StringCompare', 'ComfySwitchNode', 'ComfySwitchNode', 'ResizeAndPadImage', 'ComfySwitchNode',
    ]);
  });

  test.each(['center', 'disabled', 'pad'])('둘 다 없으면 맞춤 노드가 모두 빠진다 — %s', async (fit) => {
    const wf = await run(board, { fit, first: false, last: false });
    const [h3] = h3Nodes(wf);
    expect(h3.inputs.first_frame).toBeUndefined();
    expect(h3.inputs.last_frame).toBeUndefined();
    expect(emptyLoads(wf)).toEqual([]);
    expect(FIT_IDS.filter((id) => wf[id])).toEqual([]);
  });

  // 끝 프레임만 붙였을 때 남는 노드: 불러오기 115, 비교 161, 여백 164, 분기 165. 전부 넣기가 아니어도 분기는 남고 115 를 그대로 고른다
  test.each([
    ['center', loadImage(LAST)],
    ['disabled', loadImage(LAST)],
    ['pad', padded(1344, 768)],
  ])('끝 프레임만 — %s', async (fit, expected) => {
    const wf = await run(board, { fit, first: false, last: true });
    const [h3] = h3Nodes(wf);
    expect(h3.inputs.first_frame).toBeUndefined();
    expect(follow(wf, h3.inputs.last_frame)).toMatchObject(expected);
    expect(emptyLoads(wf)).toEqual([]);
    expect(FIT_IDS.filter((id) => wf[id])).toEqual(['115', '161', '164', '165']);
    expect(kinds(wf).filter((k) => k === 'ImageScale')).toEqual([]);
  });

  test.each([
    ['center', scale('center', 1344, 768)],
    ['disabled', scale('disabled', 1344, 768)],
    ['pad', padded(1344, 768)],
  ])('첫 프레임만 — %s', async (fit, expected) => {
    const wf = await run(board, { fit, first: true, last: false });
    const [h3] = h3Nodes(wf);
    expect(h3.inputs.last_frame).toBeUndefined();
    expect(follow(wf, h3.inputs.first_frame)).toMatchObject(expected);
    expect(emptyLoads(wf)).toEqual([]);
    expect(FIT_IDS.filter((id) => wf[id])).toEqual(['114', '116', '117', '118', '160', '161', '162', '163']);
  });
});
