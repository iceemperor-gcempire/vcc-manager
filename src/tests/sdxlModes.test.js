const { workboard: board } = require('../../workboards/comfyui/image-generation-sdxl.json');
const { workboard: original } = require('../../workboards/comfyui/sketch-to-image-sdxl.json');

const graph = JSON.parse(board.workflowData);
const fields = board.additionalInputFields;
const field = (name) => fields.find((f) => f.name === name);
const sampler = Object.values(graph).find((n) => n.class_type === 'KSampler');
const route = sampler._vcc.inputsByValue;
const source = (link) => graph[link[0]];

test('SDXL 통합판은 기존 체크포인트·컨트롤넷·샘플링 기본값을 유지한다', () => {
  expect(board.allowedModelTypes).toEqual(original.allowedModelTypes);
  for (const f of original.additionalInputFields.filter((f) => f.type !== 'image')) {
    expect(field(f.name).defaultValue).toEqual(f.defaultValue);
  }
  const old = Object.values(JSON.parse(original.workflowData)).find((n) => n.class_type === 'KSampler');
  expect(sampler.inputs.scheduler).toBe(old.inputs.scheduler);
  for (const [input, name] of [['steps', 'steps'], ['cfg', 'cfg'], ['sampler_name', 'sampler']]) {
    expect(sampler.inputs[input]).toBe(field(name).formatString);
    expect(field(name).defaultValue).toBe(String(old.inputs[input]));
  }
  expect(route.value).toBe(field('generation_mode').formatString);
  expect(Object.keys(route.cases).sort()).toEqual(field('generation_mode').options.map((o) => o.value).sort());
});

test.each(['text', 'sketch', 'img2img'])('SDXL %s의 활성 입력과 샘플러 연결', (mode) => {
  const active = fields.filter((f) => !f.activeWhen || f.activeWhen.oneOf.includes(mode)).map((f) => f.name);
  const inputs = { ...sampler.inputs, ...route.cases[mode] };
  expect(active.includes('image_size')).toBe(mode === 'text');
  expect(active.includes('source_image')).toBe(mode !== 'text');
  expect(field('source_image').required).toBe(true);
  expect(active.includes('target_pixels')).toBe(mode !== 'text');
  for (const name of ['controlnet', 'control_strength', 'use_canny', 'invert_lines']) {
    expect(active.includes(name)).toBe(mode === 'sketch');
  }
  expect(active.includes('denoise')).toBe(mode === 'img2img');
  expect(inputs.denoise).toBe(mode === 'img2img' ? field('denoise').formatString : 1);
  for (const link of [inputs.positive, inputs.negative]) {
    expect(source(link).class_type).toBe(mode === 'sketch' ? 'ControlNetApplyAdvanced' : 'CLIPTextEncode');
  }
  const latent = source(inputs.latent_image);
  if (mode === 'img2img') {
    expect(latent.class_type).toBe('VAEEncode');
    expect(source(latent.inputs.pixels).class_type).toBe('ImageScale');
    const tags = source(inputs.model);
    const slot = source(tags.inputs.model);
    expect(source(slot.inputs.model).class_type).toBe('CheckpointLoaderSimple');
    expect(latent.inputs.vae).toEqual([slot.inputs.model[0], 2]);
  } else {
    expect(latent.class_type).toBe('EmptyLatentImage');
    expect(Array.isArray(latent.inputs.width)).toBe(mode === 'sketch');
  }
});
