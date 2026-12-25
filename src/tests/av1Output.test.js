const fs = require('fs');
const path = require('path');
const { injectInputsIntoWorkflow } = require('../services/queueService');
const { candidateValues } = require('../services/workboardReadiness');
const { SVT_MP4, av1Mp4 } = require('../utils/av1Output');
const { probe, convert } = require('../utils/ffmpegRun');

jest.mock('../utils/ffmpegRun', () => ({ probe: jest.fn(), convert: jest.fn() }));
const dir = path.join(__dirname, '../../workboards/comfyui');
const boards = fs.readdirSync(dir).filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).workboard)
  .filter((wb) => wb.additionalInputFields.some((f) => f.name === 'output_codec' && f.options.some((o) => o.value === 'video/av1-webm')));

test('VHS 코덱 선택 판의 기존 기본값과 서버에 전달하는 프리셋', async () => {
  expect(boards.length).toBeGreaterThanOrEqual(18);
  for (const wb of boards) {
    const field = wb.additionalInputFields.find((f) => f.name === 'output_codec');
    expect(field.defaultValue).toBe('video/h264-mp4');
    const choices = field.options.map((o) => o.value);
    expect(choices).toEqual(expect.arrayContaining([SVT_MP4, 'video/nvenc_av1-mp4', 'video/webm']));
    expect(candidateValues(field.formatString, [field]).map((o) => o.value)).not.toContain(SVT_MP4);
    const node = Object.values(JSON.parse(wb.workflowData)).find((n) => n.class_type === 'VHS_VideoCombine');
    for (const value of choices) {
      const { workflowJson } = await injectInputsIntoWorkflow(JSON.stringify({ 1: node }),
        { prompt: 'p', additionalParams: { output_codec: { value } } }, { additionalInputFields: [field] });
      expect(workflowJson[1].inputs.format).toBe(value === SVT_MP4 ? 'video/av1-webm' : value);
    }
  }
});

test('영상 복사와 선택적 AAC 변환, 임시 파일 정리', async () => {
  probe.mockResolvedValue({ streams: [{ codec_name: 'av1' }] });
  convert.mockImplementation(async (_, out) => fs.promises.writeFile(out, 'mp4'));
  const item = { mimeType: 'video/webm', buffer: Buffer.from('webm') };
  const result = await av1Mp4(item);
  expect(result.mimeType).toBe('video/mp4');
  expect(result.buffer.toString()).toBe('mp4');
  const [input, output, args] = convert.mock.calls[0];
  expect(args.output).toEqual(expect.arrayContaining(['0:a:0?', '-c:v', 'copy', '-c:a', 'aac']));
  expect(fs.existsSync(input) || fs.existsSync(output)).toBe(false);
  probe.mockResolvedValue({ streams: [{ codec_name: 'vp9' }] });
  await expect(av1Mp4(item)).rejects.toThrow(/AV1/);
  expect(fs.existsSync(probe.mock.calls.at(-1)[0])).toBe(false);
  await expect(av1Mp4({ mimeType: 'video/mp4' })).rejects.toThrow(/WebM/);
});
