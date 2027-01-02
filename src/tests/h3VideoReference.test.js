const Workboard = require('../models/Workboard');
const { buildWorkboardExportEntry } = require('../utils/workboardExport');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { injectInputsIntoWorkflow } = require('../services/queueService');

describe.each(['av1', 'turbo', 'fasth3-omni', 'pika-flex', 'pi-h3', 'prism'])('H3 R2V %s (#1621)', name => {
  const { workboard } = require(`../../workboards/comfyui/minimax-h3-r2v-${name}.json`);
  const video = { videoId: 'v' };
  async function run(additionalParams) {
    const input = { seed: 42, randomSeed: false, prompt: 'scene', additionalParams };
    const uploads = Object.fromEntries(Object.keys(additionalParams)
      .filter(k => /^ref_(image|video)_\d$/.test(k)).map(k => [k, k + '.file']));
    const { workflowJson } = await injectInputsIntoWorkflow(workboard.workflowData, input, workboard, uploads);
    for (const n of Object.values(workflowJson)) {
      for (const value of Object.values(n.inputs)) {
        if (Array.isArray(value)) expect(workflowJson[value[0]]).toBeDefined();
      }
    }
    return workflowJson;
  }

  test('기존 입력은 0초, 24fps, 360장, 기준 이미지 없음', async () => {
    const w = await run({ ref_video_1: video });
    expect(w[161].inputs).toMatchObject({ force_rate: 24, frame_load_cap: 360, skip_first_frames: ['302', 1] });
    expect(w[301].inputs.value).toBe(0);
    expect(w[136].inputs['ref_videos.ref_video_0']).toEqual(['161', 0]);
    expect(w[136].inputs['ref_video_audios.ref_video_audio_0']).toBeUndefined();
    expect(w[305]).toBeUndefined();
    expect(w[310]).toBeUndefined();
  });

  test('두 영상 독립 선택, 이미지 순서와 영상 소리 연결 보존', async () => {
    const w = await run({ ref_image_1: { imageId: 'i' }, ref_video_1: video, ref_video_2: video,
      ref_video_1_start: '1.5', ref_video_1_frame: 25, ref_video_2_start: 0.5, ref_video_2_frame: '1', use_video_audio_2: true });
    expect([301, 303, 306, 308].map(i => w[i].inputs.value)).toEqual([1.5, 25, 0.5, 1]);
    expect(w[136].inputs['ref_images.ref_image_0']).toEqual(['151', 0]);
    expect(w[136].inputs['ref_images.ref_image_3']).toEqual(['305', 0]);
    expect(w[136].inputs['ref_images.ref_image_4']).toEqual(['310', 0]);
    expect(w[136].inputs['ref_video_audios.ref_video_audio_1']).toEqual(['162', 2]);
    expect(w[305].inputs).toEqual({ image: ['161', 0], batch_index: ['304', 1], length: 1 });
    expect(w[310].inputs).toEqual({ image: ['162', 0], batch_index: ['309', 1], length: 1 });
  });

  test('영상 미첨부이면 남은 설정으로도 영상이나 이미지가 생기지 않는다', async () => {
    const w = await run({ ref_video_1_frame: 15, ref_video_2_start: 1 });
    for (const id of [161, 162, 301, 305, 306, 310]) expect(w[id]).toBeUndefined();
  });

  test('범위 검사 및 저장·재수출 보존', () => {
    const save = b => buildWorkboardExportEntry(new Workboard(b).toObject()).workboard;
    expect(save(save(workboard))).toEqual(workboard);
    for (const additionalParams of [{ ref_video_1_start: -1 }, { ref_video_2_frame: 361 }]) {
      expect(findFieldValueViolation(workboard, { additionalParams })).toBeTruthy();
    }
  });
});
