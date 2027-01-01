const { injectInputsIntoWorkflow } = require('../services/queueService');
const { workboard } = require('../../workboards/comfyui/image-generation-anima.json');

async function run(params) {
  const { workflowJson } = await injectInputsIntoWorkflow(workboard.workflowData,
    { prompt: 'p', additionalParams: params }, workboard, { source_image: 'source.png' });
  for (const node of Object.values(workflowJson)) {
    expect(node._vcc).toBeUndefined();
    for (const value of Object.values(node.inputs)) {
      if (Array.isArray(value)) expect(workflowJson[value[0]]).toBeDefined();
    }
  }
  return workflowJson;
}

test.each([
  [undefined, 'EmptyLatentImage', false, false, 1],
  ['sketch', 'EmptyLatentImage', true, true, 1],
  ['img2img', 'VAEEncode', true, false, 0.42],
])('Anima 생성 방식 %s — 미사용 경로를 제거한다', async (mode, latent, image, control, strength) => {
  const graph = await run({ generation_mode: mode && { value: mode }, use_canny: true, denoise: 0.42, upscale_model: '0' });
  const nodes = Object.values(graph);
  const has = (type) => nodes.some((n) => n.class_type === type);
  const sampler = nodes.find((n) => n.class_type === 'KSampler').inputs;
  expect(graph[sampler.latent_image[0]].class_type).toBe(latent);
  expect(graph[sampler.model[0]].class_type).toBe(control ? 'AnimaLLLiteRemapApply' : 'LoraTagLoader');
  expect(sampler.denoise).toBe(strength);
  expect(has('LoadImage')).toBe(image);
  expect(has('ImageScale')).toBe(image);
  expect(has('Canny')).toBe(control);
  expect(has('ModelPatchLoader')).toBe(false);
  expect(has('ImageUpscaleWithModel')).toBe(false);
});

test('모르는 방식은 기본 그래프로 실행하지 않는다', async () => {
  await expect(run({ generation_mode: 'bad' })).rejects.toMatchObject({ code: 'UNKNOWN_WORKFLOW_ROUTE' });
});

test('저장 후에도 이미지 조건과 변환 강도 범위가 남는다', () => {
  const Workboard = require('../models/Workboard');
  const fields = new Workboard(workboard).toObject().additionalInputFields;
  expect(fields.find((f) => f.name === 'source_image').activeWhen)
    .toEqual({ field: 'generation_mode', oneOf: ['sketch', 'img2img'] });
  expect(fields.find((f) => f.name === 'denoise').validation).toMatchObject({ min: 0.01, max: 1 });
});

test('기본 설정은 업스케일을 유지하고 스케치에는 선택적으로 윤곽을 추출한다', async () => {
  const graph = await run({ generation_mode: 'sketch' });
  const types = Object.values(graph).map((n) => n.class_type);
  expect(types).toContain('ImageUpscaleWithModel');
  expect(types).not.toContain('Canny');
  expect(types).toContain('ImageInvert');
});
