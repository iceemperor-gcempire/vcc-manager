/**
 * 워커의 "계속해도 되는가" 확인 (#521, #1325, #1460).
 * 취소된 작업과 지워진 작업은 멈춘다. 상태를 읽지 못하면 다시 읽고, 정해 둔 횟수만큼 읽지 못하면 던진다.
 */
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn() }));
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { jobStopReason, JobStateUnreadableError, READ_ATTEMPTS, READ_RETRY_WAIT_MS } = require('../services/jobCancelCheck');

const reads = (doc) => ({ select: () => ({ lean: async () => doc }) });
const fails = () => ({ select: () => ({ lean: async () => { throw new Error('db down'); } }) });
const found = (doc) => ImageGenerationJob.findById.mockReturnValue(reads(doc));

describe('jobStopReason', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ImageGenerationJob.findById.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('지워진 작업(문서 없음)은 멈춘다', async () => {
    found(null);
    expect(await jobStopReason('j1')).toBe('deleted');
  });

  test('취소된 작업은 멈춘다', async () => {
    found({ status: 'cancelled' });
    expect(await jobStopReason('j1')).toBe('cancelled');
  });

  test.each(['pending', 'processing', 'completed', 'failed'])('%s 작업은 계속한다', async (status) => {
    found({ status });
    expect(await jobStopReason('j1')).toBe(false);
    expect(ImageGenerationJob.findById).toHaveBeenCalledTimes(1);
  });

  test('읽는 횟수와 기다리는 시간이 정해져 있다', () => {
    expect(READ_ATTEMPTS).toBe(3);
    expect(READ_RETRY_WAIT_MS).toBe(500);
  });

  test.each([
    ['한 번 실패한 뒤 취소된 작업으로 읽히면 멈춘다', [fails(), reads({ status: 'cancelled' })], 'cancelled', 2],
    ['두 번 실패한 뒤 지워진 작업으로 읽히면 멈춘다', [fails(), fails(), reads(null)], 'deleted', 3],
    ['두 번 실패한 뒤 처리 중으로 읽히면 계속한다', [fails(), fails(), reads({ status: 'processing' })], false, 3],
  ])('%s', async (_name, answers, expected, calls) => {
    jest.useFakeTimers();
    answers.forEach((answer) => ImageGenerationJob.findById.mockReturnValueOnce(answer));
    const pending = jobStopReason('j1');
    await jest.advanceTimersByTimeAsync(READ_RETRY_WAIT_MS * READ_ATTEMPTS);
    await expect(pending).resolves.toBe(expected);
    expect(ImageGenerationJob.findById).toHaveBeenCalledTimes(calls);
  });

  test('세 번 모두 읽지 못하면 던진다 — 계속하라고 답하지 않는다', async () => {
    jest.useFakeTimers();
    ImageGenerationJob.findById.mockReturnValue(fails());
    let settled = false;
    const outcome = jobStopReason('j1').then((value) => ({ value }), (error) => ({ error })).finally(() => { settled = true; });
    // 기다리는 것은 읽기 사이의 두 번뿐이다 — 마지막 실패 뒤에는 기다리지 않고 던진다
    await jest.advanceTimersByTimeAsync(READ_RETRY_WAIT_MS * (READ_ATTEMPTS - 1));
    expect(settled).toBe(true);
    const { value, error } = await outcome;
    expect(value).toBeUndefined();
    // 읽지 못할 때마다 로그 한 줄
    expect(console.error).toHaveBeenCalledTimes(READ_ATTEMPTS);
    expect(error).toBeInstanceOf(JobStateUnreadableError);
    expect(error).toMatchObject({ code: 'JOB_STATE_UNREADABLE', message: '작업의 상태를 확인하지 못해 결과를 저장하지 않았습니다. 다시 시도해 주세요' });
    expect(ImageGenerationJob.findById).toHaveBeenCalledTimes(3);
    // 사유에 조회 오류의 글이 들어가지 않는다
    expect(error.message).not.toContain('db down');
  });

  test('다시 읽기 전에 정해 둔 시간만큼 기다린다', async () => {
    jest.useFakeTimers();
    ImageGenerationJob.findById.mockReturnValueOnce(fails()).mockReturnValueOnce(reads({ status: 'processing' }));
    const pending = jobStopReason('j1');
    await jest.advanceTimersByTimeAsync(READ_RETRY_WAIT_MS - 1);
    expect(ImageGenerationJob.findById).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe(false);
    expect(ImageGenerationJob.findById).toHaveBeenCalledTimes(2);
  });
});
