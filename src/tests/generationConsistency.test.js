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
test('LoRA 선택 칸은 허용 목록을 따르고 직접 입력한 태그는 목록으로 제한하지 않는다', async () => {
  const wb = { ...board({ name: 'style', type: 'lora' }), loraExposurePolicy: 'whitelist', loraWhitelist: ['ok.safetensors'] };
  expect(findLoraFieldViolation(wb, params({ style: 'bad.safetensors' }))).toBeTruthy();
  expect(findLoraFieldViolation(wb, params({ style: 'ok.safetensors' }))).toBeNull();
  expect(await findLoraFolderViolation(wb, '<lora:bad:1>', { loraFilenames: ['bad.safetensors'] })).toBeNull();
  expect(await findLoraFolderViolation(wb, '<lora:unknown:1>')).toBeNull();
  const slot = board({ name: 'pinned_lora', type: 'lora', defaultValue: '' });
  expect(findLoraFieldViolation({ ...wb, ...slot }, params({ pinned_lora: 'bad.safetensors' }))).toBeTruthy();
});

const { checkLoaderInputs } = require('../services/generationGuard');
test.each(['unet_name', 'ckpt_name', 'lora_name'])('로더의 일반 선택 칸도 폴더 제한 적용 (%s)', async key => {
  const workflowData = JSON.stringify({ 1: { inputs: { [key]: '{{##name##}}' } } });
  const wb = { workflowData, allowedModelFolders: ['ok'], allowedLoraFolders: ['ok'] };
  const check = file => checkLoaderInputs(wb, { 1: { inputs: { [key]: file } } });
  await expect(check('other/file')).rejects.toThrow(/폴더/);
  await expect(check('ok/file')).resolves.toBeUndefined();
});
test('글 칸과 그 기본값의 태그 및 기본 LoRA 처리', async () => {
  const wb = { ...board({ name: 'caption', type: 'string', defaultValue: '<lora:bad:1>' },
    { name: 'pinned_lora', type: 'lora', defaultValue: 'styles/fixed' }),
  allowedLoraFolders: ['styles'], loraExposurePolicy: 'whitelist', loraWhitelist: [] };
  expect(findLoraFieldViolation(wb, params({}))).toContain('허용 목록');
  expect(findLoraFieldViolation(wb, params({ pinned_lora: 'bad' }))).toContain('허용 목록');
  expect(findLoraFieldViolation(wb, params({ pinned_lora: '' }))).toBeNull();
  const check = caption => findLoraFolderViolation(wb, '', { loraFilenames: ['other/bad', 'styles/ok'], inputData: params({ caption }) });
  expect(await check(undefined)).toBeTruthy();
  expect(await check('<lora:bad:1>')).toBeTruthy();
  expect(await check('<lora:ok:1>')).toBeNull();
});
