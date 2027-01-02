/**
 * 무음 영상 + "소리도 참조" 가드 (#859)
 *
 * 계약: audioOfVideoField 가 선언된 boolean 필드가 켜져 있고, 그 video 필드의 첨부물에
 * 오디오 트랙이 없으면 사용자용 사유를 돌려준다. 판정 불가(미상)는 허용 — 막을 근거가 없다.
 *
 * 영상 문서는 이 요청이 쓸 수 있는 소유자의 것일 때만 읽는다 (#1422) — 소유 확인 · 대기열과 같은 범위를 받아 같은 조회로 찾는다.
 */
jest.mock('../utils/videoUpload', () => ({
  probeVideoMetadata: jest.fn(),
}));

const fs = require('fs');
const UploadedVideo = require('../models/UploadedVideo');
const GeneratedVideo = require('../models/GeneratedVideo');
const { probeVideoMetadata } = require('../utils/videoUpload');
const { ANY_OWNER } = require('../services/attachmentOwnership');
const { videoHasAudioTrack, findSilentVideoViolation } = require('../services/videoAudioGuard');

const ME = 'a1'.repeat(12);
const SOMEONE = 'b2'.repeat(12);
const V1 = '1'.repeat(24);
const V2 = '2'.repeat(24);
const G1 = '3'.repeat(24);

const WB = {
  additionalInputFields: [
    { name: 'ref_video_1', label: '참조 영상 1 (선택)', type: 'video' },
    { name: 'use_video_audio_1', label: '참조 영상 1의 소리도 참조', type: 'boolean', audioOfVideoField: 'ref_video_1' },
    { name: 'prompt_style', label: '스타일', type: 'select' },
  ],
};

// 실제 모델로 만든 문서(저장하지 않는다)를 조회 결과로 준다. 조회 조건의 소유자 범위를 실제로 따진다 —
// 범위 밖이면 문서가 없는 것이다
const videoDoc = (Model, { _id, userId = ME, metadata = {}, path = '/x.mp4' }) =>
  new Model({ _id, userId, filename: 'x.mp4', originalName: 'x.mp4', mimeType: 'video/mp4', size: 1, path, url: '/uploads/videos/x.mp4', metadata });

const scoped = (doc) => async (query) => {
  if (!doc || String(doc._id) !== String(query._id)) return null;
  if (query.userId && !query.userId.$in.includes(String(doc.userId))) return null;
  return doc;
};

let uploadedFind;
let generatedFind;
const haveUploaded = (fields) => { const doc = videoDoc(UploadedVideo, fields); uploadedFind.mockImplementation(scoped(doc)); return doc; };
const haveGenerated = (fields) => { const doc = videoDoc(GeneratedVideo, fields); generatedFind.mockImplementation(scoped(doc)); return doc; };

beforeEach(() => {
  probeVideoMetadata.mockReset();   // jest.mock factory 의 fn 은 restoreAllMocks 대상이 아니다
  uploadedFind = jest.spyOn(UploadedVideo, 'findOne').mockResolvedValue(null);
  generatedFind = jest.spyOn(GeneratedVideo, 'findOne').mockResolvedValue(null);
  // 소유를 가리지 않는 조회는 이 검사에 없어야 한다 — 불리면 테스트가 알아챈다
  jest.spyOn(UploadedVideo, 'findById');
  jest.spyOn(GeneratedVideo, 'findById');
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  expect(UploadedVideo.findById).not.toHaveBeenCalled();
  expect(GeneratedVideo.findById).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});

describe('#859 videoHasAudioTrack', () => {
  test('metadata.hasAudio 가 있으면 probe 없이 그 값을 쓴다', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    expect(await videoHasAudioTrack(V1, [ME])).toBe(false);
    expect(probeVideoMetadata).not.toHaveBeenCalled();
  });

  test('문서가 없으면 미상(null)', async () => {
    expect(await videoHasAudioTrack(V1, [ME])).toBeNull();
  });

  test('구 레코드(hasAudio 없음)는 파일을 probe 하고 결과를 backfill 한다 — 찾은 그 문서의 모델에', async () => {
    haveUploaded({ _id: V2, metadata: {}, path: '/old.mp4' });
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    probeVideoMetadata.mockResolvedValue({ hasAudio: false });
    const update = jest.spyOn(UploadedVideo, 'updateOne').mockResolvedValue({});
    const otherUpdate = jest.spyOn(GeneratedVideo, 'updateOne').mockResolvedValue({});

    expect(await videoHasAudioTrack(V2, [ME])).toBe(false);
    expect(probeVideoMetadata).toHaveBeenCalledWith('/old.mp4');
    expect(update).toHaveBeenCalledTimes(1);
    expect(String(update.mock.calls[0][0]._id)).toBe(V2);
    expect(update.mock.calls[0][1]).toEqual({ $set: { 'metadata.hasAudio': false } });
    expect(otherUpdate).not.toHaveBeenCalled();
  });

  test('생성물의 backfill 은 생성물 모델에 쓴다', async () => {
    haveGenerated({ _id: G1, metadata: {}, path: '/gen-old.mp4' });
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    probeVideoMetadata.mockResolvedValue({ hasAudio: true });
    const update = jest.spyOn(GeneratedVideo, 'updateOne').mockResolvedValue({});
    const otherUpdate = jest.spyOn(UploadedVideo, 'updateOne').mockResolvedValue({});

    expect(await videoHasAudioTrack(G1, [ME])).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    expect(otherUpdate).not.toHaveBeenCalled();
  });

  test('파일이 사라졌으면 미상(null) — 오판으로 막지 않는다', async () => {
    haveUploaded({ _id: V1, metadata: {}, path: '/gone.mp4' });
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    expect(await videoHasAudioTrack(V1, [ME])).toBeNull();
    expect(probeVideoMetadata).not.toHaveBeenCalled();
  });

  test('업로드본에 없으면 생성물(GeneratedVideo)에서 찾는다', async () => {
    haveGenerated({ _id: G1, metadata: { hasAudio: true }, path: '/gen.mp4' });
    expect(await videoHasAudioTrack(G1, [ME])).toBe(true);
  });
});

