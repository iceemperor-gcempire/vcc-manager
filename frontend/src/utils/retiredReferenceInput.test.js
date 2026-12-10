/**
 * v5 에서 없앤 입력(작업 입력 최상위의 참조 이미지)을 화면이 다루는 자리 (#1422)
 *
 * 서버는 그 값이 실린 생성 요청 · 재시도 · 파이프라인 단계를 안내와 함께 받지 않는다. 화면은 그 값을 다시 보내지 않게 한다:
 * 계속하기는 폼에 옮기지 않고 알리고, 파이프라인 편집기는 판에 그 이름의 칸이 없는 단계의 값을 폼에 싣지 않고 알린다.
 * 화면이 실제로 알림을 띄우고 요청에 그 값을 싣지 않는지는 알파에서 화면을 열어 확인한다 — 여기서는 판정과 소스의 꼴을 고정한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { restorableAdditionalParams, storedAttachments } from './continueJob';
import { retiredReferenceNotice, withoutRetiredStepInput, retiredStepInputNotice } from './retiredReferenceInput';

const ID = 'a'.repeat(24);

describe('계속하기 — 옛 참조 이미지 알림', () => {
  const imageBoard = [{ name: 'start_image', type: 'image' }, { name: 'steps', type: 'number' }];
  const plainBoard = [{ name: 'steps', type: 'number' }, { name: 'clip', type: 'video' }];
  const WITH_FIELD = '이전 작업에 예전 방식으로 넣은 참조 이미지는 불러오지 않았습니다. 필요하면 이미지를 다시 첨부해 주세요.';
  const WITHOUT_FIELD = '이전 작업에 예전 방식으로 넣은 참조 이미지는 불러오지 않았습니다. 이 작업판에는 이미지를 넣는 칸이 없습니다.';

  // 저장된 작업의 그 칸은 목록이거나 null 이다
  test.each([
    ['입력이 없다', undefined],
    ['칸이 없다', { prompt: 'p' }],
    ['null', { referenceImages: null }],
    ['빈 목록 — 지금 만드는 작업이 저장하는 값', { referenceImages: [] }],
  ])('참조 이미지가 없던 작업은 알리지 않는다 — %s', (_label, inputData) => {
    for (const fields of [imageBoard, plainBoard, [], undefined]) {
      expect(retiredReferenceNotice({ inputData, fields })).toBeNull();
    }
  });

  test.each([
    ['한 장', [{ imageId: ID, method: 'reference', _id: 'b'.repeat(24) }]],
    ['여러 장', [{ imageId: ID }, { imageId: 'c'.repeat(24) }]],
    ['id 없이 저장된 항목', [{ _id: 'b'.repeat(24) }]],
    ['빈 항목', [null]],
  ])('참조 이미지가 있던 작업은 알린다 — %s', (_label, referenceImages) => {
    const inputData = { prompt: 'p', referenceImages };
    expect(retiredReferenceNotice({ inputData, fields: imageBoard })).toBe(WITH_FIELD);
    // 이미지를 넣는 칸이 없는 판 — 다시 넣으라고 하지 않는다
    for (const fields of [plainBoard, [], undefined]) {
      expect(retiredReferenceNotice({ inputData, fields })).toBe(WITHOUT_FIELD);
    }
  });

  // 첨부 칸의 값은 적힌 id 로 되살린다 (#1419) — 화면이 그 id 로 미디어를 다시 찾아 폼에 넣는다
  test('이름이 같은 칸의 값(additionalParams)은 옛 값이 아니다 — 칸 값 복원이 되살린다 (첨부 칸은 id 로)', () => {
    const fields = [{ name: 'referenceImages', type: 'image' }];
    const inputData = { referenceImages: [], additionalParams: { referenceImages: [{ imageId: ID }] } };
    expect(retiredReferenceNotice({ inputData, fields })).toBeNull();
    expect(storedAttachments({ inputData, fields })).toEqual({ referenceImages: { type: 'image', ids: [ID] } });
    expect(restorableAdditionalParams({ inputData, fields, allowBaseModelPrefill: true })).toEqual({ values: {}, skipped: [] });
  });

  test('이름이 같은 칸이 첨부 칸이 아니면 그 칸의 값으로 되살린다', () => {
    const fields = [{ name: 'referenceImages', type: 'string' }];
    const inputData = { referenceImages: [], additionalParams: { referenceImages: 'memo' } };
    expect(retiredReferenceNotice({ inputData, fields })).toBeNull();
    expect(storedAttachments({ inputData, fields })).toEqual({});
    expect(restorableAdditionalParams({ inputData, fields, allowBaseModelPrefill: true }).values).toEqual({ referenceImages: 'memo' });
  });

  test('옛 값은 칸 값으로 옮기지 않는다 — 이름이 같은 칸이 있어도', () => {
    const fields = [{ name: 'referenceImages', type: 'image' }];
    const inputData = { referenceImages: [{ imageId: ID }] };
    expect(restorableAdditionalParams({ inputData, fields, allowBaseModelPrefill: true })).toEqual({ values: {}, skipped: [] });
    expect(storedAttachments({ inputData, fields })).toEqual({});
    expect(retiredReferenceNotice({ inputData, fields })).toBe(WITH_FIELD);
  });
});

describe('파이프라인 편집기 — 단계 입력에서 옛 참조 이미지 값을 뺀다', () => {
  // 서버의 단계 판정(stepCarriesRetiredReferenceInput)과 같은 사례 표를 읽는다 — 백엔드는 src/tests/attachmentOwnership.test.js 가 읽는다.
  // "서버가 받지 않는 단계 입력"과 "편집기가 값을 빼는 단계 입력"이 같아야, 편집기에서 저장한 정의가 다음 실행에서 멈추지 않는다
  const cases = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../src/tests/fixtures/retiredStepInputCases.json'), 'utf8'));

  test('표의 크기 — 사례가 빠지지 않게', () => {
    expect({ rows: cases.length, carries: cases.filter((row) => row.carries).length }).toEqual({ rows: 17, carries: 11 });
  });

  test.each(cases.map((row) => [row.name, row]))('%s', (_name, row) => {
    const before = JSON.stringify(row.inputs);
    const out = withoutRetiredStepInput({ inputs: row.inputs, fields: row.fields });
    expect(out.dropped).toBe(row.carries);
    if (row.carries) {
      const others = { ...row.inputs };
      delete others.referenceImages;
      expect(out.inputs).toEqual(others);
      expect('referenceImages' in out.inputs).toBe(false);
    } else {
      expect(out.inputs).toBe(row.inputs);   // 받은 그 객체다
    }
    // 받은 객체는 고치지 않는다
    expect(JSON.stringify(row.inputs)).toBe(before);
  });

  // 접근할 수 없는 판은 식별자만, 없는 판은 null 이 붙어 온다 — 판의 칸을 모르면 판정하지 않는다
  test.each([
    ['칸 목록이 없다', undefined],
    ['null', null],
    ['목록이 아니다', { referenceImages: { type: 'image' } }],
  ])('판의 칸을 받지 못한 단계는 받은 그대로 둔다 — %s', (_name, fields) => {
    const inputs = { prompt: 'p', referenceImages: [{ imageId: ID }] };
    const out = withoutRetiredStepInput({ inputs, fields });
    expect(out).toEqual({ inputs, dropped: false });
    expect(out.inputs).toBe(inputs);
  });

  test.each([[undefined], [null], ['글'], [7]])('단계 입력이 객체가 아니면(%p) 받은 그대로 둔다', (inputs) => {
    expect(withoutRetiredStepInput({ inputs, fields: [] })).toEqual({ inputs, dropped: false });
  });

  test('알림은 값을 뺀 단계가 있을 때만, 그 단계의 번호와 함께 낸다', () => {
    const TAIL = '단계에 예전 방식으로 넣은 참조 이미지는 불러오지 않았습니다. 저장하면 지워집니다.';
    expect(retiredStepInputNotice([])).toBeNull();
    expect(retiredStepInputNotice(undefined)).toBeNull();
    expect(retiredStepInputNotice([2])).toBe(`2${TAIL}`);
    expect(retiredStepInputNotice([1, 3])).toBe(`1, 3${TAIL}`);
  });
});

describe('소스 검사 — 화면은 옛 참조 이미지 값을 요청에 싣지 않는다', () => {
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
  const countOf = (source, needle) => source.split(needle).length - 1;

  test('검사할 파일을 찾았다', () => { expect(files.length).toBeGreaterThan(150); });

  test('그 이름을 적는 파일은 셋이다', () => {
    const users = files.filter((file) => fs.readFileSync(file, 'utf8').includes('referenceImages')).map((file) => path.relative(root, file)).sort();
    expect(users).toEqual([
      'components/PromptGeneratorPanel.js',     // AI 프롬프트 창이 칸마다 고른 이미지를 담는 자기 상태의 이름 — 작업 입력이 아니다
      'components/common/JobHistoryPanel.js',   // 옛 작업의 상세에 저장된 imageId 로 읽은 이미지를 보여 준다 (#1447)
      'utils/retiredReferenceInput.js',         // 계속하기 알림 · 파이프라인 편집기에서 값 빼기
    ]);
  });

  test('생성 화면은 폼 값을 그대로 요청에 싣고, 계속하기에서 알림 함수를 한 번 부른다', () => {
    const page = read('pages/ImageGeneration.js');
    expect(countOf(page, '...processedFormData')).toBe(1);
    expect(countOf(page, 'retiredReferenceNotice({ inputData: jobInputData, fields: workboardData.additionalInputFields })')).toBe(1);
    expect(countOf(page, 'retiredReferenceNotice')).toBe(2);   // 가져오는 줄과 부르는 줄
  });

  test('파이프라인 편집기는 불러온 단계 입력을 그 함수에 지나게 해 폼에 싣고, 저장할 때는 폼의 값을 보낸다', () => {
    const panel = read('components/common/PipelinePanel.js');
    expect(countOf(panel, 'withoutRetiredStepInput({ inputs: s.inputs || {}, fields: s.workboardId?.additionalInputFields })')).toBe(1);
    expect(countOf(panel, 'withoutRetiredStepInput')).toBe(2);   // 가져오는 줄과 부르는 줄
    expect(countOf(panel, 'inputs: kept.inputs,')).toBe(1);      // 폼에 싣는 값
    expect(panel.match(/^\s*inputs: s\.inputs \|\| \{\},$/gm)).toHaveLength(1);   // 저장 요청 — 폼의 값 (그 줄 하나)
    expect(countOf(panel, 'retiredStepInputNotice(retiredAt)')).toBe(1);
  });
});
