import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider } from '../components/common/ConfirmDialog';

// 계속하기로 연 생성 화면의 첨부 (#1419).
//
// 저장된 작업 입력의 첨부에는 미디어의 id 와 그때의 주소가 함께 적혀 있다. 화면은 그 값을 폼에 옮기지 않고,
// 적힌 id 로 미디어를 다시 찾아(GET /api/images/attachments) 찾은 것으로만 첨부 칸을 채운다.
// 여기서 화면을 실제로 띄워 고정하는 것은 하나다 — **첨부 칸이 그리는 것과 생성 요청이 보내는 것이 같은 목록이다.**
// 경우마다(다 찾음 · 일부만 찾음 · id 만 적힌 작업 · 옛 꼴 · 조회 실패 · 조회 대기) 그린 주소와 요청 본문의 id 를 함께 본다.

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    projectAPI: { getAll: async () => ({ data: { data: { projects: [{ _id: A, name: '등대 프로젝트' }] } } }) },
    workboardAPI: { ...actual.workboardAPI, getById: vi.fn() },
    userAPI: { ...actual.userAPI, getProfile: vi.fn() },
    jobAPI: { ...actual.jobAPI, getQueueStats: vi.fn(), create: vi.fn() },
    imageAPI: { ...actual.imageAPI, getAttachments: vi.fn() },
  };
});
vi.mock('../hooks/useWorkboardFavorites', () => ({
  useWorkboardFavorites: () => ({ isFavorite: () => false, toggle: () => {}, isPending: () => false }),
}));
vi.mock('react-hot-toast', () => {
  const toast = vi.fn();
  toast.success = vi.fn();
  toast.error = vi.fn();
  return { default: toast };
});

import toast from 'react-hot-toast';
import { workboardAPI, userAPI, jobAPI, imageAPI } from '../services/api';
import {
  setContinueJobOwner, storeContinueJobData, readContinueJobData, clearContinueJobData,
  buildSameWorkboardContinue, buildCrossWorkboardContinue,
} from '../utils/continueJob';
import ImageGeneration from './ImageGeneration';

const BOARD = 'f'.repeat(24);
const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const V = 'c'.repeat(24);
const U = 'd'.repeat(24);
const G = 'e'.repeat(24);

// 서버가 지금 읽어 준 문서의 주소 — 화면이 그려도 되는 것은 이것뿐이다
const live = (id, ext = 'png') => `/api/files/reference/${id}.${ext}?expires=9999999999&sig=live`;
const found = (id, ext = 'png', extra = {}) => ({ _id: id, url: live(id, ext), originalName: `${id.slice(0, 2)}.${ext}`, ...extra });
// 작업 입력에 저장된 주소 — 화면에도 요청에도 나오면 안 된다
const storedImage = (id) => ({ imageId: id, image: { _id: id, url: `/uploads/reference/STORED-${id}.png`, originalName: 'stored.png' } });
const staleImage = (id) => ({ imageId: id, image: { _id: id, url: `/api/files/reference/STORED-${id}.png?expires=1700000000&sig=00000000` } });

const workboard = (fields) => ({
  _id: BOARD,
  name: '시험 작업판',
  isActive: true,
  outputFormat: 'image',
  serverId: { name: '시험 서버', serverType: 'ComfyUI' },
  supportedInputs: { prompt: true, negativePrompt: false, seed: false, lora: false },
  additionalInputFields: fields,
});
const IMAGE_FIELD = { name: 'start_image', label: '시작 이미지', type: 'image', required: false };
const VIDEO_FIELD = { name: 'clip', label: '참조 영상', type: 'video', required: false };
const AUDIO_FIELD = { name: 'voice', label: '참조 오디오', type: 'audio', required: false };

function serve({ fields, known = {} }) {
  workboardAPI.getById.mockResolvedValue({ data: { workboard: workboard(fields) } });
  imageAPI.getAttachments.mockImplementation((type, ids) => Promise.resolve({
    data: { success: true, data: { type, items: ids.filter((id) => known[id]).map((id) => known[id]) } },
  }));
}

function continueFrom(inputData, { cross } = {}) {
  const job = { inputData, resultImages: [], resultVideos: [] };
  const board = workboard([]);
  storeContinueJobData(cross
    ? buildCrossWorkboardContinue({ workboard: board, job, lastGeneratedMedia: cross })
    : buildSameWorkboardContinue({ workboardId: BOARD, workboard: board, job }));
}

function renderPage(query = '') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <MemoryRouter initialEntries={[`/generate/${BOARD}${query}`]}>
          <Routes>
            <Route path="/generate/:id" element={<ImageGeneration />} />
            <Route path="/jobs" element={<div>작업 히스토리 화면</div>} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>
    </QueryClientProvider>
  );
}

