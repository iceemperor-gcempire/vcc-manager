/**
 * 작업판 칸 기본값 채우기 (#1088) — 웹 생성 화면이 판을 열 때 미리 채우는 규칙과 같다.
 * 알파 실호출에서 드러났다: 모델 칸만 채워서는 Z-Image 판이 image_size·upscale_model 필수 칸에서 막혔다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillFieldDefaults } from '../../src/utils/fieldDefaults.js';

// 배포 판 Z-Image 와 같은 모양 — 모델·크기·업스케일이 모두 필수이고 기본값이 있다
const WB = {
  additionalInputFields: [
    { name: 'base_model', type: 'baseModel', required: true, defaultValue: 'Z-Image\\z.safetensors' },
    { name: 'image_size', type: 'select', required: true, defaultValue: '1024x1024',
      options: [{ key: '정사각 1024', value: '1024x1024' }, { key: '가로 1344', value: '1344x768' }] },
    { name: 'upscale_model', type: 'select', required: true,
      options: [{ key: '없음', value: 'none' }, { key: '4x', value: '4x.pth' }] },
    { name: 'steps', type: 'number', defaultValue: 8 },
    { name: 'denoise_upscale', type: 'boolean', required: true, defaultValue: false },
    { name: 'note', type: 'string', defaultValue: '' },
    { name: 'image', type: 'image', required: true },
  ],
};
const missingRequired = (wb, params) => wb.additionalInputFields
  .filter((f) => f.required && f.type !== 'image' && (params[f.name] === undefined || params[f.name] === ''))
  .map((f) => f.name);

test('아무것도 안 주면 필수 칸이 빠졌다고 나온다 — 고치기 전 실패의 재현', () => {
  assert.deepEqual(missingRequired(WB, {}), ['base_model', 'image_size', 'upscale_model', 'denoise_upscale']);
});

test('기본값을 채우면 첨부 칸 말고는 필수 칸이 다 찬다', () => {
  const { additionalParams, filled } = fillFieldDefaults(WB, {});
  assert.deepEqual(missingRequired(WB, additionalParams), []);
  assert.deepEqual(filled, ['base_model', 'image_size', 'upscale_model', 'steps', 'denoise_upscale']);
});

test('select 는 기본값의 선택지를, 기본값이 없으면 첫 선택지를 {key, value} 로 넣는다 (웹 화면과 같다)', () => {
  const { additionalParams } = fillFieldDefaults(WB, {});
  assert.deepEqual(additionalParams.image_size, { key: '정사각 1024', value: '1024x1024' });
  assert.deepEqual(additionalParams.upscale_model, { key: '없음', value: 'none' });
});

test('select 기본값이 표시 이름(key)이나 {key, value} 로 저장돼 있어도 찾는다', () => {
  const byKey = { additionalInputFields: [{ ...WB.additionalInputFields[1], defaultValue: '가로 1344' }] };
  assert.deepEqual(fillFieldDefaults(byKey, {}).additionalParams.image_size, { key: '가로 1344', value: '1344x768' });
  const byObj = { additionalInputFields: [{ ...WB.additionalInputFields[1], defaultValue: { key: '가로 1344', value: '1344x768' } }] };
  assert.deepEqual(fillFieldDefaults(byObj, {}).additionalParams.image_size, { key: '가로 1344', value: '1344x768' });
});

test('false·0 기본값도 기본값이다. 빈 문자열 기본값은 채우지 않는다', () => {
  const { additionalParams } = fillFieldDefaults(WB, {});
  assert.equal(additionalParams.denoise_upscale, false);
  assert.equal('note' in additionalParams, false);
});

test('호출자가 준 값은 그대로 두고, 첨부 칸은 건드리지 않는다', () => {
  const given = { image_size: { key: '가로 1344', value: '1344x768' }, steps: 4, image: { imageId: 'x' } };
  const { additionalParams, filled } = fillFieldDefaults(WB, given);
  assert.deepEqual(additionalParams.image_size, { key: '가로 1344', value: '1344x768' });
  assert.equal(additionalParams.steps, 4);
  assert.deepEqual(additionalParams.image, { imageId: 'x' });
  assert.equal(filled.includes('image_size'), false);
  assert.equal(filled.includes('image'), false);
});

test('받은 객체를 바꾸지 않는다', () => {
  const given = { steps: 4 };
  fillFieldDefaults(WB, given);
  assert.deepEqual(given, { steps: 4 });
});

test('조건 선택 기본값과 명시한 값에 따라 숨긴 첨부와 기본값을 빼고 필수를 검사한다', async () => {
  const { activeFields } = await import('../../src/utils/fieldDefaults.js');
  const activeWhen = { field: 'mode', oneOf: ['edit'] };
  const wb = { additionalInputFields: [
    { name: 'source', type: 'image', required: true, activeWhen },
    { name: 'amount', type: 'number', defaultValue: 0.55, activeWhen },
    { name: 'mode', type: 'select', defaultValue: 'text', options: [{ key: '글', value: 'text' }, { key: '편집', value: 'edit' }] },
  ] };
  const text = fillFieldDefaults(wb, { source: 'stale' });
  assert.deepEqual(text.filled, ['mode']);
  assert.deepEqual(Object.keys(text.additionalParams), ['mode']);
  assert.equal(activeFields(wb, text.additionalParams).length, 1);
  for (const mode of ['edit', { value: 'edit' }]) {
    const edit = fillFieldDefaults(wb, { mode });
    assert.equal(activeFields(wb, edit.additionalParams).filter(f => f.required)[0].name, 'source');
    assert.deepEqual(edit.filled, ['amount']);
  }
});

test('LoRA 생략 시에만 기본 파일을 채우고 변경과 해제는 유지한다', () => {
  const wb = { additionalInputFields: [{ type: 'lora', name: 'pinned_lora', defaultValue: 'base' }] };
  for (const [input, expected] of [[{}, 'base'], [{ pinned_lora: 'other' }, 'other'], [{ pinned_lora: '' }, '']]) {
    assert.equal(fillFieldDefaults(wb, input).additionalParams.pinned_lora, expected);
  }
});
