/**
 * jobDeletionService (#902) — 단건/선택 삭제가 공유하는 규칙.
 * 모델·파일 삭제를 mock 해 "무엇을 지우고 무엇을 끊는지" 만 본다.
 */
// 참조 이미지에 적어 둔 기록을 거두는 일은 첨부 모듈이 한다 (#1422) — 여기서는 "맡기고, 실패하면 멈춘다"만 본다. 거두는 규칙은 attachmentReferenceMarks.test.js
jest.mock('../services/attachmentOwnership', () => ({
  ...jest.requireActual('../services/attachmentOwnership'),
  releaseReferenceImages: jest.fn(async () => 0),
}));
jest.mock('../models/GeneratedImage', () => ({ findOneAndDelete: jest.fn().mockResolvedValue({ path: '/stored/file' }), updateMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/GeneratedVideo', () => ({ findOneAndDelete: jest.fn().mockResolvedValue({ path: '/stored/file' }), updateMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/GeneratedAudio', () => ({ findOneAndDelete: jest.fn().mockResolvedValue({ path: '/stored/file' }), updateMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/ImageGenerationJob', () => ({ findByIdAndDelete: jest.fn().mockResolvedValue(null), transitionStatus: jest.fn(), findById: jest.fn(), find: jest.fn(), deleteMany: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../utils/fileUpload', () => ({ deleteFile: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/queueService', () => ({ cancelQueueJob: jest.fn().mockResolvedValue({ removed: true, state: 'waiting' }), abortActiveJob: jest.fn().mockReturnValue(false) }));

const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { releaseReferenceImages } = require('../services/attachmentOwnership');
const { deleteFile } = require('../utils/fileUpload');
const { deleteJobRecord, checkDeletable, claimPendingForDeletion, cancelActiveJobsOf, deleteFinishedJobRecords, FINISHED_STATUSES, QUEUE_CLEANUP_TIMEOUT_MS } = require('../services/jobDeletionService');
const { cancelQueueJob, abortActiveJob } = require('../services/queueService');

const job = () => ({
  _id: 'job-1', userId: 'u1', status: 'completed',
  inputData: { referenceImages: [{ imageId: 'ref-1' }] },
  resultImages: [{ _id: 'img-1', path: '/app/uploads/generated/a.png' }],
  resultVideos: [{ _id: 'vid-1', path: '/app/uploads/videos/a.mp4' }],
  resultAudios: [{ _id: 'aud-1', path: '/app/uploads/audio/a.mp3' }],
});

describe('checkDeletable', () => {
  test('없음 404 · 타인 403 · 처리중 400 · 본인/admin ok', () => {
    expect(checkDeletable(null, { _id: 'u1' }).status).toBe(404);
    expect(checkDeletable(job(), { _id: 'u2', isAdmin: false }).status).toBe(403);
    expect(checkDeletable({ ...job(), status: 'processing' }, { _id: 'u1' }).status).toBe(400);
    expect(checkDeletable(job(), { _id: 'u1' }).ok).toBe(true);
    expect(checkDeletable(job(), { _id: 'u2', isAdmin: true }).ok).toBe(true);
  });
});

describe('deleteJobRecord', () => {
  beforeEach(() => jest.clearAllMocks());

  test('작업 소유자가 빠지면 참조 기록도 변경하지 않는다', async () => {
    await expect(deleteJobRecord({ ...job(), userId: undefined })).rejects.toThrow('owner');
    expect(releaseReferenceImages).not.toHaveBeenCalled();
    expect(ImageGenerationJob.findByIdAndDelete).not.toHaveBeenCalled();
  });

  test('목록이 오래됐으면 삭제된 문서의 파일만 지우고 일치하지 않은 결과는 세지 않는다', async () => {
    GeneratedImage.findOneAndDelete.mockResolvedValueOnce(null);
    GeneratedVideo.findOneAndDelete.mockResolvedValueOnce({ path: '/stored/current.mp4' });
    GeneratedAudio.findOneAndDelete.mockResolvedValueOnce(null);
    const counts = await deleteJobRecord(job(), { deleteContent: true });
    expect(counts).toEqual({ deletedImagesCount: 0, deletedVideosCount: 1, deletedAudiosCount: 0 });
    expect(deleteFile.mock.calls).toEqual([['/stored/current.mp4']]);
  });

  test('콘텐츠 보존: 이미지·영상·오디오의 jobId 만 끊고 작업 레코드 삭제', async () => {
    const counts = await deleteJobRecord(job(), { deleteContent: false });
    expect(counts).toEqual({ deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0 });
    expect(GeneratedImage.updateMany).toHaveBeenCalledWith({ userId: 'u1', jobId: 'job-1', _id: { $in: ['img-1'] } }, { $unset: { jobId: 1 } });
    expect(GeneratedVideo.updateMany).toHaveBeenCalledWith({ userId: 'u1', jobId: 'job-1', _id: { $in: ['vid-1'] } }, { $unset: { jobId: 1 } });
    expect(GeneratedAudio.updateMany).toHaveBeenCalledWith({ userId: 'u1', jobId: 'job-1', _id: { $in: ['aud-1'] } }, { $unset: { jobId: 1 } });
    expect(deleteFile).not.toHaveBeenCalled();
    expect(ImageGenerationJob.findByIdAndDelete).toHaveBeenCalledWith('job-1');
  });

  // 참조 기록 (#1422) — 입력의 id 로 미디어 문서를 직접 찾거나 고치지 않고 첨부 모듈에 맡긴다
  test('참조 이미지의 기록 거두기를 그 작업으로 맡긴다 — 결과물 · 작업 기록을 지우기 전에', async () => {
    const target = job();
    await deleteJobRecord(target, { deleteContent: true });
    expect(releaseReferenceImages).toHaveBeenCalledTimes(1);
    expect(releaseReferenceImages.mock.calls[0][0]).toBe(target);
    const released = releaseReferenceImages.mock.invocationCallOrder[0];
    expect(released).toBeLessThan(deleteFile.mock.invocationCallOrder[0]);
    expect(released).toBeLessThan(GeneratedImage.findOneAndDelete.mock.invocationCallOrder[0]);
    expect(released).toBeLessThan(ImageGenerationJob.findByIdAndDelete.mock.invocationCallOrder[0]);
  });

  test('참조 이미지가 없는 작업도 같은 길로 간다 (거둘 것이 없다는 판단도 그쪽이 한다)', async () => {
    await deleteJobRecord({ ...job(), inputData: {} }, { deleteContent: false });
    expect(releaseReferenceImages).toHaveBeenCalledTimes(1);
    expect(ImageGenerationJob.findByIdAndDelete).toHaveBeenCalledWith('job-1');
  });

  test.each([[true], [false]])('기록 거두기가 실패하면 멈춘다 (결과물 삭제=%s) — 파일 · 결과물 · 작업 기록을 지우지 않는다', async (deleteContent) => {
    releaseReferenceImages.mockRejectedValueOnce(new Error('db down'));
    await expect(deleteJobRecord(job(), { deleteContent })).rejects.toThrow('db down');
    expect(deleteFile).not.toHaveBeenCalled();
    for (const Model of [GeneratedImage, GeneratedVideo, GeneratedAudio]) {
      expect(Model.findOneAndDelete).not.toHaveBeenCalled();
      expect(Model.updateMany).not.toHaveBeenCalled();
    }
    expect(ImageGenerationJob.findByIdAndDelete).not.toHaveBeenCalled();
  });

  test('콘텐츠 동반 삭제: 파일 + 레코드 삭제, 종류별 카운트', async () => {
    const counts = await deleteJobRecord(job(), { deleteContent: true });
    expect(counts).toEqual({ deletedImagesCount: 1, deletedVideosCount: 1, deletedAudiosCount: 1 });
    expect(deleteFile).toHaveBeenCalledTimes(3);
    expect(GeneratedImage.findOneAndDelete).toHaveBeenCalledWith({ _id: 'img-1', userId: 'u1', jobId: 'job-1' });
    expect(GeneratedAudio.findOneAndDelete).toHaveBeenCalledWith({ _id: 'aud-1', userId: 'u1', jobId: 'job-1' });
    expect(GeneratedImage.updateMany).not.toHaveBeenCalled();
  });

  test('파일 삭제 실패해도 레코드는 지우고 카운트한다', async () => {
    deleteFile.mockRejectedValueOnce(new Error('ENOENT'));
    const counts = await deleteJobRecord(job(), { deleteContent: true });
    expect(counts.deletedImagesCount).toBe(1);
    expect(GeneratedImage.findOneAndDelete).toHaveBeenCalledWith({ _id: 'img-1', userId: 'u1', jobId: 'job-1' });
  });
});

describe('deleteFinishedJobRecords — 콘텐츠에 딸린 작업 기록은 끝난 것만 지운다 (#1336)', () => {
  const FINISHED = { $in: ['completed', 'failed', 'cancelled'] };
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    ImageGenerationJob.deleteMany.mockResolvedValue({ deletedCount: 0 });
    ImageGenerationJob.countDocuments.mockResolvedValue(0);
  });
  afterEach(() => console.log.mockRestore());

  const OWNER = { userId: 'u1' };

  test('삭제 쿼리에 "그 사용자의, 끝난 작업" 조건이 들어간다 — 대기 중 · 처리 중은 조건에 없다', async () => {
    ImageGenerationJob.deleteMany.mockResolvedValue({ deletedCount: 2 });
    await deleteFinishedJobRecords(['j1', 'j2'], OWNER);
    expect(ImageGenerationJob.deleteMany.mock.calls).toEqual([[{ _id: { $in: ['j1', 'j2'] }, userId: 'u1', status: FINISHED }]]);
    expect(FINISHED_STATUSES).toEqual(['completed', 'failed', 'cancelled']);
    expect(FINISHED_STATUSES).not.toContain('pending');
    expect(FINISHED_STATUSES).not.toContain('processing');
    expect(Object.isFrozen(FINISHED_STATUSES)).toBe(true);
  });

  test.each([[undefined], [{}], [{ userId: undefined }], [{ userId: null }], [{ userId: '' }]])('주인을 모르면(%j) 아무것도 지우지 않는다', async (owner) => {
    expect(await deleteFinishedJobRecords(['j1'], owner)).toEqual({ deleted: 0, kept: 0 });
    expect(ImageGenerationJob.deleteMany).not.toHaveBeenCalled();
  });

  test('전부 지워졌으면 남은 것을 세지 않는다', async () => {
    ImageGenerationJob.deleteMany.mockResolvedValue({ deletedCount: 2 });
    expect(await deleteFinishedJobRecords(['j1', 'j2'], OWNER)).toEqual({ deleted: 2, kept: 0 });
    expect(ImageGenerationJob.countDocuments).not.toHaveBeenCalled();
  });

  test('덜 지워졌으면 그 사용자의 아직 안 끝난 작업만 센다 — 이미 없던 기록 · 남의 작업은 세지 않는다', async () => {
    ImageGenerationJob.deleteMany.mockResolvedValue({ deletedCount: 1 });
    ImageGenerationJob.countDocuments.mockResolvedValue(1);
    expect(await deleteFinishedJobRecords(['j1', 'j2', 'j3'], OWNER)).toEqual({ deleted: 1, kept: 1 });
    expect(ImageGenerationJob.countDocuments).toHaveBeenCalledWith({ _id: { $in: ['j1', 'j2', 'j3'] }, userId: 'u1', status: { $nin: ['completed', 'failed', 'cancelled'] } });
  });

  test('같은 작업 id 가 여러 번 와도 한 번만 묻는다', async () => {
    ImageGenerationJob.deleteMany.mockResolvedValue({ deletedCount: 1 });
    await deleteFinishedJobRecords(['j1', 'j1', { toString: () => 'j1' }], OWNER);
    expect(ImageGenerationJob.deleteMany.mock.calls[0][0]._id.$in).toEqual(['j1']);
  });

  test.each([[[]], [undefined], [null], ['j1'], [{}], [[null, undefined, '', 0]]])('지울 작업 id 가 없으면(%j) DB 를 부르지 않는다', async (input) => {
    expect(await deleteFinishedJobRecords(input, OWNER)).toEqual({ deleted: 0, kept: 0 });
    expect(ImageGenerationJob.deleteMany).not.toHaveBeenCalled();
    expect(ImageGenerationJob.countDocuments).not.toHaveBeenCalled();
  });

  test('삭제가 던지면 그대로 던진다', async () => {
    ImageGenerationJob.deleteMany.mockRejectedValue(new Error('db down'));
    await expect(deleteFinishedJobRecords(['j1'], OWNER)).rejects.toThrow('db down');
  });

  test('남긴 작업 수를 세다 실패해도 던지지 않는다 — 0 으로 답한다', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    ImageGenerationJob.countDocuments.mockRejectedValue(new Error('db down'));
    expect(await deleteFinishedJobRecords(['j1'], OWNER)).toEqual({ deleted: 0, kept: 0 });
    err.mockRestore();
  });

  test('응답에 deletedCount 가 없어도 0 으로 읽고 남은 것을 센다', async () => {
    ImageGenerationJob.deleteMany.mockResolvedValue({});
    ImageGenerationJob.countDocuments.mockResolvedValue(1);
    expect(await deleteFinishedJobRecords(['j1'], OWNER)).toEqual({ deleted: 0, kept: 1 });
  });
});

describe('claimPendingForDeletion — 대기 중인 작업은 작업 기록에서 먼저 취소로 잡는다 (#1325, #1333)', () => {
  const populated = (doc) => { const c = {}; c.populate = () => c; c.then = (res, rej) => Promise.resolve(doc).then(res, rej); return c; };
  const pending = (over = {}) => ({ _id: 'job-1', status: 'pending', queueJobId: '42', resultImages: [], ...over });
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    ImageGenerationJob.transitionStatus.mockResolvedValue({ _id: 'job-1', status: 'cancelled' });
    cancelQueueJob.mockResolvedValue({ removed: true, state: 'waiting' });
  });
  afterEach(() => console.log.mockRestore());

  test('대기 중일 때만 취소로 바꾸는 조건부 갱신으로 잡는다', async () => {
    const job = pending();
    expect(await claimPendingForDeletion(job)).toEqual({ ok: true, job });
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledTimes(1);
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'cancelled', {}, { from: ['pending'] });
  });

  test('잡은 뒤에 중단 신호를 보내고 그 작업의 대기열 항목을 빼 본다', async () => {
    const order = [];
    ImageGenerationJob.transitionStatus.mockImplementationOnce(async () => { order.push('claim'); return { status: 'cancelled' }; });
    abortActiveJob.mockImplementationOnce(() => { order.push('abort'); return true; });
    cancelQueueJob.mockImplementationOnce(async () => { order.push('queue'); return { removed: true, state: 'waiting' }; });
    await claimPendingForDeletion(pending());
    expect(order).toEqual(['claim', 'abort', 'queue']);
    expect(abortActiveJob).toHaveBeenCalledWith('job-1');
    expect(cancelQueueJob).toHaveBeenCalledWith('42', { expectedJobId: 'job-1' });
  });

  test.each([
    ['빼기 실패 (워커가 막 가져감)', { removed: false, state: 'error' }],
    ['워커가 이미 가져감', { removed: false, state: 'active' }],
    ['대기열에 없음', { removed: false, state: null }],
    ['대기열에서 이미 끝남', { removed: false, state: 'completed' }],
    ['다른 작업의 번호', { removed: false, state: 'mismatch' }],
    ['처음 보는 상태', { removed: false, state: 'stuck' }],
    ['답이 비어 있음', {}],
  ])('잡았으면 대기열 결과(%s)와 무관하게 지울 수 있다 — 판정은 작업 기록이 한다', async (_n, result) => {
    cancelQueueJob.mockResolvedValueOnce(result);
    expect((await claimPendingForDeletion(pending())).ok).toBe(true);
  });

  test('잡았으면 대기열 호출이 던져도 지울 수 있다', async () => {
    cancelQueueJob.mockRejectedValueOnce(new Error('redis down'));
    expect((await claimPendingForDeletion(pending())).ok).toBe(true);
  });

  test('대기열이 답하지 않아도 정해진 시간 뒤에는 지울 수 있다 — 삭제가 멈추지 않는다', async () => {
    const { QUEUE_CLEANUP_TIMEOUT_MS } = require('../services/jobDeletionService');
    jest.useFakeTimers();
    try {
      cancelQueueJob.mockReturnValueOnce(new Promise(() => {}));
      let settled = null;
      claimPendingForDeletion(pending()).then((r) => { settled = r; });
      await jest.advanceTimersByTimeAsync(QUEUE_CLEANUP_TIMEOUT_MS - 1);
      expect(settled).toBeNull();
      await jest.advanceTimersByTimeAsync(2);
      expect(settled).toMatchObject({ ok: true });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('대기열이 바로 답하면 타이머가 남지 않는다', async () => {
    jest.useFakeTimers();
    try {
      await claimPendingForDeletion(pending());
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('대기열 번호가 없으면 대기열은 부르지 않는다. 잡기와 중단 신호는 그대로 한다', async () => {
    expect((await claimPendingForDeletion(pending({ queueJobId: undefined }))).ok).toBe(true);
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledTimes(1);
    expect(abortActiveJob).toHaveBeenCalledWith('job-1');
    expect(cancelQueueJob).not.toHaveBeenCalled();
  });

  test.each(['completed', 'failed', 'cancelled', 'processing'])('읽을 때 %s 인 작업은 잡지 않는다 — 상태 · 중단 신호 · 대기열을 건드리지 않는다', async (status) => {
    const job = pending({ status });
    expect(await claimPendingForDeletion(job)).toEqual({ ok: true, job });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(abortActiveJob).not.toHaveBeenCalled();
    expect(cancelQueueJob).not.toHaveBeenCalled();
  });

  describe('잡지 못했을 때 — 그 사이 상태가 바뀌었다', () => {
    beforeEach(() => ImageGenerationJob.transitionStatus.mockResolvedValue(null));

    test.each(['processing', 'pending'])('다시 읽으니 %s → 지우지 않는다. 중단 신호도 대기열도 건드리지 않는다', async (status) => {
      ImageGenerationJob.findById.mockReturnValue(populated(pending({ status })));
      expect(await claimPendingForDeletion(pending())).toEqual({ ok: false, status: 400, reason: 'Cannot delete job that is currently processing' });
      expect(abortActiveJob).not.toHaveBeenCalled();
      expect(cancelQueueJob).not.toHaveBeenCalled();
    });

    test.each(['completed', 'failed', 'cancelled'])('다시 읽으니 %s → 다시 읽은 기록으로 지운다 (결과 목록이 들어 있다)', async (status) => {
      const fresh = pending({ status, resultImages: [{ _id: 'img-9', path: '/app/uploads/generated/z.png' }] });
      ImageGenerationJob.findById.mockReturnValue(populated(fresh));
      const stale = pending();
      const result = await claimPendingForDeletion(stale);
      expect(result.ok).toBe(true);
      expect(result.job).toBe(fresh);
      expect(result.job).not.toBe(stale);
      expect(abortActiveJob).not.toHaveBeenCalled();
      expect(cancelQueueJob).not.toHaveBeenCalled();
    });

    test('다시 읽으니 없다 → 404', async () => {
      ImageGenerationJob.findById.mockReturnValue(populated(null));
      expect(await claimPendingForDeletion(pending())).toEqual({ ok: false, status: 404, reason: 'Job not found' });
    });

    test('다시 읽을 때 결과 세 종류를 모두 채운다', async () => {
      const calls = [];
      const chain = { populate: (f) => { calls.push(f); return chain; }, then: (res) => Promise.resolve(pending({ status: 'completed' })).then(res) };
      ImageGenerationJob.findById.mockReturnValue(chain);
      await claimPendingForDeletion(pending());
      expect(calls).toEqual(['resultImages', 'resultVideos', 'resultAudios']);
    });
  });

  test('잡기가 던지면 그대로 던진다 — 지워도 된다고 답하지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
    await expect(claimPendingForDeletion(pending())).rejects.toThrow('db down');
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test('잡은 뒤 지우다 실패해도 다시 지울 수 있다 — cancelled 작업은 잡기 없이 통과한다', async () => {
    const job = pending({ status: 'cancelled' });
    expect(await claimPendingForDeletion(job)).toEqual({ ok: true, job });
  });
});

describe('cancelActiveJobsOf — 한 사용자의 진행 중인 작업을 모두 멈춘다 (#1316)', () => {
  const active = (rows) => ImageGenerationJob.find.mockReturnValue({ select: () => ({ lean: async () => rows }) });
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ImageGenerationJob.transitionStatus.mockResolvedValue({ status: 'cancelled' });
    cancelQueueJob.mockResolvedValue({ removed: true, state: 'waiting' });
  });
  afterEach(() => { console.log.mockRestore(); console.error.mockRestore(); });

  test('그 사용자의 대기 중 · 처리 중인 작업만 찾는다', async () => {
    active([]);
    await cancelActiveJobsOf('u1');
    expect(ImageGenerationJob.find.mock.calls).toEqual([[{ userId: 'u1', status: { $in: ['pending', 'processing'] } }]]);
  });

  test('작업마다 취소로 바꾸고, 중단 신호를 보내고, 자기 대기열 항목을 뺀다', async () => {
    active([{ _id: 'j1', queueJobId: 'q1' }, { _id: 'j2', queueJobId: 'q2' }]);
    expect(await cancelActiveJobsOf('u1')).toEqual({ found: 2, cancelled: 2, failed: 0 });
    expect(ImageGenerationJob.transitionStatus.mock.calls).toEqual([['j1', 'cancelled'], ['j2', 'cancelled']]);
    expect(abortActiveJob.mock.calls).toEqual([['j1'], ['j2']]);
    expect(cancelQueueJob.mock.calls).toEqual([['q1', { expectedJobId: 'j1' }], ['q2', { expectedJobId: 'j2' }]]);
  });

  test('그 사이 끝난 작업(전이 거절)은 중단 신호도 대기열도 건드리지 않는다', async () => {
    active([{ _id: 'j1', queueJobId: 'q1' }, { _id: 'j2', queueJobId: 'q2' }]);
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    expect(await cancelActiveJobsOf('u1')).toEqual({ found: 2, cancelled: 1, failed: 0 });
    expect(abortActiveJob.mock.calls).toEqual([['j2']]);
    expect(cancelQueueJob.mock.calls).toEqual([['q2', { expectedJobId: 'j2' }]]);
  });

  test('하나가 실패해도 나머지는 계속한다', async () => {
    active([{ _id: 'j1', queueJobId: 'q1' }, { _id: 'j2', queueJobId: 'q2' }, { _id: 'j3', queueJobId: 'q3' }]);
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db blip'));
    cancelQueueJob.mockRejectedValueOnce(new Error('redis down'));   // 대기열 호출 하나가 실패 — 취소 자체는 이미 됐다
    expect(await cancelActiveJobsOf('u1')).toEqual({ found: 3, cancelled: 2, failed: 1 });
    expect(abortActiveJob.mock.calls).toEqual([['j2'], ['j3']]);
  });

  test('대기열 번호가 없는 작업은 대기열을 부르지 않는다', async () => {
    active([{ _id: 'j1' }]);
    await cancelActiveJobsOf('u1');
    expect(cancelQueueJob).not.toHaveBeenCalled();
    expect(abortActiveJob).toHaveBeenCalledWith('j1');
  });

  test('진행 중인 작업이 없으면 아무것도 바꾸지 않고, 0건이었다고 기록에 남긴다', async () => {
    active([]);
    expect(await cancelActiveJobsOf('u1')).toEqual({ found: 0, cancelled: 0, failed: 0 });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/0건/);
  });

  test.each([undefined, null, ''])('사용자가 %p 면 조회조차 하지 않는다 — 조건이 비어 모두의 작업이 대상이 되지 않게', async (userId) => {
    expect(await cancelActiveJobsOf(userId)).toEqual({ found: 0, cancelled: 0, failed: 0 });
    expect(ImageGenerationJob.find).not.toHaveBeenCalled();
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });

  test('조회가 던지면 그대로 던진다', async () => {
    ImageGenerationJob.find.mockImplementation(() => { throw new Error('db down'); });
    await expect(cancelActiveJobsOf('u1')).rejects.toThrow('db down');
  });

  test('대기열이 전혀 답하지 않아도, 모든 작업의 취소와 중단 신호는 먼저 끝난다', async () => {
    jest.useFakeTimers();
    try {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      active([{ _id: 'j1', queueJobId: 'q1' }, { _id: 'j2', queueJobId: 'q2' }, { _id: 'j3', queueJobId: 'q3' }]);
      cancelQueueJob.mockReturnValue(new Promise(() => {}));   // 셋 다 답이 없다
      let done = null;
      cancelActiveJobsOf('u1').then((r) => { done = r; });
      await jest.advanceTimersByTimeAsync(1);
      // 대기열을 기다리는 중인데도 세 작업 모두 이미 취소됐고 중단 신호가 나갔다
      expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledTimes(3);
      expect(abortActiveJob.mock.calls).toEqual([['j1'], ['j2'], ['j3']]);
      expect(done).toBeNull();
      // 작업 수와 무관하게 전체가 한 번의 시간 상한 안에 끝난다 (작업마다 기다리지 않는다)
      await jest.advanceTimersByTimeAsync(QUEUE_CLEANUP_TIMEOUT_MS + 10);
      expect(done).toEqual({ found: 3, cancelled: 3, failed: 0 });
      expect(jest.getTimerCount()).toBe(0);
      console.warn.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  test('취소와 중단 신호가 전부 끝난 뒤에 대기열을 부른다', async () => {
    const order = [];
    active([{ _id: 'j1', queueJobId: 'q1' }, { _id: 'j2', queueJobId: 'q2' }]);
    ImageGenerationJob.transitionStatus.mockImplementation(async (id) => { order.push(`cancel:${id}`); return { status: 'cancelled' }; });
    cancelQueueJob.mockImplementation(async (q) => { order.push(`queue:${q}`); return { removed: true, state: 'waiting' }; });
    await cancelActiveJobsOf('u1');
    expect(order).toEqual(['cancel:j1', 'cancel:j2', 'queue:q1', 'queue:q2']);
  });
});

describe('작업 기록을 지우는 곳 (#1336)', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'tests' ? [] : walk(p);
    return p.endsWith('.js') ? [p] : [];
  });

  test('작업 기록을 직접 지우는 코드는 jobDeletionService 에만 있다 — 다른 곳은 그 함수를 거친다', () => {
    const offenders = walk(root)
      .filter((f) => /ImageGenerationJob\.(deleteMany|deleteOne|findByIdAndDelete|findOneAndDelete)\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f));
    // 계정 삭제는 그 사용자의 작업을 통째로 지운다 (진행 중인 것은 먼저 취소한다, #1316) — 그 한 곳만 더 허용한다
    expect(offenders.sort()).toEqual([path.join('services', 'jobDeletionService.js'), path.join('services', 'userDeletionService.js')]);
  });

  test('콘텐츠 삭제 라우트는 끝난 작업만 지우는 함수를 쓴다', () => {
    const src = fs.readFileSync(path.join(root, 'routes', 'images.js'), 'utf8');
    expect(src.match(/deleteFinishedJobRecords\(/g)).toHaveLength(5);   // 선택 삭제 · 조건 삭제 + 이미지 · 영상 · 오디오 단건
    // 다섯 곳 모두 콘텐츠 주인을 넘긴다
    expect(src.split('\n').filter((line) => /deleteFinishedJobRecords\(.*\{ userId/.test(line))).toHaveLength(5);
  });
});
