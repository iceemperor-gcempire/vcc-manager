const { workboard } = require('../../workboards/comfyui/stable-audio-3-small-sfx.json');
const Workboard = require('../models/Workboard');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { findModelWhitelistViolation } = require('../services/modelFolderGuard');
const { getSupportedBuiltinInputs } = require('../utils/workflowDirectives');
const { diffWorkboard } = require('../utils/workboardDiff');

test.each([[{}, 5], [{ duration: { value: '3.5' } }, 3.5]])(
  'Small SFX는 동일 길이의 후보 4개를 FLAC으로 저장한다 (%j → %s초)', async (additionalParams, seconds) => {
    const input = { prompt: 'A metallic "click" $1\nshort echo', seed: 42, userId: 'test', additionalParams };
    const { workflowJson: graph } = await injectInputsIntoWorkflow(workboard.workflowData, input, workboard);
    const node = type => Object.entries(graph).find(([, n]) => n.class_type === type);
    expect(workboard.outputFormat).toBe('audio');
    expect(getSupportedBuiltinInputs(workboard.workflowData)).toEqual({
      prompt: true, negativePrompt: false, seed: true, lora: false,
    });
    const [checkpoint, model] = node('CheckpointLoaderSimple');
    expect(model.inputs.ckpt_name).toBe('Audio\\stable_audio_3_small_sfx.safetensors');
    expect(findModelWhitelistViolation(workboard, model.inputs.ckpt_name)).toBeNull();
    expect(findModelWhitelistViolation(workboard, 'Audio\\other.safetensors')).toBeTruthy();
    const [encoder, clip] = node('CLIPLoader');
    expect(clip.inputs).toMatchObject({ type: 'stable_audio', clip_name: 't5gemma_b_b_ul2.safetensors' });
    const [latent, batch] = node('EmptyLatentAudio');
    expect(batch.inputs).toEqual({ seconds, batch_size: 4 });
    const [sampler, sample] = node('KSampler');
    expect(sample.inputs).toMatchObject({
      model: [checkpoint, 0], latent_image: [latent, 0], seed: 42,
      steps: 8, cfg: 1, sampler_name: 'lcm', scheduler: 'simple', denoise: 1,
    });
    for (const [key, text] of [['positive', input.prompt], ['negative', '']]) {
      expect(graph[sample.inputs[key][0]]).toMatchObject({
        class_type: 'CLIPTextEncode', inputs: { clip: [encoder, 0], text },
      });
    }
    const [decoder, decode] = node('VAEDecodeAudio');
    expect(decode.inputs).toEqual({ samples: [sampler, 0], vae: [checkpoint, 2] });
    const [gain, volume] = node('AudioAdjustVolume');
    expect(volume.inputs).toEqual({ audio: [decoder, 0], volume: '-6' });
    expect(node('SaveAudioAdvanced')[1].inputs).toMatchObject({ audio: [gain, 0], format: 'flac' });
  }
);

test('저장 후에도 길이 제한, 허용 모델과 워크플로를 보존한다', () => {
  const saved = new Workboard(JSON.parse(JSON.stringify(new Workboard(workboard))));
  expect(diffWorkboard(saved, workboard).identical).toBe(true);
  const check = duration => findFieldValueViolation(saved, { additionalParams: { duration } });
  for (const n of [1, 3.5, 120]) expect(check(n)).toBeNull();
  for (const n of [0.9, 120.1]) expect(check(n)).toBeTruthy();
});

test('저장한 음량 선택지는 0 dB도 보존하고 목록 밖의 값은 거부한다', async () => {
  const saved = new Workboard(JSON.parse(JSON.stringify(new Workboard(workboard))));
  for (const volume_db of [0, '0', '-3', { value: '-6' }, '-9', '-12']) {
    const input = { prompt: 'door', seed: 42, userId: 'test', additionalParams: { volume_db } };
    expect(findFieldValueViolation(saved, input)).toBeNull();
    const { workflowJson } = await injectInputsIntoWorkflow(saved.workflowData, input, saved);
    const gain = Object.values(workflowJson).find(n => n.class_type === 'AudioAdjustVolume');
    expect(gain.inputs.volume).toBe(String(volume_db.value ?? volume_db));
  }
  for (const volume_db of ['1', '-2.5', '-101']) {
    expect(findFieldValueViolation(saved, { additionalParams: { volume_db } })).toBeTruthy();
  }
});
