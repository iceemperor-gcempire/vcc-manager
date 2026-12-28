const { workboard } = require('../../workboards/comfyui/moss-soundeffect-v2-t2sfx.json');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { getSupportedBuiltinInputs } = require('../utils/workflowDirectives');

test.each([[{}, 5], [{ duration: { value: '2.5' } }, 2.5]])(
  'MOSS 효과음은 로컬 모델 하나로 독립적인 후보 4개를 저장한다 (%j → %s초)', async (additionalParams, seconds) => {
    const input = { prompt: 'A metal "click" $1\nshort echo', negativePrompt: 'music', seed: 42, userId: 'test', additionalParams };
    const { workflowJson: graph } = await injectInputsIntoWorkflow(workboard.workflowData, input, workboard);
    const nodes = (type) => Object.entries(graph).filter(([, n]) => n.class_type === type);
    expect(workboard.outputFormat).toBe('audio');
    expect(getSupportedBuiltinInputs(workboard.workflowData)).toMatchObject({ prompt: true, negativePrompt: true, seed: true });
    expect(nodes('MOSS_SoundEffectV2Loader')).toHaveLength(1);
    const [loader, model] = nodes('MOSS_SoundEffectV2Loader')[0];
    expect(model.inputs).toMatchObject({
      model: 'OpenMOSS-Team/MOSS-SoundEffect-v2.0', dtype: 'bfloat16', weight_quantization: 'off',
      auto_download: false, local_files_only: true, unload_comfy_models: false,
    });
    const [seed, source] = nodes('SeedNode')[0];
    expect(source.inputs.seed).toBe(42);
    const saves = nodes('SaveAudio').map(([, n]) => n.inputs);
    expect(saves).toHaveLength(4);
    expect(new Set(saves.map(s => s.audio[0])).size).toBe(4);
    saves.forEach(({ audio, filename_prefix }, i) => {
      expect(filename_prefix).toMatch(new RegExp('/audio/MOSS_SFX_' + (i + 1) + '$'));
      const generate = graph[audio[0]];
      expect(generate.class_type).toBe('MOSS_SoundEffectV2Generate');
      expect(generate.inputs).toMatchObject({
        moss_model: [loader, 0], prompt: input.prompt, negative_prompt: input.negativePrompt,
        seconds, preview: false, num_inference_steps: 100, cfg_scale: 4, sigma_shift: 5,
      });
      const [id, port] = generate.inputs.seed;
      if (!i) expect([id, port]).toEqual([seed, 0]);
      else {
        expect(port).toBe(1);
        expect(graph[id]).toMatchObject({
          class_type: 'ComfyMathExpression', inputs: { 'values.a': [seed, 0], expression: 'a + ' + i },
        });
      }
    });
  }
);

test('MOSS 효과음 길이는 0.1~30초만 허용한다', () => {
  const check = duration => findFieldValueViolation(workboard, { additionalParams: { duration } });
  for (const n of [0.1, 2.5, 30]) expect(check(n)).toBeNull();
  for (const n of [0, 30.1]) expect(check(n)).toBeTruthy();
});

test('저장한 효과음 작업판을 다시 읽어도 길이 제한과 워크플로가 유지된다', () => {
  const Workboard = require('../models/Workboard');
  const { diffWorkboard } = require('../utils/workboardDiff');
  const saved = new Workboard(JSON.parse(JSON.stringify(new Workboard(workboard))));
  expect(saved.additionalInputFields[0].validation.toObject()).toEqual({ min: 0.1, max: 30 });
  expect(saved.workflowData).toBe(workboard.workflowData);
  expect(diffWorkboard(saved, workboard).identical).toBe(true);
});
