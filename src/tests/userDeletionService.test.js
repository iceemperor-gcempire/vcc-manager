/**
 * #660 User 삭제 cascade — 개인 콘텐츠 모델 누락 방지
 */
// userDeletionService 가 구조분해로 가져가므로 모듈 자체를 대체해야 가로챌 수 있다
jest.mock('../services/mediaFileCleanup', () => ({
  deleteMediaFilesFor: jest.fn().mockResolvedValue({ deleted: 0, absent: 0, byCollection: [] }),
  MEDIA_FILE_MODEL_NAMES: [],
}));

// 진행 중인 작업 취소 (#1316) — 실제 구현은 jobDeletionService 테스트가 본다
jest.mock('../services/jobDeletionService', () => ({ cancelActiveJobsOf: jest.fn().mockResolvedValue({ found: 0, cancelled: 0, failed: 0 }) }));

// #924 가드가 공용 프로젝트 소유 여부를 조회한다 — 이 테스트는 소유하지 않은 경우
jest.mock('../models/Project', () => ({ find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) }));

const svc = require('../services/userDeletionService');
const User = require('../models/User');
const mediaFileCleanup = require('../services/mediaFileCleanup');
const { cancelActiveJobsOf } = require('../services/jobDeletionService');

beforeEach(() => { mediaFileCleanup.deleteMediaFilesFor.mockClear(); cancelActiveJobsOf.mockClear(); cancelActiveJobsOf.mockResolvedValue({ found: 0, cancelled: 0, failed: 0 }); });

describe('#660 userDeletionService', () => {
  test('USER_CONTENT_MODELS 가 개인 콘텐츠/작업 모델을 전부 포함 (누락 회귀 방지)', () => {
    const names = svc.USER_CONTENT_MODELS.map((M) => M.modelName).sort();
    expect(names).toEqual([
      'ApiKey',
      'ConversationJob',
      'GeneratedAudio',
      'GeneratedImage',
      'GeneratedText',
      'GeneratedVideo',
      'ImageGenerationJob',
      'PipelineRun',
      'SequenceRun',
      'UploadedAudio',
      'UploadedImage',
      'UploadedText',
      'UploadedVideo',
    ]);
  });

  test('deleteUserAndContent 가 모든 콘텐츠 모델 deleteMany({userId}) + User 삭제 호출', async () => {
    const spies = svc.USER_CONTENT_MODELS.map((M) => jest.spyOn(M, 'deleteMany').mockResolvedValue({ deletedCount: 0 }));
    const userSpy = jest.spyOn(User, 'findByIdAndDelete').mockResolvedValue({});

    await svc.deleteUserAndContent('uid-123');

    for (const s of spies) expect(s).toHaveBeenCalledWith({ userId: 'uid-123' });
    expect(userSpy).toHaveBeenCalledWith('uid-123');

    spies.forEach((s) => s.mockRestore());
    userSpy.mockRestore();
  });

  // #806 — 예전에는 deleteMany 만 호출해 디스크 파일이 남았다. 계정을 지워도 그 사람이
  // 만든 이미지·영상·오디오가 남는 건 용량 문제이자 탈퇴 처리의 불완전함이다.
  test('디스크 파일을 문서보다 먼저 지운다', async () => {
    const order = [];
    mediaFileCleanup.deleteMediaFilesFor.mockImplementation(async () => {
      order.push('files');
      return { deleted: 0, absent: 0, byCollection: [] };
    });
    const spies = svc.USER_CONTENT_MODELS.map((M) =>
      jest.spyOn(M, 'deleteMany').mockImplementation(async () => {
        order.push('docs');
        return { deletedCount: 0 };
      })
    );
    const userSpy = jest.spyOn(User, 'findByIdAndDelete').mockImplementation(async () => {
      order.push('user');
      return {};
    });

    await svc.deleteUserAndContent('uid-123');

    expect(mediaFileCleanup.deleteMediaFilesFor).toHaveBeenCalledWith({ userId: 'uid-123' });
    // 순서가 뒤집히면 문서를 잃은 시점에 경로를 알 수 없어 파일이 영구 고아가 된다
    expect(order[0]).toBe('files');
    expect(order[order.length - 1]).toBe('user');

    spies.forEach((s) => s.mockRestore());
    userSpy.mockRestore();
  });
});

describe('계정 삭제 전에 진행 중인 작업을 멈춘다 (#1316)', () => {
  const Project = require('../models/Project');
  const stub = () => {
    const order = [];
    cancelActiveJobsOf.mockImplementation(async () => { order.push('cancel'); return { found: 2, cancelled: 2, failed: 0 }; });
    mediaFileCleanup.deleteMediaFilesFor.mockImplementation(async () => { order.push('files'); return { deleted: 0, absent: 0, byCollection: [] }; });
    const spies = svc.USER_CONTENT_MODELS.map((M) => jest.spyOn(M, 'deleteMany').mockImplementation(async () => { order.push('docs'); return { deletedCount: 0 }; }));
    const userSpy = jest.spyOn(User, 'findByIdAndDelete').mockImplementation(async () => { order.push('user'); return {}; });
    return { order, restore: () => { spies.forEach((x) => x.mockRestore()); userSpy.mockRestore(); } };
  };

  test('취소 → 파일 → 문서 → 계정 순서다', async () => {
    const { order, restore } = stub();
    await svc.deleteUserAndContent('uid-1');
    expect(order[0]).toBe('cancel');
    expect(order.indexOf('files')).toBeLessThan(order.indexOf('docs'));
    expect(order.at(-1)).toBe('user');
    expect(cancelActiveJobsOf).toHaveBeenCalledTimes(1);
    expect(cancelActiveJobsOf).toHaveBeenCalledWith('uid-1');
    restore();
  });

  test('공용 프로젝트 소유자라 삭제가 거절되면 작업도 취소하지 않는다 — 거절은 아무것도 바꾸지 않는다', async () => {
    const { order, restore } = stub();
    Project.find.mockReturnValueOnce({ select: () => ({ lean: async () => [{ name: '공용' }] }) });
    await expect(svc.deleteUserAndContent('uid-1')).rejects.toMatchObject({ status: 409 });
    expect(cancelActiveJobsOf).not.toHaveBeenCalled();
    expect(order).toEqual([]);
    restore();
  });

  test('취소가 던지면 아무것도 지우지 않는다 — 돌고 있는 작업을 둔 채 기록만 지우지 않는다', async () => {
    const { order, restore } = stub();
    cancelActiveJobsOf.mockRejectedValueOnce(new Error('db down'));
    await expect(svc.deleteUserAndContent('uid-1')).rejects.toThrow('db down');
    expect(order).toEqual([]);
    restore();
  });

  test('일부 취소가 실패했다고 답해도 삭제는 끝낸다 (워커의 저장 전 확인이 지워진 작업의 결과를 버린다)', async () => {
    const { order, restore } = stub();
    cancelActiveJobsOf.mockImplementationOnce(async () => { order.push('cancel'); return { found: 3, cancelled: 2, failed: 1 }; });
    await svc.deleteUserAndContent('uid-1');
    expect(order.at(-1)).toBe('user');
    restore();
  });
});
