const { workboard } = require('../../workboards/comfyui/ace-music-v1-flash-t2m.json');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { findFieldValueViolation } = require('../services/fieldValueGuard');

test.each([
  [{}, '', 60],
  [{ lyrics: { value: '[Verse]\n"새벽" $1' }, duration: '120' }, '[Verse]\n"새벽" $1', 120],
])('ACE Music의 악보와 음악 조건화가 같은 입력과 시드를 사용한다 %j', async (additionalParams, lyrics, duration) => {
  const input = { prompt: '잔잔한 피아노', seed: 42, userId: 'test', additionalParams };
  const { workflowJson: graph } = await injectInputsIntoWorkflow(workboard.workflowData, input, workboard);
  const node = (type) => Object.entries(graph).find(([, n]) => n.class_type === type);
  const [loader, checkpoint] = node('CheckpointLoaderSimple');
  expect(workboard.modelWhitelist).toEqual([checkpoint.inputs.ckpt_name]);
  expect(checkpoint.inputs.ckpt_name).toMatch(/ace_music_v1_flash_int8_convrot\.safetensors$/);
  const [seed, source] = node('SeedNode');
  expect(source.inputs.seed).toBe(42);
  const [score, abc] = node('AceMusicFlashGenerateABC');
  const [encoder, music] = node('TextEncodeAceMusicFlash');
  for (const n of [abc, music]) {
    expect(n.inputs).toMatchObject({ caption: input.prompt, lyrics, duration, seed: [seed, 0], clip: [loader, 1] });
  }
  expect(music.inputs).toMatchObject({ abc: [score, 0], plan_mode: 'use supplied plan', 'plan_mode.plan': [score, 1] });
  const [latent, empty] = node('EmptyAceMusicFlashLatentAudio');
  expect(empty.inputs.seconds).toEqual([encoder, 1]);
  const [sampler, sample] = node('KSampler');
  expect(sample.inputs).toMatchObject({ seed: [seed, 0], model: [loader, 0], positive: [encoder, 0], latent_image: [latent, 0], sampler_name: 'ab3' });
  const [decoder, decode] = node('VAEDecodeAudio');
  expect(decode.inputs).toMatchObject({ samples: [sampler, 0], vae: [loader, 2] });
  expect(workboard.outputFormat).toBe('audio');
  expect(node('SaveAudioAdvanced')[1].inputs).toMatchObject({ audio: [decoder, 0], format: 'mp3', 'format.quality': 'V0' });
});

test('ACE Music 길이는 1~600초로 제한한다', () => {
  const check = (duration) => findFieldValueViolation(workboard, { additionalParams: { duration } });
  for (const n of [1, 600]) expect(check(n)).toBeNull();
  for (const n of [0, 601]) expect(check(n)).toBeTruthy();
});
