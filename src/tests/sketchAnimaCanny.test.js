const fs = require('fs');
const path = require('path');
const { injectInputsIntoWorkflow } = require('../services/queueService');

// Image Generation - Anima (스케치) 판의 "Canny 윤곽 추출" 칸 (#1518).
// 켜면 참조 이미지에서 윤곽을 뽑아 LLLite 패치에 넣는다. 끄거나 보내지 않으면 지금까지와 같은 워크플로가 나가야 한다.
const board = JSON.parse(fs.readFileSync(path.join(__dirname, '../../workboards/comfyui/image-generation-anima.json'), 'utf8')).workboard;
const wf = JSON.parse(board.workflowData);
const field = (name) => board.additionalInputFields.find((f) => f.name === name);
const nodeOf = (t) => {
  const l = Object.entries(wf).filter(([, n]) => n.class_type === t);
  expect(l).toHaveLength(1);
  return l[0];
};

const run = async (params) => {
  const { workflowJson } = await injectInputsIntoWorkflow(
    board.workflowData,
    { prompt: 'p', additionalParams: { generation_mode: 'sketch', source_image: [{ imageId: 'x' }], ...params } },
    board,
    { source_image: 'vcc_sketch.png' },
  );
  return workflowJson;
};
// LLLite 적용 노드에 들어가는 이미지를 따라 올라가며 거친 노드의 종류를 적는다
const chainToPatch = (out) => {
  const [applyId] = Object.entries(out).find(([, n]) => n.class_type === 'AnimaLLLiteRemapApply');
  const seen = [];
  let link = out[applyId].inputs.image;
  while (Array.isArray(link)) {
    if (seen.length > Object.keys(out).length) throw new Error('이미지 경로가 돌고 있다');
    const n = out[link[0]];
    if (!n) throw new Error(`없는 노드 ${link[0]} 를 가리킨다`);
    seen.push(n.class_type);
    if (n.class_type === 'ImageScale') break;
    link = n.inputs.image;
  }
  return seen;
};

describe('Image Generation - Anima (스케치) — Canny 윤곽 추출 (#1518)', () => {
  test('칸은 켬/끔이고 기본은 끔이다 — 선 반전 칸 바로 뒤', () => {
    const f = field('use_canny');
    expect(f).toMatchObject({ type: 'boolean', defaultValue: false, required: false, formatString: '{{##use_canny##}}' });
    const names = board.additionalInputFields.map((x) => x.name);
    expect(names.indexOf('use_canny')).toBe(names.indexOf('invert_lines') + 1);
  });

  test('Canny 노드는 선 반전 뒤, 패치 적용 앞에 있고 칸이 꺼지면 빠진다', () => {
    const [cannyId, canny] = nodeOf('Canny');
    const [invertId, invert] = nodeOf('ImageInvert');
    const [, apply] = nodeOf('AnimaLLLiteRemapApply');
    expect(canny.inputs).toEqual({ image: [invertId, 0], low_threshold: 0.4, high_threshold: 0.8 });
    expect(canny._vcc.bypassUnless).toEqual({ condition: '{{##use_canny##}}', passthrough: { 0: 'image' } });
    expect(apply.inputs.image).toEqual([cannyId, 0]);
    expect(invert._vcc.bypassUnless.condition).toBe('{{##invert_lines##}}');
  });

  test.each([
    ['보내지 않음 (기본값)', {}, ['ImageInvert', 'ImageScale']],
    ['끔', { use_canny: false }, ['ImageInvert', 'ImageScale']],
    ['켬 · 선 반전 기본값', { use_canny: true }, ['Canny', 'ImageInvert', 'ImageScale']],
    ['켬 · 선 반전 끔', { use_canny: true, invert_lines: false }, ['Canny', 'ImageScale']],
    ['끔 · 선 반전 끔', { use_canny: false, invert_lines: false }, ['ImageScale']],
    ['보내지 않음 · 선 반전 끔', { invert_lines: false }, ['ImageScale']],
  ])('나가는 워크플로 — %s', async (_label, params, expected) => {
    const out = await run(params);
    expect(chainToPatch(out)).toEqual(expected);
    // 빠진 노드는 워크플로에 남지 않고, 남은 노드에 _vcc 지시가 붙어 나가지 않는다
    if (!expected.includes('Canny')) expect(Object.values(out).some((n) => n.class_type === 'Canny')).toBe(false);
    expect(Object.values(out).some((n) => n._vcc)).toBe(false);
  });
});
