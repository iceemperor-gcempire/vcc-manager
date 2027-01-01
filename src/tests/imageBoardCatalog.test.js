const fs = require('fs');
const path = require('path');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const Workboard = require('../models/Workboard');
const { workboard: krea } = require('../../workboards/comfyui/image-generation-krea2.json');
const { workboard: anima } = require('../../workboards/comfyui/image-generation-anima.json');

const field = (board, key) => board.additionalInputFields.find(f => f.name === key);
async function run(board, params, image) {
  if (image) params = { ...params, source_image: [{ imageId: 'test' }] };
  const { workflowJson: graph } = await injectInputsIntoWorkflow(
    board.workflowData, { prompt: 'test', additionalParams: params },
    board, image ? { source_image: 'test.png' } : {},
  );
  for (const node of Object.values(graph)) {
    expect(node._vcc).toBeUndefined();
    for (const value of Object.values(node.inputs)) {
      if (Array.isArray(value)) expect(graph[value[0]]).toBeDefined();
    }
  }
  return type => Object.values(graph).filter(n => n.class_type === type).map(n => n.inputs);
}

test('세 계열은 통합판을 배포하며 기존 개별판을 다시 싣지 않는다', () => {
  const files = fs.readdirSync(path.join(__dirname, '../../workboards/comfyui'));
  for (const family of ['anima', 'sdxl', 'krea2']) {
    expect(files).toContain('image-generation-' + family + '.json');
    for (const old of ['sketch-to-image-', 'text-to-image-']) expect(files).not.toContain(old + family + '.json');
  }
});

test('Krea 2 기본 텍스트 생성에는 입력 이미지가 필요 없다', async () => {
  const nodes = await run(krea, {}, false);
  expect(nodes('LoadImage')).toHaveLength(0);
  expect(nodes('EmptyLatentImage')).toHaveLength(1);
  expect(nodes('KSampler')[0].denoise).toBe(1);
  expect(nodes('ImageUpscaleWithModel')).toHaveLength(0);
  expect(nodes('PrimitiveBoolean')[0].value).toBe(false);
});

test('Krea 2 변환은 입력 이미지를 사용하고 텍스트 보강을 실행하지 않는다', async () => {
  const saved = new Workboard(krea).toObject();
  expect(field(saved, 'source_image')).toMatchObject({ required: true, activeWhen: { field: 'generation_mode', oneOf: ['img2img'] } });
  expect(field(saved, 'denoise').validation).toMatchObject({ min: 0.01, max: 1 });
  const nodes = await run(krea, { generation_mode: 'img2img', prompt_enhance: true, denoise: 0.75 }, true);
  expect(nodes('LoadImage')[0].image).toBe('test.png');
  expect(nodes('TextGenerate')).toHaveLength(0);
  expect(nodes('VAEEncode')).toHaveLength(1);
  expect(Number(nodes('KSampler')[0].denoise)).toBe(0.75);
});

test('Anima 통합판 저장 시 기존 기본 모델과 스케치 설정을 보존한다', () => {
  const saved = new Workboard(anima).toObject();
  expect(field(saved, 'base_model').defaultValue).toBe('Anima\\anima_baseV10.safetensors');
  for (const key of ['control_patch', 'control_strength', 'invert_lines', 'use_canny']) {
    expect(field(saved, key).defaultValue).toEqual(field(anima, key).defaultValue);
  }
  expect(fs.existsSync(path.join(__dirname, '../../workboards/comfyui/image-generation-nova-anime-am.json'))).toBe(false);
});

const novaModel = 'Anima\\NovaAnimeAMV70.safetensors';
test.each(['text', 'img2img', 'sketch'])('Nova %s에서는 스케치에만 Auto Remap을 적용한다', async mode => {
  const nodes = await run(anima, { base_model: novaModel, generation_mode: mode, use_canny: true, pinned_lora: 'style.safetensors' }, mode !== 'text');
  expect(nodes('UNETLoader').map(n => n.unet_name)).toEqual([novaModel]);
  expect(nodes('ModelPatchLoader')).toHaveLength(0);
  expect(nodes('AnimaLLLiteApply')).toHaveLength(0);
  expect(nodes('LoadImage')).toHaveLength(mode === 'text' ? 0 : 1);
  expect(nodes('VAEEncode')).toHaveLength(mode === 'img2img' ? 1 : 0);
  expect(nodes('KSampler')[0].denoise).toBe(mode === 'img2img' ? 0.55 : 1);
  expect(nodes('Canny')).toHaveLength(mode === 'sketch' ? 1 : 0);
  expect(nodes('AnimaLLLiteRemapApply')).toHaveLength(mode === 'sketch' ? 1 : 0);
  if (mode !== 'sketch') return;
  expect(nodes('AnimaLLLiteRemapApply')[0]).toMatchObject({
    auto_remap: true, manifest: 'Auto (Recommended)', extend_to_new_layers: false,
    preserve_wrapper: true, lllite_name: field(anima, 'control_patch').defaultValue,
  });
  for (const type of ['Canny', 'LoraLoader', 'LoraTagLoader']) expect(nodes(type)).toHaveLength(1);
});