const formReady = () => screen.findByRole('button', { name: '생성 시작' });
// 첨부 칸이 그린 주소 — 이미지 · 영상 · 오디오
const drawn = () => ({
  images: [...document.querySelectorAll('img[alt^="Image "]')].map((el) => el.getAttribute('src')),
  videos: [...document.querySelectorAll('video')].map((el) => el.getAttribute('src')),
  audios: [...document.querySelectorAll('audio')].map((el) => el.getAttribute('src')),
});
// 생성 요청이 보낸 첨부의 id
async function submitted() {
  const button = await formReady();
  await screen.findByDisplayValue('p');   // 되살린 프롬프트가 칸에 그려진 뒤에 누른다 — 빈 필수 칸이면 브라우저가 제출을 막는다
  fireEvent.click(button);
  await waitFor(() => expect(jobAPI.create).toHaveBeenCalledTimes(1));
  const payload = jobAPI.create.mock.calls[0][0];
  const params = payload.additionalParams || {};
  return {
    payload,
    images: (params.start_image || []).map((entry) => entry.imageId),
    videos: (params.clip || []).map((entry) => entry.videoId),
    audios: (params.voice || []).map((entry) => entry.audioId),
  };
}
const notices = () => toast.mock.calls.map(([text]) => text);
const NOT_FOUND = (n) => `이전 작업의 첨부 ${n}개는 찾지 못해 옮기지 않았습니다. 필요하면 다시 골라 주세요.`;
const FAILED = '이전 작업의 첨부를 불러오지 못했습니다. 첨부는 다시 골라 주세요.';

beforeEach(() => {
  vi.clearAllMocks();
  setContinueJobOwner('user-1');
  clearContinueJobData();
  userAPI.getProfile.mockResolvedValue({ data: { user: { preferences: {} } } });
  jobAPI.getQueueStats.mockResolvedValue({ data: { stats: { waiting: 0, active: 0 } } });
  jobAPI.create.mockResolvedValue({ data: { job: { _id: 'j'.repeat(24) } } });
});

test.each([true, false])('프로젝트 진입과 일반 진입에서 선택 변경을 제출에 반영한다 (%s)', async (fromProject) => {
  serve({ fields: [] });
  continueFrom({ prompt: 'p', additionalParams: {}, tags: [B] });
  renderPage(fromProject ? `?projectId=${A}` : '');
  if (fromProject) {
    await screen.findByDisplayValue('등대 프로젝트');
    fireEvent.click(screen.getByTitle('프로젝트 선택 해제'));
  } else {
    fireEvent.click(await screen.findByTitle('프로젝트 목록 열기'));
    fireEvent.click(await screen.findByRole('option', { name: '등대 프로젝트' }));
  }
  await submitted();
  const body = jobAPI.create.mock.calls[0][0];
  expect(body.projectId).toBe(fromProject ? undefined : A);
  expect(body.tags).toEqual([B]);
});

