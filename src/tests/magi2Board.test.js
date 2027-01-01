const { workboard } = require('../../workboards/comfyui/magi-2-base.json');
const Workboard = require('../models/Workboard');
const { buildWorkboardExportEntry } = require('../utils/workboardExport');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { checkGenerationInput } = require('../services/generationGuard');
const { activeParamsOf } = require('../services/jobFieldValues');

async function graph(params = {}) {
  const withImage = ['i2v', 'r2v'].includes(params.generation_mode);
  const input = { seed: 42, randomSeed: false, prompt: 'scene', additionalParams: params };
  if (withImage) input.additionalParams.source_image = [{ imageId: 'fixture' }];
  const { workflowJson: nodes } = await injectInputsIntoWorkflow(workboard.workflowData, input,
    workboard, withImage ? { source_image: 'source.png' } : {});
  expect(JSON.stringify(nodes)).not.toMatch(/_vcc|\{\{##/);
  for (const node of Object.values(nodes)) {
    for (const link of Object.values(node.inputs)) if (Array.isArray(link)) expect(nodes[link[0]]).toBeDefined();
  }
  return nodes;
}

test('기본 영상과 오디오를 함께 저장하고 텍스트 입력에 참조가 남지 않는다', async () => {
  const g = await graph();
  expect(Object.keys(g)).toHaveLength(8);
  expect(g[1].inputs).toMatchObject({ model: 'w4a8_sharded', keep_in_ram: false });
  expect(g[3].inputs).toMatchObject({ width: 896, height: 512, seconds: 5, fps: 25 });
  expect(g[4].inputs).toMatchObject({ seed: 42, steps: 6, attention_backend: 'SageAttention', model: ['10', 0] });
  expect(g[6].inputs).toEqual({ images: ['5', 0], audio: ['5', 1], fps: ['5', 2] });
  expect(g[7].inputs).toMatchObject({ video: ['6', 0], format: 'mp4', codec: 'h264' });
});

test('첫 프레임은 잠재 입력에만 연결한다', async () => {
  const g = await graph({ generation_mode: 'i2v', image_size: '1280x720', seconds: 10 });
  expect(g[3].inputs).toMatchObject({ first_frame: ['11', 0], width: 1280, height: 720, seconds: 10 });
  expect(g[11].inputs.image).toBe('source.png');
  expect(g[12]).toBeUndefined();
  expect(g[13]).toBeUndefined();
});

test('참조는 텍스트 인코더와 샘플러 양쪽에 전달한다', async () => {
  const g = await graph({ generation_mode: 'r2v' });
  expect(g[3].inputs.first_frame).toBeUndefined();
  expect(g[2].inputs.references).toEqual(['12', 0]);
  expect(g[12].inputs.image).toEqual(['11', 0]);
  expect(g[13].inputs.references).toEqual(['12', 0]);
  expect(g[4].inputs.ref_latents).toEqual(['13', 0]);
});

test.each(['i2v', 'r2v'])('%s 이미지 누락은 제출 전에 거절한다', async generation_mode => {
  await expect(checkGenerationInput(workboard, { additionalParams: { generation_mode } })).rejects.toThrow(/필수 첨부/);
});

test('저장·재저장 후 설정 보존, 이전 입력 불변과 범위 검사', async () => {
  const save = b => buildWorkboardExportEntry(new Workboard(b).toObject()).workboard;
  expect(save(save(workboard))).toEqual(workboard);
  const params = { generation_mode: 't2v', source_image: [{ imageId: 'fixture' }] };
  expect(activeParamsOf(workboard, params)).toEqual({ generation_mode: 't2v' });
  expect(params.source_image).toHaveLength(1);
  await expect(checkGenerationInput(workboard, { additionalParams: { seconds: 11 } })).rejects.toThrow();
});

test('영상 지침은 모드별 참조 방식과 영상·오디오 시간 표기를 안내한다', () => {
  const guide = workboard.promptGeneratorInstructions;
  expect(guide.match(/^# .+$/gm)).toEqual([
    '# global_caption', '# reference_bank', '# shot_timeline', '# audio_event_timeline',
  ]);
  for (const token of ['t2v', 'i2v', 'r2v', '@Image1', 'time_range_seconds']) expect(guide).toContain(token);
});
