const fs = require('fs');
const path = require('path');

// MiniMax H3 - FL2V (pi-H3) · R2V (pi-H3) 판 (#1266, pi-H3 1.5 는 #1522).
// 「샘플링 스텝」 칸 하나가 어댑터 파일 · 스케줄러 스텝 · Spark-Attn 스텝을 함께 바꾼다.
// 한 곳이라도 따로 놀면 2스텝 어댑터에 4스텝 스케줄이 걸리는 식으로 조용히 화질이 무너진다.
const load = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../workboards/comfyui/${name}.json`), 'utf8')).workboard;
const BOARDS = [
  ['minimax-h3-fl2v-pi-h3', /fl2va_pruned_/],
  ['minimax-h3-r2v-pi-h3', /ref2va_pruned_/],
];

describe.each(BOARDS)('%s', (name, baseModelPattern) => {
const board = load(name);
const wf = JSON.parse(board.workflowData);
const byType = (t) => Object.entries(wf).filter(([, n]) => n.class_type === t);
const one = (t) => { const l = byType(t); expect(l).toHaveLength(1); return l[0]; };
const field = (fieldName) => board.additionalInputFields.find((f) => f.name === fieldName);

test('스텝 선택지는 2 와 4 뿐이고 기본은 2', () => {
  expect(field('steps').options.map((o) => o.value).sort()).toEqual(['2', '4']);
  expect(field('steps').defaultValue).toBe('2');
});

// 긴 영상(15초)에서 ComfyUI 동적 VRAM 관리가 예외를 내고 다음 큰 작업에서 프로세스가 종료됐다 (#1303).
// 업스트림 수정이 나올 때까지 길이는 5초 하나만 둔다 — 선택지를 되살릴 때 이 테스트를 함께 고친다.
test('길이는 5초(124프레임) 하나뿐이다', () => {
  expect(field('length').options.map((o) => o.value)).toEqual(['124']);
  expect(field('length').defaultValue).toBe('124');
  expect(field('length').required).toBe(true);
});

test('프롬프트 작성 지침도 5초 고정을 따른다 — 다른 길이의 정렬 시각을 남기지 않는다', () => {
  const pgi = board.promptGeneratorInstructions;
  expect(pgi).toContain('5초로 고정');
  for (const t of ['3.04', '10.13', '15.08']) expect(pgi).not.toContain(t);
});

test('pi-H3 1.5 DWD 어댑터는 optimizer/minimax 아래에서 선택한 스텝을 따른다', () => {
  const [, n] = one('Load LakonLab Adapter');
  expect(n.inputs.adapter_name).toBe('optimizer\\minimax\\pi_h3_1_5_{{##steps##}}step_dwd_adapter_int8_convrot.safetensors');
  expect(n.inputs.adapter_strength).toBe(1);
});

// pi-H3 1.5 는 2·4스텝 모두 max_raw_t 1.0 · 마지막 스텝 배율 0.5 를 쓴다 (piFlow 1.4.3 워크플로).
// 1.0 의 스텝별 값(2스텝 0.93 · 4스텝 0.96, 배율 0.6)을 1.5 어댑터에 걸면 업스트림이 안내한 스케줄과 어긋난다.
test('스케줄러 — 스텝은 선택값, max_raw_t 1.0 · 마지막 스텝 배율 0.5 (2·4스텝 공통)', () => {
  const [, s] = one('pi-Flow Scheduler');
  expect(s.inputs.steps).toBe('{{##steps##}}');
  expect(s.inputs.min_raw_t).toBe(0);
  expect(s.inputs.max_raw_t).toBe(1);
  expect(s.inputs.final_step_size_scale).toBe(0.5);
  // 스텝에 따라 값을 고르던 분기가 남지 않는다. 첫 프레임 맞춤 방식의 비교 · 분기(#1530)는 스텝과 무관하므로 세지 않는다
  const fitCompares = byType('StringCompare').filter(([, n]) => n.inputs.string_a === '{{##first_frame_fit##}}').map(([id]) => id);
  expect(fitCompares).toHaveLength(field('first_frame_fit') ? 2 : 0);
  expect(byType('ComfySwitchNode').filter(([, n]) => !fitCompares.includes(n.inputs.switch[0]))).toHaveLength(0);
  // 참조 영상의 초·프레임 입력만 허용한다. 스케줄러용 상수는 여전히 금지한다.
  const videoValues = field('ref_video_1') ? [
    '{{##ref_video_1_start##}}', '{{##ref_video_1_frame##}}',
    '{{##ref_video_2_start##}}', '{{##ref_video_2_frame##}}',
  ] : [];
  expect(byType('PrimitiveFloat').map(([, n]) => n.inputs.value).sort()).toEqual(videoValues.sort());
  expect(byType('StringCompare').filter(([id]) => !fitCompares.includes(id))).toHaveLength(0);
});

test('지운 노드를 가리키는 연결이 남지 않는다', () => {
  for (const [id, n] of Object.entries(wf)) {
    for (const v of Object.values(n.inputs || {})) {
      if (Array.isArray(v) && typeof v[0] === 'string') expect([id, wf[v[0]] ? 'ok' : v[0]]).toEqual([id, 'ok']);
    }
  }
});

test('Spark-Attn 은 끌 수 있고(기본 켬), 스텝을 함께 받는다', () => {
  const [, n] = one('MiniMaxH3SparkAttentionSM120');
  expect(n.inputs.steps).toBe('{{##steps##}}');
  expect(n.inputs.mode).toBe('speed');
  expect(n._vcc.bypassUnless).toEqual({ condition: '{{##use_spark_attn##}}', passthrough: { 0: 'model' } });
  expect(field('use_spark_attn').defaultValue).toBe(true);
});

test('내장 Sol-Attn 은 쓰지 않는다 — pi-H3 영상을 눈에 띄게 떨어뜨린다', () => {
  expect(byType('BlockSparseAttention')).toHaveLength(0);
});

test('영상은 DWD 디코드로, 소리는 오디오 VAE 로 푼다', () => {
  const [samplerId] = one('SamplerCustomAdvanced');
  const [, dwd] = one('DWD Decode');
  expect(dwd.inputs.samples).toEqual([samplerId, 0]);
  expect(byType('VAEDecode')).toHaveLength(0);
  const [, audio] = one('VAEDecodeAudio');
  expect(audio.inputs.samples).toEqual([samplerId, 0]);
});

test('시프트 12/3 · euler', () => {
  expect(one('MiniMaxH3SigmaShift')[1].inputs).toMatchObject({ shift_video: 12, shift_audio: 3 });
  expect(one('KSamplerSelect')[1].inputs.sampler_name).toBe('euler');
});

test('베이스 모델은 pruned 만 — 어댑터가 pruned 모델 모양이라 일반 모델에는 걸리지 않는다', () => {
  expect(board.modelExposurePolicy).toBe('whitelist');
  expect(board.modelWhitelist.length).toBeGreaterThan(0);
  for (const m of board.modelWhitelist) expect(m).toMatch(baseModelPattern);
  expect(board.modelWhitelist).toContain(field('base_model').defaultValue);
});
});
