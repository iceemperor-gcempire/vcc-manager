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
      'HistoryEntry',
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

  test.each([
    ['지우지 못한 파일이 없으면 0', { deleted: 3, absent: 1, failed: 0, byCollection: [] }, 0, false],
    ['지우지 못한 파일이 있으면 그 수 — 삭제는 끝까지 하고 로그에 남긴다', { deleted: 3, absent: 1, failed: 2, byCollection: [] }, 2, true],
    ['파일 정리가 수를 돌려주지 않으면 0', {}, 0, false],
  ])('지우지 못해 남은 파일의 수를 돌려준다 (#1460) — %s', async (_name, files, expected, logged) => {
    mediaFileCleanup.deleteMediaFilesFor.mockResolvedValueOnce(files);
    const spies = svc.USER_CONTENT_MODELS.map((M) => jest.spyOn(M, 'deleteMany').mockResolvedValue({ deletedCount: 0 }));
    const userSpy = jest.spyOn(User, 'findByIdAndDelete').mockResolvedValue({});
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(svc.deleteUserAndContent('uid-123')).resolves.toEqual({ filesNotDeleted: expected });

    expect(userSpy).toHaveBeenCalledWith('uid-123');
    for (const s of spies) expect(s).toHaveBeenCalledWith({ userId: 'uid-123' });
    expect(errors.mock.calls.some(([line]) => String(line).includes('지우지 못했다'))).toBe(logged);
    if (logged) expect(errors.mock.calls.map(([line]) => line).join('\n')).toContain(`미디어 파일 ${expected}개`);

    spies.forEach((s) => s.mockRestore());
    userSpy.mockRestore();
    errors.mockRestore();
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
    // 계정은 콘텐츠 문서를 모두 지운 뒤에 지운다. 그 뒤의 'docs' 하나는 그 사이 들어온 작업을 훑는 것이다 (#1316)
    const userAt = order.indexOf('user');
    expect(order.slice(0, userAt).filter((x) => x === 'docs')).toHaveLength(svc.USER_CONTENT_MODELS.length);
    expect(order.slice(userAt + 1)).toEqual(['docs']);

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
    expect(order.indexOf('docs')).toBeLessThan(order.indexOf('user'));
    // 지우기 전에 한 번, 계정이 사라진 뒤에 한 번 더 (그 사이 들어온 작업)
    expect(cancelActiveJobsOf.mock.calls).toEqual([['uid-1'], ['uid-1']]);
    expect(order.filter((x) => x === 'cancel')).toHaveLength(2);
    expect(order.lastIndexOf('cancel')).toBeGreaterThan(order.indexOf('user'));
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
    expect(order).toContain('user');
    restore();
  });

  test('계정이 사라진 뒤 그 사이 들어온 작업을 한 번 더 취소하고 기록을 지운다', async () => {
    const { order, restore } = stub();
    require('../services/historyService').idsOf.mockResolvedValueOnce(['late-1']);
    const ImageGenerationJob = require('../models/ImageGenerationJob');
    await svc.deleteUserAndContent('uid-1');
    const after = order.slice(order.indexOf('user') + 1);
    expect(after).toEqual(['cancel', 'docs']);
    expect(ImageGenerationJob.deleteMany).toHaveBeenLastCalledWith({ userId: 'uid-1' });
    // 방금 지운 작업의 히스토리 줄만 거둔다 (#1348) — 주인의 줄을 통째로 다시 지우지 않는다
    expect(require('../services/historyService').forget).toHaveBeenLastCalledWith('ImageGenerationJob', ['late-1']);
    expect(require('../models/HistoryEntry').deleteMany).toHaveBeenCalledTimes(1);
    restore();
  });

  test('히스토리 줄은 원본을 다 지운 뒤, 계정을 지우기 전에 지운다 (#1348)', async () => {
    const HistoryEntry = require('../models/HistoryEntry');
    const order = [];
    const spies = svc.USER_CONTENT_MODELS.map((M) => jest.spyOn(M, 'deleteMany').mockImplementation(async () => { order.push(M === HistoryEntry ? 'history' : 'docs'); return { deletedCount: 0 }; }));
    const userSpy = jest.spyOn(User, 'findByIdAndDelete').mockImplementation(async () => { order.push('user'); return {}; });
    await svc.deleteUserAndContent('uid-1');
    const historyAt = order.indexOf('history');
    expect(order.slice(0, historyAt).filter((x) => x === 'docs')).toHaveLength(svc.USER_CONTENT_MODELS.length - 1);
    expect(order[historyAt + 1]).toBe('user');
    expect(HistoryEntry.deleteMany).toHaveBeenCalledWith({ userId: 'uid-1' });
    spies.forEach((x) => x.mockRestore()); userSpy.mockRestore();
  });

  test('원본 삭제가 하나라도 실패하면 히스토리 줄과 계정을 지우지 않는다 — 살아 있는 원본의 줄만 사라지지 않는다 (#1348)', async () => {
    const HistoryEntry = require('../models/HistoryEntry');
    const ConversationJob = require('../models/ConversationJob');
    const spies = svc.USER_CONTENT_MODELS.map((M) => jest.spyOn(M, 'deleteMany').mockImplementation(async () => {
      if (M === ConversationJob) throw new Error('db down');
      return { deletedCount: 0 };
    }));
    const userSpy = jest.spyOn(User, 'findByIdAndDelete').mockResolvedValue({});
    await expect(svc.deleteUserAndContent('uid-1')).rejects.toThrow('db down');
    expect(HistoryEntry.deleteMany).not.toHaveBeenCalled();
    expect(userSpy).not.toHaveBeenCalled();
    spies.forEach((x) => x.mockRestore()); userSpy.mockRestore();
  });

  test('마지막 훑기가 실패해도 계정 삭제는 성공으로 끝난다', async () => {
    const { order, restore } = stub();
    cancelActiveJobsOf.mockImplementationOnce(async () => { order.push('cancel'); return { found: 0, cancelled: 0, failed: 0 }; })
      .mockRejectedValueOnce(new Error('db down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(svc.deleteUserAndContent('uid-1')).resolves.toEqual({ filesNotDeleted: 0 });
    console.error.mockRestore();
    expect(order).toContain('user');
    restore();
  });
});

describe('계정 삭제 라우트 둘이 지우지 못한 파일의 수를 응답에 싣는다 (#1460, 소스 검사)', () => {
  const fs = require('fs');
  const path = require('path');
  const source = (name) => fs.readFileSync(path.join(__dirname, '..', 'routes', name), 'utf8');

  test.each([
    ['본인 탈퇴 (routes/users.js)', 'users.js', "const { filesNotDeleted } = await deleteUserAndContent(req.user._id);", "res.json({ message: 'Account deleted successfully', filesNotDeleted });"],
    ['관리자의 사용자 삭제 (routes/admin.js)', 'admin.js', "const { filesNotDeleted } = await deleteUserAndContent(userId);", "res.json({ message: 'User deleted successfully', filesNotDeleted });"],
  ])('%s', (_name, file, call, response) => {
    const text = source(file);
    expect(text.split(call)).toHaveLength(2);
    expect(text.split(response)).toHaveLength(2);
    expect(text.match(/deleteUserAndContent\(/g)).toHaveLength(1);
  });
});

