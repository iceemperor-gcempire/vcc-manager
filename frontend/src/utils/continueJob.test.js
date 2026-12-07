/**
 * 계속하기 페이로드 계약 (#792 · #808)
 *
 * 이 계약이 두 번 깨졌다. #762 가 JobHistoryPanel 만 고쳐 사이드바에서 재발했고(#792),
 * 그때 페이로드 생성을 utils/continueJob 으로 모았다. 이제 러너가 생겼으니 고정한다.
 *
 * 핵심은 sameWorkboard 플래그다 — 이게 없으면 ImageGeneration 이 #673 의
 * 크로스 안전조건을 같은 작업판에도 적용해, 작업판 기본값이 히스토리의 실사용 모델을 덮는다.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSameWorkboardContinue,
  buildCrossWorkboardContinue,
  buildWorkboardPickerContinue,
  restorableAdditionalParams,
  retiredReferenceNotice,
} from './continueJob';

const job = {
  inputData: { additionalParams: { base_model: 'HISTORY_MODEL' } },
  resultVideos: [{ _id: 'v1' }],
};
const workboard = { _id: 'WB1' };

// ImageGeneration.js 의 prefill 판정을 그대로 재현
const allowPrefill = (payload, bmHasDefault, wbOutputFormat) => {
  const same = payload.sameWorkboard === true;
  const prev = payload.prevOutputFormat || null;
  return same || (!(prev && prev !== wbOutputFormat) && !bmHasDefault);
};

describe('계속하기 페이로드 (#792)', () => {
  test('같은 작업판은 sameWorkboard: true', () => {
    const p = buildSameWorkboardContinue({ workboardId: 'WB1', workboard, job });
    expect(p.sameWorkboard).toBe(true);
    expect(p.inputData).toBe(job.inputData);
    expect(p.prevOutputFormat).toBe('video');
  });

  test('다른 작업판으로 이어가기는 sameWorkboard: false — 명시적이어야 한다', () => {
    const p = buildCrossWorkboardContinue({ workboard, job, lastGeneratedMedia: {} });
    expect(p.sameWorkboard).toBe(false);
  });

  test('작업판 선택 경유는 복원 판단 정보를 담지 않는다', () => {
    const p = buildWorkboardPickerContinue(job);
    expect(p.sameWorkboard).toBeUndefined();
    expect(p.fromJobHistory).toBe(true);
  });

  test('결과가 영상이면 prevOutputFormat 이 video, 아니면 image', () => {
    expect(buildSameWorkboardContinue({ workboardId: 'W', workboard, job }).prevOutputFormat).toBe('video');
    const imgJob = { inputData: {}, resultVideos: [] };
    expect(buildSameWorkboardContinue({ workboardId: 'W', workboard, job: imgJob }).prevOutputFormat).toBe('image');
  });
});

describe('prefill 판정 — #673 안전조건과 #762 복원의 공존', () => {
  const same = buildSameWorkboardContinue({ workboardId: 'WB1', workboard, job });
  const cross = buildCrossWorkboardContinue({ workboard, job, lastGeneratedMedia: {} });
  const picker = buildWorkboardPickerContinue(job);

  test.each([
    ['같은 작업판 · 기본값 있음 (#762 회귀 지점)', same, true, 'video', true],
    ['같은 작업판 · 기본값 없음', same, false, 'video', true],
    ['크로스 · 기본값 있음 (#673 유지)', cross, true, 'video', false],
    ['크로스 · 기본값 없음 · 출력 일치', cross, false, 'video', true],
    ['크로스 · 출력 타입 불일치 (#673 유지)', cross, false, 'image', false],
    ['작업판 선택 경유', picker, true, 'video', false],
  ])('%s', (_label, payload, bmHasDefault, out, expected) => {
    expect(allowPrefill(payload, bmHasDefault, out)).toBe(expected);
  });
});

describe('계속하기 칸 값 복원 (#1304)', () => {
  // 이미지 판에서 만든 작업 — 백엔드가 aiModel · imageSize 를 최상위에도 적는다
  const imageJobInput = {
    prompt: 'p',
    aiModel: { key: 'Model A', value: 'model-a.safetensors' },
    imageSize: '1024x1024',
    additionalParams: {
      base_model: 'model-a.safetensors',
      image_size: { key: '1:1', value: '1024x1024' },
      steps: 8,
      seed: 0,
    },
  };

  test('다른 판으로 넘길 때 대상 판에 없는 칸 값은 넣지 않는다', () => {
    const videoFields = [{ name: 'first_frame' }, { name: 'length' }, { name: 'steps' }, { name: 'seed' }];
    const { values, skipped } = restorableAdditionalParams({
      inputData: imageJobInput,
      fields: videoFields,
      allowBaseModelPrefill: true,
    });
    const allowed = new Set(videoFields.map((f) => f.name));
    Object.keys(values).forEach((k) => expect(allowed.has(k)).toBe(true));
    expect(values).toEqual({ steps: 8, seed: 0 });
    expect(skipped.sort()).toEqual(['aiModel', 'base_model', 'imageSize', 'image_size']);
  });

  test('같은 판이면 칸 값을 그대로 되살리고, 선택지 객체는 값만 꺼낸다', () => {
    const fields = [{ name: 'base_model' }, { name: 'image_size' }, { name: 'steps' }, { name: 'seed' }];
    const { values } = restorableAdditionalParams({ inputData: imageJobInput, fields, allowBaseModelPrefill: true });
    expect(values).toEqual({ base_model: 'model-a.safetensors', image_size: '1024x1024', steps: 8, seed: 0 });
  });

  test('base_model 을 가져오지 않기로 한 경우에는 칸이 있어도 넣지 않는다 (#673)', () => {
    const fields = [{ name: 'base_model' }, { name: 'steps' }];
    const { values } = restorableAdditionalParams({ inputData: imageJobInput, fields, allowBaseModelPrefill: false });
    expect(values).toEqual({ steps: 8 });
  });

  test('옛 작업의 최상위 값은 그 이름의 칸이 있는 판에서만 되살린다', () => {
    const legacy = { aiModel: { key: 'A', value: 'a.safetensors' }, imageSize: '512x768', stylePreset: null };
    expect(restorableAdditionalParams({ inputData: legacy, fields: [{ name: 'aiModel' }, { name: 'imageSize' }], allowBaseModelPrefill: true }).values)
      .toEqual({ aiModel: 'a.safetensors', imageSize: '512x768' });
    expect(restorableAdditionalParams({ inputData: legacy, fields: [{ name: 'prompt_extra' }], allowBaseModelPrefill: true }).values)
      .toEqual({});
  });

  test('칸이 없는 판 · 값이 없는 작업도 빈 결과로 끝난다', () => {
    expect(restorableAdditionalParams({ inputData: imageJobInput, fields: undefined, allowBaseModelPrefill: true }).values).toEqual({});
    expect(restorableAdditionalParams({ inputData: {}, fields: [{ name: 'steps' }], allowBaseModelPrefill: true })).toEqual({ values: {}, skipped: [] });
  });
});

describe('옛 참고 이미지 알림 (#1422)', () => {
  const ID = 'a'.repeat(24);
  const imageBoard = [{ name: 'start_image', type: 'image' }, { name: 'steps', type: 'number' }];
  const plainBoard = [{ name: 'steps', type: 'number' }, { name: 'clip', type: 'video' }];
  const WITH_FIELD = '이전 작업의 참고 이미지는 예전 방식으로 넣은 것이라 불러오지 않았습니다. 필요하면 이미지를 다시 첨부해 주세요.';
  const WITHOUT_FIELD = '이전 작업의 참고 이미지는 예전 방식으로 넣은 것이라 불러오지 않았습니다. 이 작업판에는 이미지를 첨부하는 항목이 없습니다.';

  // 저장된 작업의 그 칸은 목록이거나 null 이다
  test.each([
    ['입력이 없다', undefined],
    ['칸이 없다', { prompt: 'p' }],
    ['null', { referenceImages: null }],
    ['빈 목록 — 지금 만드는 작업이 저장하는 값', { referenceImages: [] }],
  ])('참고 이미지가 없던 작업은 알리지 않는다 — %s', (_label, inputData) => {
    for (const fields of [imageBoard, plainBoard, [], undefined]) {
      expect(retiredReferenceNotice({ inputData, fields })).toBeNull();
    }
  });

  test.each([
    ['한 장', [{ imageId: ID, method: 'reference', _id: 'b'.repeat(24) }]],
    ['여러 장', [{ imageId: ID }, { imageId: 'c'.repeat(24) }]],
    ['id 없이 저장된 항목', [{ _id: 'b'.repeat(24) }]],
    ['빈 항목', [null]],
  ])('참고 이미지가 있던 작업은 알린다 — %s', (_label, referenceImages) => {
    const inputData = { prompt: 'p', referenceImages };
    expect(retiredReferenceNotice({ inputData, fields: imageBoard })).toBe(WITH_FIELD);
    // 이미지를 첨부하는 항목이 없는 판 — 다시 넣으라고 하지 않는다
    for (const fields of [plainBoard, [], undefined]) {
      expect(retiredReferenceNotice({ inputData, fields })).toBe(WITHOUT_FIELD);
    }
  });

  test('이름이 같은 칸의 값(additionalParams)은 옛 값이 아니다 — 칸 값 복원이 되살린다', () => {
    const fields = [{ name: 'referenceImages', type: 'image' }];
    const inputData = { referenceImages: [], additionalParams: { referenceImages: [{ imageId: ID }] } };
    expect(retiredReferenceNotice({ inputData, fields })).toBeNull();
    expect(restorableAdditionalParams({ inputData, fields, allowBaseModelPrefill: true }).values).toEqual({ referenceImages: [{ imageId: ID }] });
  });

  test('옛 값은 칸 값으로 옮기지 않는다 — 이름이 같은 칸이 있어도', () => {
    const fields = [{ name: 'referenceImages', type: 'image' }];
    const inputData = { referenceImages: [{ imageId: ID }] };
    expect(restorableAdditionalParams({ inputData, fields, allowBaseModelPrefill: true })).toEqual({ values: {}, skipped: [] });
    expect(retiredReferenceNotice({ inputData, fields })).toBe(WITH_FIELD);
  });
});

describe('소스 검사 — 화면은 작업 요청에 옛 참고 이미지 칸을 싣지 않는다 (#1422)', () => {
  const root = path.resolve(__dirname, '..');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.js$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) files.push(full);
    }
  };
  walk(root);
  const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

  test('검사할 파일을 찾았다', () => { expect(files.length).toBeGreaterThan(150); });

  test('그 이름을 적는 파일은 셋이다', () => {
    const users = files.filter((file) => fs.readFileSync(file, 'utf8').includes('referenceImages')).map((file) => path.relative(root, file)).sort();
    expect(users).toEqual([
      'components/PromptGeneratorPanel.js',     // AI 프롬프트 창이 칸마다 고른 이미지를 담는 자기 상태의 이름 — 작업 입력이 아니다
      'components/common/JobHistoryPanel.js',   // 옛 작업의 상세에 저장된 값을 보여 준다
      'utils/continueJob.js',                   // 계속하기 알림
    ]);
  });

  test('생성 화면은 폼 값을 그대로 요청에 싣고, 계속하기에서 알림 함수를 한 번 부른다', () => {
    const page = read('pages/ImageGeneration.js');
    expect(page.split('...processedFormData').length - 1).toBe(1);
    expect(page.split('retiredReferenceNotice({ inputData: jobInputData, fields: workboardData.additionalInputFields })').length - 1).toBe(1);
    expect(page.split('retiredReferenceNotice').length - 1).toBe(2);   // 가져오는 줄과 부르는 줄
  });
});