// 영상 문서는 허용된 소유자 범위로만 받는다 (#1422)
describe('쓸 수 있는 소유자의 영상만 읽는다', () => {
  const silent = { additionalParams: { use_video_audio_1: true, ref_video_1: [{ videoId: V1 }] } };

  test('남의 무음 영상 → 미상. 사유가 나오지 않고, 파일을 열지 않고, 문서에 쓰지 않는다', async () => {
    haveUploaded({ _id: V1, userId: SOMEONE, metadata: {}, path: '/theirs.mp4' });
    const exists = jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    probeVideoMetadata.mockResolvedValue({ hasAudio: false });
    const update = jest.spyOn(UploadedVideo, 'updateOne').mockResolvedValue({});

    expect(await findSilentVideoViolation(WB, silent, [ME])).toBeNull();
    expect(exists).not.toHaveBeenCalled();
    expect(probeVideoMetadata).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  test('남의 영상에 무음이라고 적혀 있어도 사유가 나오지 않는다 — 있는지 없는지와 같은 결과', async () => {
    haveUploaded({ _id: V1, userId: SOMEONE, metadata: { hasAudio: false } });
    const theirs = await findSilentVideoViolation(WB, silent, [ME]);
    uploadedFind.mockResolvedValue(null);
    const missing = await findSilentVideoViolation(WB, silent, [ME]);
    expect(theirs).toBeNull();
    expect(missing).toBeNull();
  });

  test('조회 조건에 소유자 범위가 들어간다', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: true } });
    await findSilentVideoViolation(WB, silent, [ME]);
    expect(uploadedFind).toHaveBeenCalledWith({ _id: V1, userId: { $in: [ME] } });
  });

  test("가리지 않는 범위('any' — 관리자가 넣는 작업)는 누구의 영상이든 판정한다", async () => {
    haveUploaded({ _id: V1, userId: SOMEONE, metadata: { hasAudio: false } });
    expect(await findSilentVideoViolation(WB, silent, ANY_OWNER)).toContain('오디오 트랙이 없습니다');
    expect(uploadedFind).toHaveBeenCalledWith({ _id: V1 });
    await expect(require('../services/generationGuard').checkGenerationInput(WB, silent, ANY_OWNER)).rejects.toThrow(/오디오 트랙/);
  });

  test.each([
    ['주지 않음', undefined],
    ['빈 배열', []],
    ['id 꼴이 아닌 소유자', ['me']],
  ])('범위를 %s → 아무것도 찾지 않는다 (미상으로 통과)', async (name, ownerIds) => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    expect(await findSilentVideoViolation(WB, silent, ownerIds)).toBeNull();
    expect(uploadedFind).not.toHaveBeenCalled();
    expect(generatedFind).not.toHaveBeenCalled();
  });

  // 소유 확인은 판의 첨부 칸만 본다. 스위치가 첨부 칸이 아닌 칸을 가리키면 그 값은 확인을 거치지 않은 값이다
  test.each([
    ['글 칸', { name: 'note', label: '메모', type: 'string' }],
    ['이미지 칸', { name: 'note', label: '시작 이미지', type: 'image' }],
    ['오디오 칸', { name: 'note', label: '목소리', type: 'audio' }],
    ['없는 칸', null],
  ])('스위치가 영상 칸이 아닌 %s 을 가리키면 조회하지 않는다', async (name, target) => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    const wb = { additionalInputFields: [
      ...(target ? [target] : []),
      { name: 'use_audio', label: '소리도 참조', type: 'boolean', audioOfVideoField: 'note' },
    ] };
    for (const value of [V1, { videoId: V1 }, [{ videoId: V1 }], { imageId: V1 }]) {
      expect(await findSilentVideoViolation(wb, { additionalParams: { use_audio: true, note: value } }, [ME])).toBeNull();
      expect(await findSilentVideoViolation(wb, { additionalParams: { use_audio: true }, note: value }, ANY_OWNER)).toBeNull();
    }
    expect(uploadedFind).not.toHaveBeenCalled();
    expect(generatedFind).not.toHaveBeenCalled();
  });
});