describe('계속하기 — 첨부 칸이 그리는 것과 생성 요청이 보내는 것이 같다 (#1419)', () => {
  test('다 찾았다 — 지금 읽은 주소를 그리고, 그 id 를 보낸다. 저장된 주소는 화면에도 요청에도 없다', async () => {
    serve({
      fields: [IMAGE_FIELD, VIDEO_FIELD, AUDIO_FIELD],
      known: { [A]: found(A), [B]: found(B), [V]: found(V, 'mp4', { thumbnailUrl: live(V, 'jpg') }), [U]: found(U, 'mp3') },
    });
    continueFrom({
      prompt: 'p',
      additionalParams: {
        start_image: [storedImage(A), staleImage(B)],
        clip: [{ videoId: V, video: { _id: V, url: `/uploads/videos/STORED-${V}.mp4`, thumbnailUrl: `/uploads/videos/STORED-${V}.jpg` } }],
        voice: [{ audioId: U, audio: { _id: U, url: `/uploads/reference/STORED-${U}.mp3`, originalName: 'stored.mp3' } }],
      },
    });
    renderPage();
    await formReady();

    expect(imageAPI.getAttachments.mock.calls).toEqual([['image', [A, B]], ['video', [V]], ['audio', [U]]]);
    await waitFor(() => expect(drawn()).toEqual({ images: [live(A), live(B)], videos: [live(V, 'mp4')], audios: [live(U, 'mp3')] }));
    expect(document.querySelector('video').getAttribute('poster')).toBe(live(V, 'jpg'));
    expect(document.body.innerHTML).not.toContain('STORED-');

    const sent = await submitted();
    expect(sent.images).toEqual([A, B]);
    expect(sent.videos).toEqual([V]);
    expect(sent.audios).toEqual([U]);
    expect(JSON.stringify(sent.payload)).not.toContain('STORED-');
    expect(notices()).toEqual([]);
  });

  test('일부만 찾았다 (지워진 첨부) — 찾은 것만 그리고 보낸다. 빠진 개수를 알린다', async () => {
    serve({ fields: [IMAGE_FIELD], known: { [B]: found(B) } });
    continueFrom({ prompt: 'p', additionalParams: { start_image: [storedImage(A), storedImage(B)] } });
    renderPage();
    await formReady();

    await waitFor(() => expect(drawn().images).toEqual([live(B)]));
    expect(document.body.innerHTML).not.toContain('STORED-');
    expect(notices()).toEqual([NOT_FOUND(1)]);

    const sent = await submitted();
    expect(sent.images).toEqual([B]);
    expect(JSON.stringify(sent.payload)).not.toContain('STORED-');
  });

  test('하나도 찾지 못했다 (남의 미디어 · 모두 지워짐) — 아무것도 그리지 않고 보내지 않는다', async () => {
    serve({ fields: [IMAGE_FIELD, VIDEO_FIELD], known: {} });
    continueFrom({
      prompt: 'p',
      additionalParams: { start_image: [storedImage(A), storedImage(B)], clip: [{ videoId: V, video: { _id: V, url: `/uploads/videos/STORED-${V}.mp4` } }] },
    });
    renderPage();
    await formReady();

    expect(drawn()).toEqual({ images: [], videos: [], audios: [] });
    expect(document.body.innerHTML).not.toContain('STORED-');
    expect(notices()).toEqual([NOT_FOUND(3)]);

    const sent = await submitted();
    expect(sent.images).toEqual([]);
    expect(sent.videos).toEqual([]);
    expect(JSON.stringify(sent.payload)).not.toContain('STORED-');
  });

  test('id 만 적힌 작업 (MCP · API 로 만든 작업) — 찾은 미디어를 그리고, 그린 것을 보낸다', async () => {
    serve({ fields: [IMAGE_FIELD], known: { [A]: found(A) } });
    continueFrom({ prompt: 'p', additionalParams: { start_image: [{ imageId: A }] } });
    renderPage();
    await formReady();

    await waitFor(() => expect(drawn().images).toEqual([live(A)]));
    expect((await submitted()).images).toEqual([A]);
    expect(notices()).toEqual([]);
  });

  test('영상 칸에 옛 화면이 imageId 로 저장한 값 — 영상으로 찾아 영상 칸의 꼴로 보낸다', async () => {
    serve({ fields: [VIDEO_FIELD], known: { [V]: found(V, 'mp4') } });
    continueFrom({ prompt: 'p', additionalParams: { clip: [{ imageId: V, image: { _id: V, url: `/uploads/videos/STORED-${V}.mp4` } }] } });
    renderPage();
    await formReady();

    expect(imageAPI.getAttachments.mock.calls).toEqual([['video', [V]]]);
    await waitFor(() => expect(drawn().videos).toEqual([live(V, 'mp4')]));
    const sent = await submitted();
    expect(sent.videos).toEqual([V]);
    expect(sent.payload.additionalParams.clip).toEqual([{ videoId: V, video: found(V, 'mp4') }]);
  });

  test('조회가 실패했다 — 첨부 없이 폼을 열고, 찾지 못한 것과 다른 말로 알린다. 저장된 값은 보내지 않는다', async () => {
    serve({ fields: [IMAGE_FIELD] });
    imageAPI.getAttachments.mockRejectedValue(new Error('network'));
    continueFrom({ prompt: 'p', additionalParams: { start_image: [storedImage(A)] } });
    renderPage();
    await formReady();

    expect(drawn().images).toEqual([]);
    expect(document.body.innerHTML).not.toContain('STORED-');
    expect(notices()).toEqual([FAILED]);

    const sent = await submitted();
    expect(sent.images).toEqual([]);
    expect(JSON.stringify(sent.payload)).not.toContain('STORED-');
    expect(sent.payload.prompt).toBe('p');   // 첨부가 아닌 값은 되살아났다
  });

  test('조회를 기다리는 동안에는 폼을 열지 않는다 — 넘어온 입력도 그때까지 지우지 않는다', async () => {
    serve({ fields: [IMAGE_FIELD] });
    let answer;
    imageAPI.getAttachments.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    continueFrom({ prompt: 'p', additionalParams: { start_image: [storedImage(A)] } });
    renderPage();

    await waitFor(() => expect(imageAPI.getAttachments).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: '생성 시작' })).toBeNull();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(readContinueJobData()).not.toBeNull();

    answer({ data: { success: true, data: { type: 'image', items: [found(A)] } } });
    await formReady();
    await waitFor(() => expect(drawn().images).toEqual([live(A)]));
    expect(readContinueJobData()).toBeNull();   // 폼에 옮긴 뒤에 지운다
    expect((await submitted()).images).toEqual([A]);
  });

  test('첨부가 없는 작업은 조회하지 않고 바로 연다', async () => {
    serve({ fields: [IMAGE_FIELD] });
    continueFrom({ prompt: 'p', additionalParams: { start_image: [] } });
    renderPage();
    await formReady();

    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(notices()).toEqual([]);
    const sent = await submitted();
    expect(sent.images).toEqual([]);
    expect(sent.payload.prompt).toBe('p');
  });

  test('계속하기가 아니면 조회하지 않는다', async () => {
    serve({ fields: [IMAGE_FIELD] });
    renderPage();
    await formReady();
    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    expect(drawn().images).toEqual([]);
  });
});

