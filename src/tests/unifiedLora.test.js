const { injectInputsIntoWorkflow } = require('../services/queueService');
const { activeParamsOf } = require('../services/jobFieldValues');
const { findLoraFieldViolation } = require('../services/loraFolderGuard');
const { getSupportedBuiltinInputs } = require('../utils/workflowDirectives');
const { buildWorkboardExportEntry } = require('../utils/workboardExport');
const Workboard = require('../models/Workboard');

const pinned = 'styles\\base.safetensors';
const prompt = 'forest <lora:first:0.7> <lora:second:0.4>';

describe.each(['anima', 'sdxl'])('%s 통합판 LoRA', (family) => {
  const { workboard } = require(`../../workboards/comfyui/image-generation-${family}.json`);
  function configured() {
    const board = JSON.parse(JSON.stringify(workboard));
    board.additionalInputFields.find((f) => f.name === 'pinned_lora').defaultValue = pinned;
    return board;
  }
  async function run(board, params, text = prompt) {
    const { workflowJson } = await injectInputsIntoWorkflow(board.workflowData,
      { prompt: text, additionalParams: params }, board, { source_image: 'source.png' });
    return workflowJson;
  }

  test.each(['text', 'sketch', 'img2img'])('%s 기본 슬롯과 태그가 모델과 두 인코더에 연결된다', async (generation_mode) => {
    const board = configured();
    expect(getSupportedBuiltinInputs(board.workflowData).lora).toBe(true);
    const graph = await run(board, { generation_mode, pinned_lora: 'other.safetensors' });
    const nodes = Object.values(graph);
    const source = (link) => graph[link[0]];
    let model = source(nodes.find((n) => n.class_type === 'KSampler').inputs.model);
    if (model.class_type === 'AnimaLLLiteRemapApply') model = source(model.inputs.model);
    expect(model.class_type).toBe('LoraTagLoader');
    expect(model.inputs.text).toBe(prompt);
    const slot = source(model.inputs.model);
    expect(slot.class_type).toBe('LoraLoader');
    expect(slot.inputs).toMatchObject({ lora_name: 'other.safetensors', strength_model: 1, strength_clip: 1 });
    expect(model.inputs.clip).toEqual([model.inputs.model[0], 1]);
    const encoders = nodes.filter((n) => n.class_type === 'CLIPTextEncode');
    expect(encoders).toHaveLength(2);
    for (const n of encoders) {
      expect(source(n.inputs.clip)).toBe(model);
      expect(n.inputs.clip[1]).toBe(1);
    }
    expect(encoders.some((n) => Array.isArray(n.inputs.text) && source(n.inputs.text) === model && n.inputs.text[1] === 2)).toBe(true);
  });

  test('태그 없이 슬롯만 적용하거나 슬롯을 생략한다', async () => {
    const cleared = await run(configured(), { pinned_lora: '' });
    expect(Object.values(cleared).some(n => n.class_type === 'LoraLoader')).toBe(false);
    expect(Object.values(cleared).find(n => n.class_type === 'LoraTagLoader').inputs.text).toBe(prompt);
    const bare = await run(workboard, {}, 'forest');
    const tag = Object.values(bare).find((n) => n.class_type === 'LoraTagLoader');
    expect(Object.values(bare).some((n) => n.class_type === 'LoraLoader')).toBe(false);
    expect(tag.inputs.text).toBe('forest');
    expect(bare[tag.inputs.model[0]].class_type).toBe(family !== 'sdxl' ? 'UNETLoader' : 'CheckpointLoaderSimple');
    expect(tag.inputs.clip).toEqual(family !== 'sdxl' ? ['10', 0] : ['8', 1]);
    for (const [board, value] of [[workboard, pinned], [configured(), undefined]]) {
      const graph = await run(board, { pinned_lora: value }, 'forest');
      expect(Object.values(graph).find((n) => n.class_type === 'LoraLoader').inputs.lora_name).toBe(pinned);
    }
  });

  test('기본값은 생략할 때만 기록하고 선택값과 기존 설정을 보존한다', () => {
    const board = configured();
    const params = { pinned_lora: { value: 'other.safetensors' }, steps: 17 };
    const before = JSON.stringify({ board, params });
    expect(activeParamsOf(board, {})).toEqual({ pinned_lora: pinned });
    expect(activeParamsOf(board, params)).toEqual(params);
    expect(activeParamsOf(board, { pinned_lora: '' })).toEqual({ pinned_lora: '' });
    expect(JSON.stringify({ board, params })).toBe(before);
    expect(findLoraFieldViolation({ ...board, allowedLoraFolders: ['styles'] }, { additionalParams: params })).toContain('other.safetensors');
  });

  test('그대로 저장하거나 기본 LoRA만 편집해도 다른 설정이 남는다', () => {
    const roundTrip = (board) => buildWorkboardExportEntry(new Workboard(board).toObject()).workboard;
    const saved = roundTrip(workboard);
    // 스키마가 생략된 미디어 설정과 빈 options를 보충해도 원래 값은 전부 남아야 한다.
    expect(saved).toMatchObject(workboard);
    expect(roundTrip(saved)).toEqual(saved);
    const edited = JSON.parse(JSON.stringify(saved));
    edited.additionalInputFields.find((f) => f.name === 'pinned_lora').defaultValue = pinned;
    expect(roundTrip(configured())).toEqual(edited);
  });
});