describe('#859 findSilentVideoViolation', () => {
  test('스위치 on + 무음 영상 → 영상 라벨과 스위치 라벨이 담긴 사유', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: true, ref_video_1: [{ videoId: V1 }] },
    }, [ME]);
    expect(msg).toContain('참조 영상 1 (선택)');
    expect(msg).toContain('참조 영상 1의 소리도 참조');
    expect(msg).toContain('오디오 트랙이 없습니다');
  });

  test("문자열 'true' 도 켜짐으로 취급한다", async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: 'true', ref_video_1: [{ videoId: V1 }] },
    }, [ME]);
    expect(msg).not.toBeNull();
  });

  test('스위치 off 면 무음 영상이어도 통과 (판정 자체를 안 한다)', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: false, ref_video_1: [{ videoId: V1 }] },
    }, [ME]);
    expect(msg).toBeNull();
    expect(uploadedFind).not.toHaveBeenCalled();
  });

  test('영상 미첨부면 통과 — omit 조건이 오디오 입력째 제거한다', async () => {
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: true, ref_video_1: [] },
    }, [ME]);
    expect(msg).toBeNull();
  });

  test('오디오 있는 영상은 통과', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: true } });
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: true, ref_video_1: [{ videoId: V1 }] },
    }, [ME]);
    expect(msg).toBeNull();
  });

  test('판정 미상(구 레코드 + probe 실패)은 허용 — 서버가 오판으로 막지 않는다', async () => {
    haveUploaded({ _id: V1, metadata: {} });
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    probeVideoMetadata.mockResolvedValue({});
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: true, ref_video_1: [{ videoId: V1 }] },
    }, [ME]);
    expect(msg).toBeNull();
  });

  test('retry 경로 — job.inputData 의 additionalParams 형태도 같은 결과', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    const msg = await findSilentVideoViolation(WB, {
      prompt: 'p',
      additionalParams: { use_video_audio_1: true, ref_video_1: [{ videoId: V1 }] },
    }, [ME]);
    expect(msg).not.toBeNull();
  });

  test('옛 화면이 영상 칸에 imageId 로 넣어 보낸 값도 같은 영상으로 읽는다', async () => {
    haveUploaded({ _id: V1, metadata: { hasAudio: false } });
    const msg = await findSilentVideoViolation(WB, {
      additionalParams: { use_video_audio_1: true, ref_video_1: [{ imageId: V1 }] },
    }, [ME]);
    expect(msg).not.toBeNull();
  });
});

// 스위치가 켜졌는지는 실행기가 워크플로에 넣는 값과 같은 식으로 읽는다 (#1435) — 값을 읽는 곳(jobFieldValues)의 답이다
describe('스위치 값은 실행기가 쓰는 그 값으로 본다', () => {
  const withSilentVideo = () => haveUploaded({ _id: V1, metadata: { hasAudio: false } });
  const video = { ref_video_1: [{ videoId: V1 }] };

  test.each([
    ['참', true], ["글 'true'", 'true'], ["글 'false' — 워크플로에는 참으로 들어간다", 'false'], ['1', 1], ['싸인 참', { key: 'k', value: true }],
  ])('켜진 값(%s)이면 무음 영상을 막는다', async (_n, flag) => {
    withSilentVideo();
    expect(await findSilentVideoViolation(WB, { additionalParams: { ...video, use_video_audio_1: flag } }, [ME])).toContain('오디오 트랙이 없습니다');
  });

  test.each([['거짓', false], ['빈 글', ''], ['null', null], ['0', 0], ['싸인 거짓', { key: 'k', value: false }]])('꺼진 값(%s)이면 보지 않는다', async (_n, flag) => {
    withSilentVideo();
    expect(await findSilentVideoViolation(WB, { additionalParams: { ...video, use_video_audio_1: flag } }, [ME])).toBeNull();
  });

  test('스위치를 보내지 않으면 판의 기본값이다 — 기본이 켜짐인 판은 막고, 꺼짐인 판은 보지 않는다', async () => {
    const onByDefault = { additionalInputFields: WB.additionalInputFields.map((f) => (f.name === 'use_video_audio_1' ? { ...f, defaultValue: true } : f)) };
    withSilentVideo();
    expect(await findSilentVideoViolation(onByDefault, { additionalParams: { ...video } }, [ME])).toContain('오디오 트랙이 없습니다');
    expect(await findSilentVideoViolation(WB, { additionalParams: { ...video } }, [ME])).toBeNull();
  });

  test('입력 최상위에 스위치 이름으로 적힌 값은 읽지 않는다 — 실행기도 읽지 않는다', async () => {
    withSilentVideo();
    expect(await findSilentVideoViolation(WB, { use_video_audio_1: true, additionalParams: { ...video } }, [ME])).toBeNull();
  });
});
