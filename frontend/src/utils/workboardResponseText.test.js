/**
 * 작업판 응답에 실린 칸으로 정하는 화면의 글 (#1437)
 *
 * 서버 주소 · 만든 사람은 관리자가 받는 응답에만 실린다. 화면은 역할을 보지 않고 "그 칸이 응답에 실려 있는가"로 가른다.
 * 고정하는 것은 둘이다.
 *   1. 칸이 실린 응답에서는 — 값이 비었든 null 이든 읽지 못하는 꼴이든 — 그 칸을 읽어 적던 화면의 식과 같은 글이 나온다.
 *      (값이 비었는가로 가르면 여기가 달라진다)
 *   2. 칸이 실리지 않은 응답에서는 주소 대신 서버의 이름을 적고, 만든 사람 줄은 그리지 않는다.
 * 못 가르는 것: 저장된 문서에 그 칸이 아예 없는 판은 관리자가 받아도 칸이 실리지 않는다 — 2 로 보인다.
 * 여기는 칸이 있고 없는 입력으로만 본다. 일반 사용자의 응답에 그 칸이 실리지 않는다는 것은 백엔드의
 * responseShapeRoutes.test.js 가 본다. 화면이 이 결과를 그리는지는 — 상세 창의 생성자 줄은
 * pages/WorkboardCatalogPage.creator.test.js 가 보고, 생성 화면의 서버 표시에는 그런 테스트가 없다.
 *
 * 다른 문서에 붙어 온 작업판도 같은 식이다 — "이름이 실려 있는가"로 가른다.
 *   3. 이름이 실린 값에서는 그 이름을 읽어 적던 화면의 식(`board?.name || 없을 때의 글`)과 같은 글이 나온다.
 *   4. 식별자만 실린 값은 접근할 수 없는 판이다 — 지워진 판 · 꺼진 판의 글로 적지 않는다.
 * 응답이 실제로 그 꼴(표시 · 식별자만 · null)로 오는 것은 백엔드의 attachedBoards*.test.js 가 본다.
 *
 * 맨 아래의 소스 검사는 화면이 이 규칙을 지나쳐 읽는 자리를 막는다 — 붙어 온 판의 이름을 직접 읽는 식, 작업판의 상세를 청하는 자리,
 * 실행 상세의 이어 가기. **못 보는 것**: 글자를 견주는 검사다 (이름을 다른 변수에 옮겨 담아 읽는 것 · 계산한 이름은 보지 못한다).
 * 채팅 탭의 화면(components/chat · pages/Chat.js)은 다른 작업 줄기에서 고치는 중이라 이 검사가 줄을 고정하지 않는다.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  workboardServerText, workboardCreatorText,
  attachedBoardShown, attachedBoardWithheld, attachedBoardName, withheldStepLabels, WITHHELD_BOARD_TEXT,
} from './workboardResponseText';

// 그 칸을 읽어 적던 화면의 식 그대로 — 칸이 실린 응답은 이것과 같아야 한다
const hostAsBefore = (workboardData) => {
  let serverHost = '-';
  try { serverHost = new URL(workboardData?.serverUrl || '').host; } catch (_) { serverHost = workboardData?.serverUrl || '-'; }
  return serverHost;
};
const creatorAsBefore = (workboard) => workboard.createdBy?.nickname || '알 수 없음';

const server = { name: '그림 서버', serverType: 'ComfyUI' };

describe('workboardServerText — 생성 화면의 서버 표시', () => {
  // [응답에 실린 값, 적히는 글]
  const carried = [
    ['http://comfy.example.com:8188/path', 'comfy.example.com:8188'],
    ['https://comfy.example.com', 'comfy.example.com'],
    ['', '-'],
    [null, '-'],
    ['not a url', 'not a url'],
    ['file:///somewhere', ''],
    ['comfy.example.com:8188', ''],
  ];

  it.each(carried)('주소 칸이 실린 응답 (%j) — 그 칸을 읽어 적던 식과 같은 글을 주소로 적는다', (serverUrl, text) => {
    const workboard = { serverUrl, serverId: server };
    expect(workboardServerText(workboard)).toEqual({ text, isAddress: true });
    expect(workboardServerText(workboard).text).toBe(hostAsBefore(workboard));
  });

  it('주소 칸이 실렸으면 붙은 서버가 없어도 주소 쪽이다 — 서버 이름으로 넘어가지 않는다', () => {
    for (const serverId of [undefined, null, 'a'.repeat(24)]) {
      expect(workboardServerText({ serverUrl: '', serverId })).toEqual({ text: '-', isAddress: true });
      expect(workboardServerText({ serverUrl: null, serverId })).toEqual({ text: '-', isAddress: true });
    }
  });

  it('주소 칸이 실리지 않은 입력은 서버의 이름을, 주소가 아닌 글로 적는다', () => {
    expect(workboardServerText({ serverId: server })).toEqual({ text: '그림 서버', isAddress: false });
    expect(workboardServerText({ serverUrl: undefined, serverId: server })).toEqual({ text: '그림 서버', isAddress: false });
  });

  it('주소 칸도 서버의 이름도 없으면 "서버 미설정"', () => {
    for (const workboard of [undefined, null, {}, { serverId: null }, { serverId: 'a'.repeat(24) }, { serverId: { serverType: 'ComfyUI' } }, { serverId: { name: '' } }]) {
      expect(workboardServerText(workboard)).toEqual({ text: '서버 미설정', isAddress: false });
    }
  });
});

describe('workboardCreatorText — 작업판 상세 창의 생성자 줄', () => {
  // [응답에 실린 값, 적히는 이름]
  const carried = [
    [{ _id: 'u1', nickname: '만든이', email: 'maker@example.com' }, '만든이'],
    [null, '알 수 없음'],
    [{}, '알 수 없음'],
    [{ _id: 'u1', nickname: '' }, '알 수 없음'],
    ['a'.repeat(24), '알 수 없음'],
  ];

  it.each(carried)('만든 사람 칸이 실린 응답 (%j) — 그 칸을 읽어 적던 식과 같은 이름을 적는다', (createdBy, text) => {
    const workboard = { name: '판', createdBy };
    expect(workboardCreatorText(workboard)).toBe(text);
    expect(workboardCreatorText(workboard)).toBe(creatorAsBefore(workboard));
  });

  it('만든 사람 칸이 실리지 않은 입력은 null 을 돌려준다 — 창이 그것을 보고 줄을 그리지 않는다', () => {
    for (const workboard of [undefined, null, {}, { name: '판' }, { name: '판', createdBy: undefined }]) {
      expect(workboardCreatorText(workboard)).toBeNull();
    }
  });
});

describe('다른 문서에 붙어 온 작업판', () => {
  const ID = 'a'.repeat(24);
  // 이름을 읽어 적던 화면의 식 그대로
  const nameAsBefore = (board, missingText) => board?.name || missingText;

  // 표시가 실린 값 — 응답이 싣는 꼴들 (이름표 · 단계 · 단계의 입력 폼 · 작업 절차의 사용자용 꼴)
  const shown = [
    { _id: ID, name: '그림 판', workboardType: 'image', outputFormat: 'image' },
    { _id: ID, name: '그림 판', outputFormat: 'image', description: '', isActive: false, serverId: ID },
    { _id: ID, name: '글 판', outputFormat: 'text', additionalInputFields: [], promptGeneratorInstructions: '' },
    { _id: ID, name: '절차의 판', description: '설명', outputFormat: 'video' },
  ];
  // 판이 없는 값 — 지워졌거나, 기록에 판이 적히지 않았거나, 붙어 오지 않은 식별자
  const absent = [null, undefined, '', ID, 0, false];

  it.each(shown)('표시가 실린 값 (%j) — 이름을 읽어 적던 식과 같은 글이다', (board) => {
    expect(attachedBoardShown(board)).toBe(true);
    expect(attachedBoardWithheld(board)).toBe(false);
    for (const missingText of ['(삭제됨)', '알 수 없음', undefined]) {
      expect(attachedBoardName(board, missingText)).toBe(board.name);
      expect(attachedBoardName(board, missingText)).toBe(nameAsBefore(board, missingText));
    }
  });

  it('이름이 실렸는데 빈 글이면 예전 식처럼 없을 때의 글을 적는다 — 접근할 수 없는 판으로 읽지 않는다', () => {
    for (const board of [{ _id: ID, name: '' }, { _id: ID, name: null }]) {
      expect(attachedBoardShown(board)).toBe(true);
      expect(attachedBoardWithheld(board)).toBe(false);
      expect(attachedBoardName(board, '(삭제됨)')).toBe('(삭제됨)');
      expect(attachedBoardName(board, '(삭제됨)')).toBe(nameAsBefore(board, '(삭제됨)'));
    }
  });

  it('식별자만 실린 값은 접근할 수 없는 판이다 — 없을 때의 글로 적지 않는다', () => {
    for (const board of [{ _id: ID }, { _id: ID, name: undefined }, {}]) {
      expect(attachedBoardShown(board)).toBe(false);
      expect(attachedBoardWithheld(board)).toBe(true);
      for (const missingText of ['(삭제됨)', '(삭제된 작업판)', '알 수 없음', undefined]) {
        expect(attachedBoardName(board, missingText)).toBe(WITHHELD_BOARD_TEXT);
      }
    }
    expect(WITHHELD_BOARD_TEXT).toBe('접근할 수 없는 작업판');
  });

  it.each(absent)('판이 없는 값 (%j) — 화면이 쓰던 없을 때의 글 그대로다', (board) => {
    expect(attachedBoardShown(board)).toBe(false);
    expect(attachedBoardWithheld(board)).toBe(false);
    for (const missingText of ['(삭제됨)', '알 수 없음', undefined]) {
      expect(attachedBoardName(board, missingText)).toBe(missingText);
      expect(attachedBoardName(board, missingText)).toBe(nameAsBefore(board, missingText));
    }
  });

  it('꺼진 판은 표시가 실린 판이다 — 접근할 수 없는 판과 섞지 않는다', () => {
    const inactive = { _id: ID, name: '꺼진 판', isActive: false };
    expect(attachedBoardShown(inactive)).toBe(true);
    expect(attachedBoardWithheld(inactive)).toBe(false);
    // 식별자만 실린 값에는 켜짐 칸이 없다 — "꺼졌다"로 읽히지 않는다
    expect({ _id: ID }.isActive === false).toBe(false);
  });

  describe('withheldStepLabels — 파이프라인 편집기의 접근할 수 없는 자리', () => {
    const board = shown[0];
    const text = shown[2];

    it('단계의 판과 AI 프롬프트 판을 따로 센다 — 번호는 1부터', () => {
      expect(withheldStepLabels([
        { workboard: board },
        { workboard: { _id: ID } },
        { workboard: board, promptEnhance: { enabled: true, workboardId: ID, workboard: { _id: ID } } },
        { workboard: { _id: ID }, promptEnhance: { workboard: { _id: ID } } },
      ])).toEqual(['2단계', '3단계의 AI 프롬프트 판', '4단계', '4단계의 AI 프롬프트 판']);
    });

    it('표시가 실린 판 · 지워진 판 · 방금 고른 판(식별자만 든 상태)은 세지 않는다', () => {
      expect(withheldStepLabels([
        { workboard: board, promptEnhance: { enabled: true, workboardId: ID, workboard: text } },
        { workboard: null },
        { workboard: board, promptEnhance: { enabled: true, workboardId: ID, workboard: undefined } },
        { workboard: board, promptEnhance: undefined },
      ])).toEqual([]);
    });

    it('단계가 없거나 읽지 못하는 값이어도 죽지 않는다', () => {
      for (const steps of [undefined, null, [], [null], [undefined], [{}]]) expect(withheldStepLabels(steps)).toEqual([]);
    });
  });
});

describe('소스 검사 — 화면이 붙어 온 판을 읽는 자리', () => {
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
  const rel = (file) => path.relative(root, file).split(path.sep).join('/');
  const isChat = (file) => rel(file).startsWith('components/chat/') || rel(file) === 'pages/Chat.js';
  const sources = files.filter((file) => !isChat(file)).map((file) => [rel(file), fs.readFileSync(file, 'utf8')]);

  it('검사할 파일을 찾았다', () => { expect(sources.length).toBeGreaterThan(150); });

  it('기록에 붙어 온 판의 이름은 이 파일의 함수로 읽는다 — `x.workboardId?.name` 을 직접 읽지 않는다', () => {
    // 직접 읽으면 식별자만 실린 판(지금 접근할 수 없는 판)이 지워진 판 · 이름 없는 판의 글로 적힌다
    const direct = /workboardId\s*\??\.\s*name\b/;
    expect(direct.test('job.workboardId?.name')).toBe(true);
    expect(direct.test('conv.workboardId.name || fallback')).toBe(true);
    expect(direct.test('attachedBoardName(job.workboardId, fallback)')).toBe(false);
    expect(sources.filter(([, code]) => direct.test(code)).map(([name]) => name)).toEqual([]);
  });

  it('작업판의 상세를 청하는 자리는 정해져 있다', () => {
    const table = {};
    for (const [name, code] of sources) {
      const count = code.split('workboardAPI.getById(').length - 1;
      if (count > 0) table[name] = count;
    }
    // 줄이 생기면: 그 식별자가 어디서 왔는지 본다. 기록에 붙어 온 판이면 식별자만 실린 판은 청하지 않게 가른다 (거절된다)
    expect(table).toEqual({
      // 글 생성 패널 · 생성 화면의 자기 판 — 주소에서 온 식별자다
      'components/PromptGeneratorPanel.js': 1,
      'pages/ImageGeneration.js': 1,
      'pages/PromptGeneration.js': 1,
      // 파이프라인 편집기 — 늘려 쓰기의 글 판(식별자만 붙어 온 판은 청하지 않는다)과 이 단계의 판(표시가 실린 판일 때만 그려지는 자리다).
      // PipelineStepEnhance.test.js 가 청한 식별자를 센다
      'components/common/PipelinePanel.js': 2,
      // 계속하기 — 식별자만 붙어 온 판은 청하기 전에 선택 화면으로 보낸다 (useContinueJob.withheld.test.js)
      'hooks/useContinueJob.js': 1,
    });
  });

  it('실행 상세의 계속하기 · 대화 이어가기는 단계에 붙어 온 판으로 가른 값을 넘긴다', () => {
    // 단계에 딸려 온 작업 · 대화를 그대로 넘기면 거기 적힌 식별자로 판의 상세 · 화면을 청하게 된다 (utils/sequenceRuns 의 stepContinuations)
    const code = Object.fromEntries(sources)['pages/Sequences.js'];
    const passed = (name) => [...code.matchAll(new RegExp(`\\b${name}\\(([^)]*)\\)`, 'g'))].map((m) => m[1]);
    expect(passed('onContinue')).toEqual(['continueJob']);
    expect(passed('onTextContinue')).toEqual(['conversationPath']);
    expect(code).toContain('= stepContinuations(step)');
  });
});
