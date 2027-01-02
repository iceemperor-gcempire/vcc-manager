const Workboard = require('../models/Workboard');
const { buildWorkboardExportEntry } = require('../utils/workboardExport');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { conditionPlaceholders } = require('../services/workboardReadiness');

describe.each(['fl2v', 'r2v'])('Pika Flex %s', mode => {
  const { workboard: board } = require(`../../workboards/comfyui/minimax-h3-${mode}-pika-flex.json`);
  test('편집 저장과 재수출 후에도 옵션과 워크플로가 보존된다', () => {
    const save = b => buildWorkboardExportEntry(new Workboard(b).toObject()).workboard;
    expect(save(save(board))).toEqual(board);
    expect(conditionPlaceholders(JSON.parse(board.workflowData)).has('{{##use_sol_attn##}}')).toBe(true);
    expect(findFieldValueViolation(board, { additionalParams: { use_sol_attn: 'other' } })).toBeTruthy();
  });

  test.each([
    [undefined, '205'], ['spark', '205'], [true, '200'], ['true', '200'],
    [false, null], ['false', null], [{ value: false }, null], [{ value: true }, '200'],
  ])('가속 %j 선택과 기존 작업 복원', async (value, id) => {
    const additionalParams = value === undefined ? {} : { use_sol_attn: value };
    const input = { seed: 42, randomSeed: false, prompt: 'scene', additionalParams };
    expect(findFieldValueViolation(board, input)).toBeNull();
    const { workflowJson: nodes } = await injectInputsIntoWorkflow(board.workflowData, input, board, {});
    expect(['200', '205'].filter(key => nodes[key])).toEqual(id ? [id] : []);
    const guider = Object.values(nodes).find(node => node.class_type === 'BasicGuider');
    const upstream = id ? nodes[id].inputs.model : guider.inputs.model;
    if (id) expect(guider.inputs.model).toEqual([id, 0]);
    expect(nodes[upstream[0]]).toBeDefined();
    expect(['200', '205']).not.toContain(upstream[0]);
    expect(JSON.stringify(nodes)).not.toMatch(/_vcc|use_sol_attn/);
  });
});
