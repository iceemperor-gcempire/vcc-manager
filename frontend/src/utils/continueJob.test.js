/**
 * 계속하기 페이로드 계약 (#792 · #808)
 *
 * 이 계약이 두 번 깨졌다. #762 가 JobHistoryPanel 만 고쳐 사이드바에서 재발했고(#792),
 * 그때 페이로드 생성을 utils/continueJob 으로 모았다. 이제 러너가 생겼으니 고정한다.
 *
 * 핵심은 sameWorkboard 플래그다 — 이게 없으면 ImageGeneration 이 #673 의
 * 크로스 안전조건을 같은 작업판에도 적용해, 작업판 기본값이 히스토리의 실사용 모델을 덮는다.
 */
import {
  buildSameWorkboardContinue,
  buildCrossWorkboardContinue,
  buildWorkboardPickerContinue,
  restorableAdditionalParams,
  storedAttachments,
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

// 저장된 입력의 첨부에는 id 와 함께 그때의 미디어 문서(주소 포함)가 적혀 있다. 폼에는 그 값을 옮기지 않는다 —
// 화면이 id 로 미디어를 다시 찾아 넣는다. 그래서 첨부 칸은 값이 아니라 id 로만 나온다
describe('계속하기 — 첨부 칸은 값이 아니라 id 로 나온다 (#1419)', () => {
  const A = 'a'.repeat(24);
  const B = 'b'.repeat(24);
  const C = 'c'.repeat(24);
  const fields = [
    { name: 'start_image', type: 'image' }, { name: 'clip', type: 'video' }, { name: 'voice', type: 'audio' },
    { name: 'steps', type: 'number' }, { name: 'note', type: 'string' },
  ];
  const inputData = {
    prompt: 'p',
    additionalParams: {
      start_image: [
        { imageId: A, image: { _id: A, url: '/uploads/reference/STORED-a.png' } },
        { imageId: B, image: { _id: B, url: '/api/files/reference/STORED-b.png?expires=1&sig=00' } },
      ],
      clip: [{ videoId: C, video: { _id: C, url: '/uploads/videos/STORED-c.mp4', thumbnailUrl: '/uploads/videos/STORED-c.jpg' } }],
      voice: [],
      steps: 8,
      note: 'memo',
    },
  };
  const both = (args) => ({
    restored: restorableAdditionalParams({ allowBaseModelPrefill: true, ...args }),
    attachments: storedAttachments(args),
  });

  test('첨부 칸은 values 에 없고, 종류와 적힌 순서의 id 로 따로 나온다', () => {
    const { restored, attachments } = both({ inputData, fields });
    expect(restored).toEqual({ values: { steps: 8, note: 'memo' }, skipped: [] });
    expect(attachments).toEqual({
      start_image: { type: 'image', ids: [A, B] },
      clip: { type: 'video', ids: [C] },
    });   // voice 는 적힌 id 가 없어 싣지 않는다
  });

  test('두 결과 어디에도 저장된 주소가 실리지 않는다', () => {
    const text = JSON.stringify(both({ inputData, fields }));
    expect(text).not.toContain('STORED-');
    expect(text).not.toContain('/uploads/');
    expect(text).not.toContain('/api/files/');
  });

  test('한 칸은 둘 중 한쪽에만 나온다', () => {
    const { restored, attachments } = both({ inputData, fields });
    const shared = Object.keys(restored.values).filter((name) => name in attachments);
    expect(shared).toEqual([]);
  });

  test('칸의 종류는 대상 작업판의 것이다 — 이름이 같은 영상 칸이면 영상으로 읽는다', () => {
    const { attachments } = both({ inputData, fields: [{ name: 'start_image', type: 'video' }] });
    // 영상 칸은 옛 화면이 imageId 로 저장한 값도 읽는다 (서버와 같은 규칙) — 그 id 가 영상인지는 조회가 가른다
    expect(attachments).toEqual({ start_image: { type: 'video', ids: [A, B] } });
  });

  test('대상 작업판에 없는 첨부 칸은 버린 이름으로만 나온다', () => {
    const { restored, attachments } = both({ inputData, fields: [{ name: 'steps', type: 'number' }] });
    expect(restored.values).toEqual({ steps: 8 });
    expect(restored.skipped.sort()).toEqual(['clip', 'note', 'start_image', 'voice']);
    expect(attachments).toEqual({});
  });

  test.each([
    ['글 하나', A, [A]],
    ['객체 하나', { imageId: A }, [A]],
    ['id 만 적힌 목록 (MCP · API 로 만든 작업)', [{ imageId: A }, { imageId: B }], [A, B]],
    ['글의 목록', [A, B], [A, B]],
    ['같은 id 가 두 번', [{ imageId: A }, { imageId: A }], [A, A]],
    ['id 를 읽을 수 없는 원소가 섞였다', [{ imageId: A }, {}, null, 7, { url: '/uploads/reference/x.png' }], [A]],
  ])('저장된 값의 꼴 — %s', (_label, raw, ids) => {
    const { restored, attachments } = both({ inputData: { additionalParams: { start_image: raw } }, fields });
    expect(attachments).toEqual({ start_image: { type: 'image', ids } });
    expect(restored.values).toEqual({});
  });

  test.each([
    ['빈 목록', []],
    ['읽을 id 가 없는 목록', [{}, { url: '/uploads/reference/x.png' }]],
    ['빈 객체', {}],
    ['수', 7],
  ])('읽을 id 가 없으면 그 칸은 어디에도 싣지 않는다 — %s', (_label, raw) => {
    const { restored, attachments } = both({ inputData: { additionalParams: { start_image: raw } }, fields });
    expect(attachments).toEqual({});
    expect(restored).toEqual({ values: {}, skipped: [] });
  });

  test('칸 목록이 없는 판 · 입력이 없는 작업은 빈 결과다', () => {
    expect(storedAttachments({ inputData, fields: undefined })).toEqual({});
    expect(storedAttachments({ inputData: undefined, fields })).toEqual({});
    expect(storedAttachments({ inputData: {}, fields })).toEqual({});
  });
});

describe('채팅 이미지 작업 계속하기 (#1613)', () => {
  const inputData = Object.freeze({ prompt: 'sky\r\n\r\nworst quality, blur', negativePrompt: 'worst quality, blur', seed: 42 });
  const chat = { conversationId: 'c', resultImages: ['img'], inputData };
  test('같은 판·다른 판·판 선택에서 복원본만 정리하고 원본과 부정 칸을 보존한다', () => {
    for (const payload of [
      buildSameWorkboardContinue({ workboardId: 'WB1', workboard, job: chat }),
      buildCrossWorkboardContinue({ workboard, job: chat }),
      buildWorkboardPickerContinue(chat),
    ]) {
      expect(payload.inputData).toEqual({ ...inputData, prompt: 'sky' });
    }
    expect(chat.inputData.prompt).toBe('sky\r\n\r\nworst quality, blur');
  });

  test.each([
    { conversationId: null },
    { resultImages: [], resultVideos: ['v'] },
    { inputData: { ...inputData, negativePrompt: '' } },
    { inputData: { ...inputData, prompt: 'sky, worst quality, blur' } },
    { inputData: { ...inputData, prompt: 'sky\nblur' } },
  ])('부정 칸 전체의 중복이 확인되지 않은 작업은 그대로 복원 %j', change => {
    const source = { ...chat, ...change };
    expect(buildWorkboardPickerContinue(source).inputData).toBe(source.inputData);
  });
});