describe('다른 작업판으로 이어가기 — 마지막 결과물을 이미지 칸에 넣는 순서는 그대로다 (#1419)', () => {
  const lastResult = { image: { _id: G, url: live(G), originalName: 'result.png' }, video: null };

  test('되살린 첨부가 있으면 그것이 남는다', async () => {
    serve({ fields: [IMAGE_FIELD], known: { [A]: found(A) } });
    continueFrom({ prompt: 'p', additionalParams: { start_image: [storedImage(A)] } }, { cross: lastResult });
    renderPage();
    await formReady();

    await waitFor(() => expect(drawn().images).toEqual([live(A)]));
    expect((await submitted()).images).toEqual([A]);
  });

  test('되살린 첨부가 없으면(찾지 못했다) 마지막 결과물이 들어간다 — 그린 것과 보내는 것이 같다', async () => {
    serve({ fields: [IMAGE_FIELD], known: {} });
    continueFrom({ prompt: 'p', additionalParams: { start_image: [storedImage(A)] } }, { cross: lastResult });
    renderPage();
    await formReady();

    await waitFor(() => expect(drawn().images).toEqual([live(G)]));
    expect(document.body.innerHTML).not.toContain('STORED-');
    expect(notices()).toEqual([NOT_FOUND(1)]);
    expect((await submitted()).images).toEqual([G]);
  });

  test('저장된 입력에 그 칸의 첨부가 없으면 조회 없이 마지막 결과물이 들어간다', async () => {
    serve({ fields: [IMAGE_FIELD] });
    continueFrom({ prompt: 'p', additionalParams: {} }, { cross: lastResult });
    renderPage();
    await formReady();

    expect(imageAPI.getAttachments).not.toHaveBeenCalled();
    await waitFor(() => expect(drawn().images).toEqual([live(G)]));
    expect((await submitted()).images).toEqual([G]);
  });
});

test('생성 방식을 텍스트로 바꾸면 이전 필수 이미지가 사라지고 제출에서도 빠진다', async () => {
  serve({
    fields: [
      { name: 'mode', type: 'select', label: '생성 방식', defaultValue: 'text',
        options: [{ key: '텍스트', value: 'text' }, { key: '이미지 변환', value: 'image' }] },
      { ...IMAGE_FIELD, required: true, activeWhen: { field: 'mode', oneOf: ['image'] } },
    ],
    known: { [A]: found(A) },
  });
  continueFrom({ prompt: 'p', additionalParams: { mode: 'image', start_image: [storedImage(A)] } });
  renderPage();
  await waitFor(() => expect(drawn().images).toContain(live(A)));
  fireEvent.mouseDown(screen.getByText('이미지 변환'));
  fireEvent.click(await screen.findByRole('option', { name: '텍스트' }));
  await waitFor(() => expect(drawn().images).toHaveLength(0));
  await submitted();
  expect(jobAPI.create.mock.calls[0][0].additionalParams).toEqual({ mode: 'text' });
});

test('채팅 이미지 계속하기에서 부정 칸과 다른 마지막 줄을 선택해 옮기고 두 칸을 별도로 제출한다', async () => {
  const board = workboard([]);
  board.supportedInputs.negativePrompt = true;
  workboardAPI.getById.mockResolvedValue({ data: { workboard: board } });
  const inputData = { prompt: 'p\nbad anatomy, extra fingers', negativePrompt: 'watermark' };
  const job = { conversationId: 'c', resultImages: ['i'], inputData };
  storeContinueJobData(buildSameWorkboardContinue({ workboardId: BOARD, workboard: board, job }));
  renderPage();
  const move = await screen.findByRole('button', { name: /마지막 줄을 부정 프롬프트/ });
  expect(screen.getByDisplayValue('watermark')).toBeInTheDocument();
  fireEvent.click(move);
  const { payload } = await submitted();
  expect(payload.prompt).toBe('p');
  expect(payload.negativePrompt).toBe('watermark\nbad anatomy, extra fingers');
  expect(inputData.prompt).toBe('p\nbad anatomy, extra fingers');
});