test.each([
  ['text', '0', 1],
  ['text', '2x-AnimeSharpV4_RCAN.safetensors', 1],
  ['img2img', '0', 1],
  ['img2img', '2x-AnimeSharpV4_RCAN.safetensors', 2],
])('Krea 2 %s 확대 %s 저장 결과 %i개', async (generation_mode, upscale_model, count) => {
  const nodes = await run(krea, { generation_mode, upscale_model }, generation_mode === 'img2img');
  expect(nodes('SaveImage')).toHaveLength(count);
  expect(new Set(nodes('SaveImage').map(n => n.images[0])).size).toBe(count);
});

describe.each(['qwen-image-21', 'moss-image', 'moss-image-fast'])('%s 통합판', family => {
  const board = require('../../workboards/comfyui/image-generation-' + family + '.json').workboard;
  const qwen = family === 'qwen-image-21';
  test('기존 모델 설정과 분기 조건이 저장·재저장 뒤에도 유지된다', () => {
    const saved = new Workboard(board).toObject();
    expect(saved).toMatchObject(board);
    expect(new Workboard(saved).toObject()).toEqual(saved);
    expect(field(saved, 'source_image')).toMatchObject({ required: true,
      activeWhen: { field: 'generation_mode', oneOf: qwen ? ['sketch', 'img2img'] : ['img2img'] } });
  });
  test('텍스트 기본 모드에서는 입력 이미지와 제어 모델이 빠진다', async () => {
    const nodes = await run(board, {}, false);
    for (const type of ['LoadImage', 'VAEEncode', 'ModelPatchLoader']) expect(nodes(type)).toHaveLength(0);
    expect(nodes(qwen ? 'EmptyLatentImage' : 'EmptyFlux2LatentImage')[0].width).toBe(1024);
  });
  test('이미지 변환에서 입력을 사용하고 스케치 제어는 끈다', async () => {
    const nodes = await run(board, { generation_mode: 'img2img', denoise: 0.7 }, true);
    expect(nodes('LoadImage')[0].image).toBe('test.png');
    expect(nodes('ModelPatchLoader')).toHaveLength(0);
    if (qwen) {
      expect(nodes('TextEncodeQwenImage21')[0]).toMatchObject({ 'images.image_1': ['45', 0], vae: ['3', 0] });
      expect(nodes('CFGGuider')[0].model).toEqual(['1', 0]);
    } else {
      expect(nodes('EmptyFlux2LatentImage')).toHaveLength(0);
      expect(nodes('VAEEncode')[0].vae).toEqual(['3', 0]);
      expect(Number(nodes('KSampler')[0].denoise)).toBe(0.7);
      expect(nodes('KSampler')[0].sampler_name).toBe(family.endsWith('fast') ? 'er_sde' : 'euler');
    }
  });
  if (!qwen) test('변환 강도를 생략하면 0.75를 쓰고 텍스트 생성은 1을 유지한다', async () => {
    const saved = new Workboard(board).toObject();
    const converted = await run(saved, { generation_mode: 'img2img' }, true);
    expect(Number(converted('KSampler')[0].denoise)).toBe(0.75);
    const text = await run(saved, {}, false);
    expect(text('KSampler')[0].denoise).toBe(1);
  });
  if (qwen) test.each([true, false])('스케치 Canny %s 및 제어 모델 배선', async use_canny => {
    const nodes = await run(board, { generation_mode: 'sketch', use_canny, invert_lines: !use_canny }, true);
    expect(nodes('Canny')).toHaveLength(use_canny ? 1 : 0);
    expect(nodes('ImageInvert')).toHaveLength(use_canny ? 0 : 1);
    expect(nodes('TextEncodeQwenImage21')[0]['images.image_1']).toBeUndefined();
    expect(nodes('QwenImageDiffsynthControlnet')).toHaveLength(1);
    for (const type of ['CFGGuider', 'BasicScheduler']) expect(nodes(type)[0].model).toEqual(['52', 0]);
  });
});
