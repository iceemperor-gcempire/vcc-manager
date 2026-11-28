/**
 * jobDeletionService (#902) — 단건/선택 삭제가 공유하는 규칙.
 * 모델·파일 삭제를 mock 해 "무엇을 지우고 무엇을 끊는지" 만 본다.
 */
jest.mock('../models/UploadedImage', () => ({ findByIdAndUpdate: jest.fn().mockResolvedValue(null), findById: jest.fn().mockResolvedValue(null) }));
jest.mock('../models/GeneratedImage', () => ({ findByIdAndDelete: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/GeneratedVideo', () => ({ findByIdAndDelete: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/GeneratedAudio', () => ({ findByIdAndDelete: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/ImageGenerationJob', () => ({ findByIdAndDelete: jest.fn().mockResolvedValue(null) }));
jest.mock('../utils/fileUpload', () => ({ deleteFile: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/queueService', () => ({ cancelQueueJob: jest.fn().mockResolvedValue({ removed: true, state: 'waiting' }) }));

const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const UploadedImage = require('../models/UploadedImage');
const { deleteFile } = require('../utils/fileUpload');
const { deleteJobRecord, checkDeletable, dequeueIfPending } = require('../services/jobDeletionService');
const { cancelQueueJob } = require('../services/queueService');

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

  test('콘텐츠 보존: 이미지·영상·오디오의 jobId 만 끊고 작업 레코드 삭제', async () => {
    const counts = await deleteJobRecord(job(), { deleteContent: false });
    expect(counts).toEqual({ deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0 });
    expect(GeneratedImage.updateMany).toHaveBeenCalledWith({ _id: { $in: ['img-1'] } }, { $unset: { jobId: 1 } });
    expect(GeneratedVideo.updateMany).toHaveBeenCalledWith({ _id: { $in: ['vid-1'] } }, { $unset: { jobId: 1 } });
    expect(GeneratedAudio.updateMany).toHaveBeenCalledWith({ _id: { $in: ['aud-1'] } }, { $unset: { jobId: 1 } });
    expect(deleteFile).not.toHaveBeenCalled();
    expect(ImageGenerationJob.findByIdAndDelete).toHaveBeenCalledWith('job-1');
    expect(UploadedImage.findByIdAndUpdate).toHaveBeenCalledWith('ref-1', { $pull: { referencedBy: { jobId: 'job-1' } } });
  });

  test('콘텐츠 동반 삭제: 파일 + 레코드 삭제, 종류별 카운트', async () => {
    const counts = await deleteJobRecord(job(), { deleteContent: true });
    expect(counts).toEqual({ deletedImagesCount: 1, deletedVideosCount: 1, deletedAudiosCount: 1 });
    expect(deleteFile).toHaveBeenCalledTimes(3);
    expect(GeneratedImage.findByIdAndDelete).toHaveBeenCalledWith('img-1');
    expect(GeneratedAudio.findByIdAndDelete).toHaveBeenCalledWith('aud-1');
    expect(GeneratedImage.updateMany).not.toHaveBeenCalled();
  });

  test('파일 삭제 실패해도 레코드는 지우고 카운트한다', async () => {
    deleteFile.mockRejectedValueOnce(new Error('ENOENT'));
    const counts = await deleteJobRecord(job(), { deleteContent: true });
    expect(counts.deletedImagesCount).toBe(1);
    expect(GeneratedImage.findByIdAndDelete).toHaveBeenCalledWith('img-1');
  });
});

describe('dequeueIfPending — 대기 중인 작업은 지우기 전에 대기열에서 뺀다 (#1325)', () => {
  beforeEach(() => { jest.clearAllMocks(); jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => console.log.mockRestore());
  const pending = (over = {}) => ({ _id: 'job-1', status: 'pending', queueJobId: '42', ...over });

  test('pending 이면 그 작업의 대기열 항목을 뺀다', async () => {
    expect(await dequeueIfPending(pending())).toEqual({ ok: true });
    expect(cancelQueueJob).toHaveBeenCalledWith('42', { expectedJobId: 'job-1' });
  });

  test.each(['completed', 'failed', 'cancelled', 'processing'])('%s 작업은 대기열을 건드리지 않는다', async (status) => {
    expect(await dequeueIfPending(pending({ status }))).toEqual({ ok: true });
    expect(cancelQueueJob).not.toHaveBeenCalled();
  });

  test('대기열 번호가 없는 pending 작업은 그대로 지울 수 있다', async () => {
    expect(await dequeueIfPending(pending({ queueJobId: undefined }))).toEqual({ ok: true });
    expect(cancelQueueJob).not.toHaveBeenCalled();
  });

  test('워커가 이미 가져갔으면(active) 지우지 않는다 — 처리 중으로 본다', async () => {
    cancelQueueJob.mockResolvedValueOnce({ removed: false, state: 'active' });
    expect(await dequeueIfPending(pending())).toEqual({ ok: false, status: 400, reason: 'Cannot delete job that is currently processing' });
  });

  const NOW = 10_000_000;
  const OLD = NOW - 60 * 1000;   // 유예(60초)만큼 지남
  test.each([
    ['대기열에 없음을 확인했다', { removed: false, state: null }],
    ['대기열 번호가 다른 작업의 것이다 (복원 뒤)', { removed: false, state: 'mismatch' }],
    ['대기열에서 끝난 지 한참 됐다', { removed: false, state: 'completed', finishedOn: OLD }],
    ['대기열에서 실패한 지 한참 됐다', { removed: false, state: 'failed', finishedOn: OLD - 5000 }],
  ])('%s → 대기열은 그대로 두고 기록은 지울 수 있다', async (_n, result) => {
    cancelQueueJob.mockResolvedValueOnce(result);
    expect(await dequeueIfPending(pending(), { now: NOW })).toEqual({ ok: true });
  });

  test.each([
    ['방금 끝났다', { removed: false, state: 'completed', finishedOn: NOW - 1 }],
    ['유예 직전에 끝났다', { removed: false, state: 'completed', finishedOn: OLD + 1 }],
    ['방금 실패했다', { removed: false, state: 'failed', finishedOn: NOW - 500 }],
    ['끝났다는데 끝난 시각이 없다', { removed: false, state: 'completed' }],
    ['끝난 시각이 null 이다', { removed: false, state: 'failed', finishedOn: null }],
    ['끝난 시각이 0 이다', { removed: false, state: 'completed', finishedOn: 0 }],
    ['끝난 시각이 숫자가 아니다', { removed: false, state: 'completed', finishedOn: '1' }],
    ['끝난 시각이 미래다', { removed: false, state: 'completed', finishedOn: NOW + 5000 }],
  ])('%s → 지우지 않는다 (결과를 작업 기록에 쓰는 중일 수 있다)', async (_n, result) => {
    cancelQueueJob.mockResolvedValueOnce(result);
    expect(await dequeueIfPending(pending(), { now: NOW })).toMatchObject({ ok: false, status: 409 });
  });

  test.each([
    ['대기열이 준비되지 않아 확인하지 못했다', { removed: false, state: 'unavailable' }],
    ['대기열 상태 값이 아예 없다', { removed: false }],
    ['답이 비어 있다', {}],
    ['removed 가 참 비슷한 값이지만 true 가 아니다', { removed: 'yes', state: 'waiting' }],
  ])('%s → 지우지 않는다 (없다고 확인한 것이 아니다)', async (_n, result) => {
    cancelQueueJob.mockResolvedValueOnce(result);
    expect((await dequeueIfPending(pending())).ok).toBe(false);
  });

  // #1333 — 대기 중으로 읽은 직후 워커가 가져가 잠그면 Bull 은 빼지 않고 실패시킨다 (state: 'error')
  test('빼기가 실패했으면(error) 지우지 않는다 — 워커가 막 가져갔을 수 있다', async () => {
    cancelQueueJob.mockResolvedValueOnce({ removed: false, state: 'error' });
    const result = await dequeueIfPending(pending());
    expect(result.ok).toBe(false);
    expect(result.status).toBe(409);
    expect(result.reason).toMatch(/could not be removed from the queue/);
  });

  test.each(['waiting', 'delayed', 'paused', 'stuck', 'unknown', 'ACTIVE', '', 0, true, {}])(
    '뺐다는 확인 없이 대기열 상태가 %p 면 지우지 않는다 — 안전하다고 확인된 상태만 통과',
    async (state) => {
      cancelQueueJob.mockResolvedValueOnce({ removed: false, state });
      expect((await dequeueIfPending(pending())).ok).toBe(false);
    }
  );

  test('뺐으면(removed) 상태 값이 무엇이든 지울 수 있다', async () => {
    for (const state of ['waiting', 'delayed', 'paused']) {
      cancelQueueJob.mockResolvedValueOnce({ removed: true, state });
      expect(await dequeueIfPending(pending())).toEqual({ ok: true });
    }
  });

  test('대기열 확인이 던지면 그대로 던진다 — 지워도 된다고 답하지 않는다', async () => {
    cancelQueueJob.mockRejectedValueOnce(new Error('redis down'));
    await expect(dequeueIfPending(pending())).rejects.toThrow('redis down');
  });
});
