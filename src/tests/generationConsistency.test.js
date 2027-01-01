const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { findModelFolderViolation } = require('../services/modelFolderGuard');
const { findLoraFieldViolation, findLoraFolderViolation } = require('../services/loraFolderGuard');

const params = additionalParams => ({ additionalParams });
const board = (...additionalInputFields) => ({ additionalInputFields });
const select = { name: 'quality', type: 'select' };

test('선택지 없는 칸도 객체는 거절하고 감싼 원시값은 보존한다', () => {
  expect(findFieldValueViolation(board(select), params({ quality: {} }))).toBeTruthy();
  for (const value of [false, 0, 'low']) {
    expect(findFieldValueViolation(board(select), params({ quality: { value } }))).toBeNull();
  }
});
test('저장 시 사라지는 빈 객체 스위치를 받지 않는다', () => {
  expect(findFieldValueViolation(board({ name: 'audio', type: 'boolean' }), params({ audio: {} }))).toBeTruthy();
});
test('OpenAI가 빈 품질 대신 쓰는 기본값을 검사한다', () => {
  const wb = { ...board({ ...select, options: [{ value: 'low' }], defaultValue: 'bad' }), serverId: { serverType: 'OpenAI' } };
  for (const quality of ['', null, { value: null }]) expect(findFieldValueViolation(wb, params({ quality }))).toBeTruthy();
  expect(findFieldValueViolation(wb, params({ quality: 'low' }))).toBeNull();
});
test('치환은 첨부 id와 크기 표기, 시드 0, 감싼 빈 값을 일관되게 읽는다', async () => {
  const wb = board({ name: 'photo', type: 'image' }, select);
  const template = JSON.stringify({ 1: { inputs: { x: '{{##width##}}', y: '{{##height##}}', seed: '{{##seed##}}', attached: '{{##photo_attached##}}', quality: '{{##quality##}}' } } });
  for (const [value, expected] of [[null, ''], [0, '0'], [false, 'false']]) {
    const { workflowJson } = await injectInputsIntoWorkflow(template, {
      seed: 0, imageSize: ' 960 X 640 ', ...params({ photo: [{}], quality: { value } }),
    }, wb);
    expect(workflowJson[1].inputs).toEqual({ x: 960, y: 640, seed: 0, attached: 0, quality: expected });
  }
});
test('전용 칸 없이 직접 전달한 모델도 제한을 따른다', () => {
  const wb = { ...board(), allowedModelFolders: ['ok'] };
  expect(findModelFolderViolation(wb, { aiModel: 'bad/a' })).toBeTruthy();
  expect(findModelFolderViolation(wb, { aiModel: 'ok/a' })).toBeNull();
});
test('LoRA 허용 목록은 선택 칸과 태그에 동일하게 적용한다', async () => {
  const wb = { ...board({ name: 'style', type: 'lora' }), loraExposurePolicy: 'whitelist', loraWhitelist: ['ok.safetensors'] };
  expect(findLoraFieldViolation(wb, params({ style: 'bad.safetensors' }))).toBeTruthy();
  expect(findLoraFieldViolation(wb, params({ style: 'ok.safetensors' }))).toBeNull();
  expect(await findLoraFolderViolation(wb, '<lora:bad:1>', { loraFilenames: ['bad.safetensors'] })).toBeTruthy();
});

const { checkLoaderInputs } = require('../services/generationGuard');
const { newFieldCollision } = require('../services/fieldCollisions');

test('예전 충돌을 보존하고 새 중복과 내장·첨부 자리 충돌을 검출한다', () => {
  const legacy = [{ name: 'seed' }];
  expect(newFieldCollision(legacy, legacy)).toBeNull();
  expect(newFieldCollision(legacy)).toBeTruthy();
  expect(newFieldCollision([...legacy, ...legacy], legacy)).toBeTruthy();
  expect(newFieldCollision([{ name: 'a', type: 'image' }, { name: 'a_attached' }])).toBeTruthy();
  expect(newFieldCollision([{ name: 'a' }, { name: 'b', formatString: '{{##a##}}' }])).toBeTruthy();
  expect(newFieldCollision([{ name: 'base_model', type: 'baseModel' }])).toBeNull();
});
test.each(['unet_name', 'ckpt_name', 'lora_name'])('로더의 일반 선택 칸도 폴더 제한 적용 (%s)', async key => {
  const workflowData = JSON.stringify({ 1: { inputs: { [key]: '{{##name##}}' } } });
  const wb = { workflowData, allowedModelFolders: ['ok'], allowedLoraFolders: ['ok'] };
  const check = file => checkLoaderInputs(wb, { 1: { inputs: { [key]: file } } });
  await expect(check('other/file')).rejects.toThrow(/폴더/);
  await expect(check('ok/file')).resolves.toBeUndefined();
});
test('글 칸과 그 기본값의 태그 및 고정 LoRA 처리', async () => {
  const wb = { ...board({ name: 'caption', type: 'string', defaultValue: '<lora:bad:1>' },
    { name: 'pinned_lora', type: 'lora', defaultValue: 'fixed' }),
  loraExposurePolicy: 'whitelist', loraWhitelist: ['ok'] };
  expect(findLoraFieldViolation(wb, params({ pinned_lora: 'bad' }))).toBeNull();
  const check = caption => findLoraFolderViolation(wb, '', { loraFilenames: ['bad', 'ok'], inputData: params({ caption }) });
  expect(await check(undefined)).toBeTruthy();
  expect(await check('<lora:bad:1>')).toBeTruthy();
  expect(await check('<lora:ok:1>')).toBeNull();
});
