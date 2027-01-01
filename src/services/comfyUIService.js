const axios = require('axios');

// 모델 서버에서 받아 오는 결과 파일 하나의 크기 상한 (#1409) — 파일을 메모리에 통째로 받으므로 끝없이 받지 않는다
const RESULT_FILE_MAX_BYTES = 1024 * 1024 * 1024; // 1GB
require('../utils/outboundGuard');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const { errorMessage, logError, logFields, val } = require('../utils/logError');
const { outsideText, sentSecrets } = require('../utils/outsideText');
const { describeConnectionTarget } = require('../utils/connectionTarget');

// ComfyUI 가 작업을 거절하며 돌려준 본문에서 진단에 쓸 것만 고른다 (#1410).
// 본문의 글(입력 값 · 선택지 목록 · 예외 문구)은 옮기지 않는다 — 이 요약은 로그와 작업 기록, 사용자 화면까지 간다.
// 그래서 응답이 준 글을 그대로 쓰지 않고, **우리가 아는 것과 맞춰 본 것만** 적는다:
//   - 오류 종류: ComfyUI 가 쓰는 종류 이름 목록에 있는 것만 (그 밖은 other)
//   - 노드: 우리가 보낸 워크플로에 있는 번호만. 노드 종류와 "어느 노드에서 이어졌는지"는 응답이 아니라 보낸 워크플로에서 읽는다
//   - 입력 이름: 보낸 워크플로의 그 노드에 있는 이름. 빠진 필수 입력은 보낸 것에 없으니, 그 종류의 오류에서만
//     짧은 식별자 꼴(영문 · 숫자 · 밑줄 64자)일 때 적는다 — 노드의 입력 정의를 여기서는 알 수 없어서 두는 유일한 예외다
const COMFY_ERROR_TYPES = new Set([
  'prompt_no_outputs', 'prompt_outputs_failed_validation', 'invalid_prompt', 'missing_node_type',
  'required_input_missing', 'bad_linked_input', 'return_type_mismatch', 'exception_during_inner_validation',
  'invalid_input_type', 'invalid_dynamic_input', 'value_smaller_than_min', 'value_bigger_than_max', 'value_not_in_list',
  'custom_validation_failed', 'exception_during_validation', 'dependency_cycle',
]);
const MAX_SUMMARY_NODES = 10;
const MAX_SUMMARY_ERRORS = 5;
const MAX_SUMMARY_NAME = 80;
const MAX_SUMMARY_TEXT = 1500;   // 오류 문구의 길이 제한(2,000자) 안에 들어가게

function summarizeComfyError(data, workflow) {
  try {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
    const sent = workflow && typeof workflow === 'object' ? workflow : {};
    const has = (obj, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key);
    /** 우리 워크플로에서 읽은 이름도 한 줄 · 짧게만 적는다 */
    const name = (value) => (typeof value === 'string' && /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]{1,80}$/.test(value) ? value : value === undefined ? '' : `(이름 ${MAX_SUMMARY_NAME}자 초과)`);
    const typeOf = (value) => (typeof value === 'string' && COMFY_ERROR_TYPES.has(value) ? value : 'other');
    const keyOf = (id) => (typeof id === 'number' ? String(id) : id);
    /** 보낸 워크플로에 있는 노드만 `node 번호 종류` 로 */
    const nodeText = (id) => {
      const key = keyOf(id);
      if (!has(sent, key) || name(key) !== key) return null;
      const classType = sent[key] && typeof sent[key].class_type === 'string' ? name(sent[key].class_type) : '';
      return `node ${key}${classType ? ` ${classType}` : ''}`;
    };
    const inputsOf = (id) => (has(sent, keyOf(id)) && sent[keyOf(id)] && typeof sent[keyOf(id)].inputs === 'object' && sent[keyOf(id)].inputs) || {};
    const inputText = (id, type, input) => {
      if (typeof input !== 'string') return null;
      if (has(inputsOf(id), input)) return name(input) || null;
      return type === 'required_input_missing' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(input) ? input : null;
    };
    /** 그 입력이 어느 노드에서 이어졌는지 — 보낸 워크플로의 연결([노드 번호, 출력 번호])에서 읽는다 */
    const linkedText = (id, input) => {
      const link = typeof input === 'string' && has(inputsOf(id), input) ? inputsOf(id)[input] : null;
      return Array.isArray(link) && link.length === 2 ? nodeText(link[0]) : null;
    };

    const parts = [];
    const top = data.error && typeof data.error === 'object' ? data.error : null;
    if (top) {
      const where = top.extra_info && typeof top.extra_info === 'object' ? nodeText(top.extra_info.node_id) : null;
      parts.push(`type=${typeOf(top.type)}${where ? ` (${where})` : ''}`);
    }
    const nodeErrors = data.node_errors && typeof data.node_errors === 'object' && !Array.isArray(data.node_errors) ? Object.keys(data.node_errors) : [];
    const known = nodeErrors.filter((nodeId) => nodeText(nodeId));
    for (const nodeId of known.slice(0, MAX_SUMMARY_NODES)) {
      const info = data.node_errors[nodeId];
      const errors = info && Array.isArray(info.errors) ? info.errors : [];
      const items = errors.slice(0, MAX_SUMMARY_ERRORS).map((e) => {
        const type = typeOf(e && e.type);
        const extra = e && e.extra_info && typeof e.extra_info === 'object' ? e.extra_info : {};
        const input = inputText(nodeId, type, extra.input_name);
        const linked = input ? linkedText(nodeId, input) : null;
        return `${type}${input ? `:${input}` : ''}${linked ? ` ← ${linked}` : ''}`;
      });
      if (errors.length > MAX_SUMMARY_ERRORS) items.push(`…(${errors.length}건 중 ${MAX_SUMMARY_ERRORS}건)`);
      const outputs = info && Array.isArray(info.dependent_outputs) ? info.dependent_outputs.map(nodeText).filter(Boolean).slice(0, 3) : [];
      parts.push(`${nodeText(nodeId)}${items.length ? ` [${items.join(', ')}]` : ''}${outputs.length ? ` → ${outputs.join(', ')}` : ''}`);
    }
    if (known.length > MAX_SUMMARY_NODES) parts.push(`…(노드 ${known.length}개 중 ${MAX_SUMMARY_NODES}개)`);
    if (nodeErrors.length > known.length) parts.push(`보낸 워크플로에 없는 노드 ${nodeErrors.length - known.length}개`);
    const text = parts.join(' · ');
    return text.length > MAX_SUMMARY_TEXT ? `${text.slice(0, MAX_SUMMARY_TEXT)}…(${text.length}자)` : text;
  } catch {
    return '';
  }
}

const getMediaTypeFromFilename = (filename) => {
  const ext = filename.toLowerCase().split('.').pop();
  const imageExts = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'tif'];
  const videoExts = ['mp4', 'webm', 'mov', 'avi', 'mkv'];
  const animatedExts = ['gif', 'webp', 'apng'];
  const audioExts = ['flac', 'wav', 'mp3', 'ogg', 'opus', 'm4a', 'aac'];   // #805

  if (audioExts.includes(ext)) return 'audio';
  if (videoExts.includes(ext)) return 'video';
  if (animatedExts.includes(ext)) return 'animated';
  if (imageExts.includes(ext)) return 'image';
  return 'unknown';
};

const getMimeType = (filename) => {
  const ext = filename.toLowerCase().split('.').pop();
  const mimeTypes = {
    'png': 'image/png',
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'webp': 'image/webp',
    'gif': 'image/gif',
    'bmp': 'image/bmp',
    'tiff': 'image/tiff',
    'tif': 'image/tiff',
    'apng': 'image/apng',
    'mp4': 'video/mp4',
    'webm': 'video/webm',
    'mov': 'video/quicktime',
    'avi': 'video/x-msvideo',
    'mkv': 'video/x-matroska',
    // 오디오 (#805) — ComfyUI SaveAudio 는 기본 flac, SaveAudioMP3/Opus 도 있다
    'flac': 'audio/flac',
    'wav': 'audio/wav',
    'mp3': 'audio/mpeg',
    'ogg': 'audio/ogg',
    'opus': 'audio/opus',
    'm4a': 'audio/mp4',
    'aac': 'audio/aac'
  };
  return mimeTypes[ext] || 'application/octet-stream';
};

// 히스토리에서 노드 실행 순서 추출
const getNodeExecutionOrder = (history) => {
  // status.messages에서 실행 완료 순서 추출
  if (history.status && history.status.messages) {
    const executionOrder = [];
    for (const message of history.status.messages) {
      // message 형식: ["execution_cached", { nodes: [...] }] 또는 ["executing", { node: "id" }]
      if (Array.isArray(message) && message[0] === 'execution_cached' && message[1]?.nodes) {
        for (const nodeId of message[1].nodes) {
          if (!executionOrder.includes(String(nodeId))) {
            executionOrder.push(String(nodeId));
          }
        }
      } else if (Array.isArray(message) && message[0] === 'executing' && message[1]?.node) {
        const nodeId = String(message[1].node);
        if (!executionOrder.includes(nodeId)) {
          executionOrder.push(nodeId);
        }
      }
    }
    if (executionOrder.length > 0) {
      return executionOrder;
    }
  }
  // fallback: Object.keys 순서 (숫자 키 오름차순)
  return null;
};

// 히스토리 결과 처리 함수
const processHistoryResult = async (serverUrl, history) => {
  const images = [];
  const videos = [];
  const audios = [];   // #805
  console.log(`🔍 Processing history outputs...`);

  if (history.outputs) {
    // 실행 순서 기반으로 출력 노드 순서 결정
    const executionOrder = getNodeExecutionOrder(history);
    const outputNodeIds = Object.keys(history.outputs);

    let orderedNodeIds;
    if (executionOrder) {
      // 실행 순서에서 출력이 있는 노드만 필터링 (실행 순서 유지)
      orderedNodeIds = executionOrder.filter(id => outputNodeIds.includes(id));
      // 실행 순서에 없는 출력 노드가 있으면 뒤에 추가
      for (const id of outputNodeIds) {
        if (!orderedNodeIds.includes(id)) {
          orderedNodeIds.push(id);
        }
      }
      console.log(`📋 Found ${val(outputNodeIds.length)} output nodes (execution order preserved)`);
    } else {
      orderedNodeIds = outputNodeIds;
      console.log(`📋 Found ${val(outputNodeIds.length)} output nodes (default key order)`);
    }

    for (const nodeId of orderedNodeIds) {
      const nodeOutput = history.outputs[nodeId];
      console.log(`🔍 Node ${val(nodeId)} output keys: ${val(Object.keys(nodeOutput || {}).join(', '))}`);
      
      if (nodeOutput.images) {
        console.log(`🖼️ Node ${val(nodeId)} has ${val(nodeOutput.images.length)} images`);
        
        for (const imageInfo of nodeOutput.images) {
          console.log(`⬇️ Downloading media: ${logFields({ filename: imageInfo?.filename, subfolder: imageInfo?.subfolder, type: imageInfo?.type })}`);
          
          const mediaUrl = `${serverUrl}/view?filename=${imageInfo.filename}&subfolder=${imageInfo.subfolder || ''}&type=${imageInfo.type || 'output'}`;
          
          const mediaResponse = await axios.get(mediaUrl, { responseType: 'arraybuffer', maxContentLength: RESULT_FILE_MAX_BYTES });
          const mediaType = getMediaTypeFromFilename(imageInfo.filename);
          const mimeType = getMimeType(imageInfo.filename);
          
          console.log(`✅ Downloaded ${val(mediaType)}: ${val(imageInfo.filename)}, size: ${val(mediaResponse.data.byteLength)} bytes, mime: ${val(mimeType)}`);
          
          const mediaData = {
            buffer: Buffer.from(mediaResponse.data),
            filename: imageInfo.filename,
            width: imageInfo.width || null,
            height: imageInfo.height || null,
            mediaType,
            mimeType
          };
          
          if (mediaType === 'video') {
            videos.push(mediaData);
          } else {
            images.push(mediaData);
          }
        }
      }
      
      if (nodeOutput.gifs) {
        console.log(`🎬 Node ${val(nodeId)} has ${val(nodeOutput.gifs.length)} gifs/videos`);
        
        for (const gifInfo of nodeOutput.gifs) {
          console.log(`⬇️ Downloading gif/video: ${logFields({ filename: gifInfo?.filename, subfolder: gifInfo?.subfolder, type: gifInfo?.type })}`);
          
          const mediaUrl = `${serverUrl}/view?filename=${gifInfo.filename}&subfolder=${gifInfo.subfolder || ''}&type=${gifInfo.type || 'output'}`;
          
          const mediaResponse = await axios.get(mediaUrl, { responseType: 'arraybuffer', maxContentLength: RESULT_FILE_MAX_BYTES });
          const mediaType = getMediaTypeFromFilename(gifInfo.filename);
          const mimeType = getMimeType(gifInfo.filename);
          
          console.log(`✅ Downloaded ${val(mediaType)}: ${val(gifInfo.filename)}, size: ${val(mediaResponse.data.byteLength)} bytes, mime: ${val(mimeType)}`);
          
          const mediaData = {
            buffer: Buffer.from(mediaResponse.data),
            filename: gifInfo.filename,
            width: gifInfo.width || null,
            height: gifInfo.height || null,
            mediaType,
            mimeType
          };
          
          if (mediaType === 'video' || mediaType === 'animated') {
            videos.push(mediaData);
          } else {
            images.push(mediaData);
          }
        }
      }
      
      // 오디오 출력 (#805) — SaveAudio / SaveAudioMP3 / SaveAudioOpus 는
      // `audio` 키로 [{filename, subfolder, type}] 을 돌려준다 (width/height 없음).
      if (nodeOutput.audio) {
        console.log(`🔊 Node ${val(nodeId)} has ${val(nodeOutput.audio.length)} audio outputs`);

        for (const audioInfo of nodeOutput.audio) {
          const mediaUrl = `${serverUrl}/view?filename=${encodeURIComponent(audioInfo.filename)}&subfolder=${encodeURIComponent(audioInfo.subfolder || '')}&type=${audioInfo.type || 'output'}`;
          const mediaResponse = await axios.get(mediaUrl, { responseType: 'arraybuffer', maxContentLength: RESULT_FILE_MAX_BYTES });
          const mimeType = getMimeType(audioInfo.filename);

          console.log(`✅ Downloaded audio: ${val(audioInfo.filename)}, size: ${val(mediaResponse.data.byteLength)} bytes, mime: ${val(mimeType)}`);

          audios.push({
            buffer: Buffer.from(mediaResponse.data),
            filename: audioInfo.filename,
            mediaType: 'audio',
            mimeType,
          });
        }
      }

      if (!nodeOutput.images && !nodeOutput.gifs && !nodeOutput.audio) {
        console.log(`ℹ️ Node ${val(nodeId)} has no images, gifs or audio`);
      }
    }
  } else {
    console.warn('⚠️ No outputs in history');
  }
  
  console.log(`🎉 Successfully processed ${val(images.length)} images, ${val(videos.length)} videos, ${val(audios.length)} audios`);
  return { images, videos, audios };
};

/** 사용자가 취소해 대기를 끝냈다는 표시. 실패와 구분한다 (#1327) */
const cancelledError = () => Object.assign(new Error('Job cancelled'), { code: 'ERR_CANCELED', name: 'CanceledError' });

/**
 * ComfyUI 에 넘어간 prompt 하나를 취소한다 (#1327).
 *
 * 같은 ComfyUI 서버를 다른 사용자 · 다른 도구가 함께 쓴다. 그래서 **이 prompt 만** 겨눈다.
 *
 * - 서버의 작업별 취소(`POST /api/jobs/{id}/cancel`)를 쓴다. 대기 중이면 대기열에서 빼고, 실행 중이면
 *   "지금 실행 중인 것이 이 id 인지"와 중단을 서버가 한 잠금 안에서 처리한다.
 * - `/interrupt` 는 쓰지 않는다. id 를 붙여 보내도 서버가 확인과 중단을 따로 해서, 그 사이 내 작업이 끝나고
 *   남의 작업이 시작되면 남의 작업이 멈춘다. id 를 안 읽는 옛 서버에서는 늘 전체 중단이다.
 * - 작업별 취소가 없는 옛 서버에서는 대기열에서 그 id 를 빼는 것까지만 한다. 이미 실행 중이면 그대로 둔다
 *   (끝나면 결과만 버린다).
 * - id 를 모르면 아무것도 하지 않는다.
 *
 * @returns {Promise<{ action: 'none'|'cancelled'|'dequeue-requested', reason?: string }>}
 */
const cancelPrompt = async (serverUrl, promptId) => {
  if (!serverUrl || typeof promptId !== 'string' || !promptId) return { action: 'none', reason: 'no-prompt-id' };
  const opts = { timeout: 8000 };
  try {
    const { data } = await axios.post(`${serverUrl}/api/jobs/${encodeURIComponent(promptId)}/cancel`, {}, opts);
    if (typeof data?.cancelled === 'boolean') {
      return data.cancelled ? { action: 'cancelled' } : { action: 'none', reason: 'not-in-queue' };
    }
    return { action: 'none', reason: 'unexpected-response' };
  } catch (error) {
    const status = error.response?.status;
    if (status !== 404 && status !== 405) {
      console.error(`⚠️ ComfyUI 취소 요청 실패 (prompt ${val(promptId)}): ${errorMessage(error)}`);
      return { action: 'none', reason: 'unreachable' };
    }
  }
  // 작업별 취소가 없는 서버 — id 를 지정한 대기열 삭제만
  try {
    await axios.post(`${serverUrl}/queue`, { delete: [promptId] }, opts);
    return { action: 'dequeue-requested', reason: 'no-job-cancel-api' };
  } catch (error) {
    console.error(`⚠️ ComfyUI 대기열 삭제 실패 (prompt ${val(promptId)}): ${errorMessage(error)}`);
    return { action: 'none', reason: 'unreachable' };
  }
};

const SUBMIT_ABORTED = Symbol('submit-aborted');

/** 제출 응답이 끊겼을 때, 접수가 뒤늦게 끝났을 수 있어 한 번 더 취소해 보기까지의 간격 */
const CANCEL_RETRY_AFTER_LOST_SUBMIT_MS = 5000;

/**
 * 제출 요청이 나가 있는 사이 취소됐을 때의 뒷정리 (#1327). 워커는 기다리지 않는다 — 이 함수는 뒤에서 돈다.
 *
 * - 제출 응답이 오면 **응답의 id** 로 취소한다 (옛 서버는 우리가 보낸 id 를 무시하고 자기 id 를 준다)
 * - 응답이 끊기면 접수됐는지 알 수 없다. 우리가 보낸 id 로 취소하고, 취소할 것이 없었다면 잠시 뒤 한 번 더 본다
 */
const cancelAfterSubmitSettles = (serverUrl, submitting, requestedPromptId) => {
  const reportCancel = (id, outcome, note) => console.log(
    `🚫 Prompt ${val(id)} cancelled while submitting${val(note)} — ComfyUI: ${val(outcome.action)}${val(outcome.reason ? ` (${outcome.reason})` : '')}`
  );
  return submitting.then(
    async (response) => {
      const id = response?.data?.prompt_id;
      reportCancel(id, await cancelPrompt(serverUrl, id), '');
    },
    async () => {
      const first = await cancelPrompt(serverUrl, requestedPromptId);
      reportCancel(requestedPromptId, first, ' (submit response lost)');
      if (first.reason !== 'not-in-queue') return;
      await new Promise((resolve) => { const t = setTimeout(resolve, CANCEL_RETRY_AFTER_LOST_SUBMIT_MS); t.unref?.(); });
      reportCancel(requestedPromptId, await cancelPrompt(serverUrl, requestedPromptId), ' (retry)');
    }
  );
};

/**
 * @param {{ signal?: AbortSignal }} [options] `signal` 은 **사용자 취소 전용**이다 (#1327).
 *   시간 초과 · 서버 종료에는 쓰지 않는다 — 그 경로는 ComfyUI 작업을 살려 둔다 (#755).
 */
const submitWorkflow = async (serverUrl, workflowJson, progressCallback, executionTimeout = 300000, { signal } = {}) => {
  const clientId = uuidv4();
  const wsUrl = `${serverUrl.replace('http', 'ws')}/ws?clientId=${clientId}`;
  // 소켓 오류 문구에 주소가 통째로 실려 올 수 있다 — 주소와 그 안의 사용자 정보를 가릴 값으로 넘긴다
  const connectionSecrets = [serverUrl, wsUrl, ...sentSecrets(serverUrl)];
  if (signal?.aborted) throw cancelledError();

  console.log(`🔗 ComfyUI Service: Connecting to ${val(describeConnectionTarget(serverUrl))}`);
  console.log(`🆔 Client ID: ${val(clientId)}`);

  let ws = null;
  let handedOff = false;   // 대기 단계로 넘어가면 소켓 정리는 그쪽이 맡는다
  try {
    // 1. WebSocket을 먼저 연결 (ComfyUI 공식 패턴: connect → prompt 순서)
    //    캐시 히트나 빠른 모델의 경우 POST 직후 완료 메시지가 발생하므로
    //    반드시 WebSocket이 먼저 준비되어야 메시지를 놓치지 않음
    ws = new WebSocket(wsUrl);

    // WebSocket 연결 대기 — 그 사이 취소되면 바로 끝낸다 (#1327)
    await new Promise((resolve, reject) => {
      let onAbortConnect = null;
      const done = (fn, arg) => {
        clearTimeout(connectTimeout);
        if (onAbortConnect) signal.removeEventListener('abort', onAbortConnect);
        fn(arg);
      };
      const connectTimeout = setTimeout(() => done(reject, new Error('WebSocket connection timeout')), 10000);
      if (signal) {
        onAbortConnect = () => done(reject, cancelledError());
        signal.addEventListener('abort', onAbortConnect, { once: true });
      }
      ws.on('open', () => {
        console.log(`WebSocket connected to ComfyUI`);
        done(resolve);
      });
      ws.on('error', (error) => done(reject, new Error(`WebSocket connection error: ${outsideText(error?.message, { secrets: connectionSecrets })}`)));
    });
    if (signal?.aborted) throw cancelledError();

    // 2. WebSocket 연결 후 워크플로우 제출
    //    prompt id 를 우리가 정해 보낸다 — 응답을 못 받아도 그 id 로 취소할 수 있다 (#1327).
    //    id 를 받지 않는 옛 서버는 자기가 정한 id 를 돌려주므로 응답의 id 를 따른다.
    console.log(`📤 Submitting workflow to ComfyUI...`);
    const requestedPromptId = uuidv4();
    const submitting = axios.post(`${serverUrl}/prompt`, {
      prompt: workflowJson,
      client_id: clientId,
      prompt_id: requestedPromptId
    });

    let promptResponse;
    if (!signal) {
      promptResponse = await submitting;
    } else {
      // 제출 중 취소: 워커는 바로 끝내고, 제출 결과를 받아 취소하는 일은 뒤에서 한다
      let onAbortSubmit = null;
      const aborted = new Promise((resolve) => {
        onAbortSubmit = () => resolve(SUBMIT_ABORTED);
        if (signal.aborted) onAbortSubmit();
        else signal.addEventListener('abort', onAbortSubmit, { once: true });
      });
      let outcome;
      try {
        outcome = await Promise.race([submitting, aborted]);
      } catch (submitError) {
        // 취소된 뒤에 제출이 실패했다 — 접수됐을 수 있으니 뒷정리를 건다
        if (signal.aborted) {
          cancelAfterSubmitSettles(serverUrl, submitting, requestedPromptId);
          throw cancelledError();
        }
        throw submitError;
      } finally {
        signal.removeEventListener('abort', onAbortSubmit);
      }
      if (outcome === SUBMIT_ABORTED) {
        cancelAfterSubmitSettles(serverUrl, submitting, requestedPromptId);
        throw cancelledError();
      }
      promptResponse = outcome;
    }

    const promptId = promptResponse.data.prompt_id;
    console.log(`✅ Workflow submitted successfully, Prompt ID: ${val(promptId)}`);
    console.log(`📊 Prompt response: ${logFields({ prompt_id: promptResponse.data?.prompt_id, number: promptResponse.data?.number })}`);
    handedOff = true;

    // 3. WebSocket으로 완료 대기
    //    executing { node: null }은 히스토리 저장 후 전송되므로 가장 안전한 완료 신호
    return new Promise((resolve, reject) => {
      let currentProgress = 0;
      let settled = false;
      let livenessTimer = null;
      let pollTimer = null;
      let livenessFailures = 0;
      const timeoutSec = Math.round(executionTimeout / 1000);

      let onAbort = null;
      const cleanup = () => {
        if (livenessTimer) clearTimeout(livenessTimer);
        if (pollTimer) clearInterval(pollTimer);
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      };
      const safeResolve = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        try { ws.close(1000); } catch (_) { /* already closed */ }
        resolve(value);
      };
      const safeReject = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        try { ws.close(); } catch (_) { /* already closed */ }
        reject(error);
      };

      const fetchHistoryEntry = async () => {
        const historyResponse = await axios.get(`${serverUrl}/history/${promptId}`, { timeout: 15000 });
        return historyResponse.data?.[promptId] || null;
      };
      const isInComfyQueue = async () => {
        const queueResponse = await axios.get(`${serverUrl}/queue`, { timeout: 15000 });
        const entries = [
          ...(queueResponse.data?.queue_running || []),
          ...(queueResponse.data?.queue_pending || [])
        ];
        // 큐 엔트리 형식: [number, prompt_id, prompt, ...]
        return entries.some((entry) => Array.isArray(entry) && entry[1] === promptId);
      };
      const extractHistoryError = (history) => {
        const messages = history?.status?.messages || [];
        for (const msg of messages) {
          if (Array.isArray(msg) && msg[0] === 'execution_error') {
            return msg[1]?.exception_message;
          }
        }
        return null;
      };
      // history 에 결과가 있으면 수거하고 true. 오류로 끝났으면 reject 후 true. 아직 없으면 false.
      const tryCompleteFromHistory = async () => {
        const history = await fetchHistoryEntry();
        if (settled) return true;   // 조회하는 사이 끝났으면 (취소 등) 결과를 받지 않는다
        if (!history) return false;
        if (history.status?.status_str === 'error') {
          safeReject(new Error(`ComfyUI execution error: ${outsideText(extractHistoryError(history), { secrets: connectionSecrets }) || 'Unknown error'}`));
          return true;
        }
        const result = await processHistoryResult(serverUrl, history);
        safeResolve({ ...result, promptId });
        return true;
      };

      // 사용자 취소 (#1327): ComfyUI 에서 이 prompt 만 취소하고 대기를 바로 끝낸다.
      // 제출 요청이 나가 있는 사이 취소됐으면 여기서 바로 처리된다.
      if (signal) {
        onAbort = () => {
          if (settled) return;
          // 먼저 취소로 끝낸다 — ComfyUI 응답을 기다리는 사이 다른 신호(오류 · 완료)가 결말을 바꾸지 못하게
          safeReject(cancelledError());
          cancelPrompt(serverUrl, promptId).then((outcome) => {
            console.log(`🚫 Prompt ${val(promptId)} cancelled by user — ComfyUI: ${val(outcome.action)}${val(outcome.reason ? ` (${outcome.reason})` : '')}`);
          });
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      // liveness 기반 타임아웃 (#755): 만료 시점에 즉시 실패시키지 않고 완료/생존을 확인한다.
      // ComfyUI 큐에 살아있으면 대기를 연장 — "ComfyUI 는 도는데 vcc 는 실패" 불일치 제거.
      // timeout 설정의 의미는 완주 제한이 아니라 생존 확인 주기 + 실종 판정이 된다.
      const armLivenessTimer = () => {
        if (settled) return;   // 확인이 도는 사이 끝났으면 타이머를 다시 걸지 않는다
        livenessTimer = setTimeout(async () => {
          if (settled) return;
          try {
            if (await tryCompleteFromHistory()) return;
            if (await isInComfyQueue()) {
              livenessFailures = 0;
              console.log(`⏳ Prompt ${val(promptId)} still in ComfyUI queue after ${val(timeoutSec)}s — extending wait (#755)`);
              armLivenessTimer();
              return;
            }
            safeReject(new Error(`Workflow execution timeout (${timeoutSec}s) — prompt not found in ComfyUI queue/history`));
          } catch (checkError) {
            livenessFailures += 1;
            if (livenessFailures >= 3) {
              safeReject(new Error(`Workflow execution timeout (${timeoutSec}s) — ComfyUI unreachable during liveness check: ${outsideText(checkError.message, { secrets: sentSecrets(serverUrl) })}`));
              return;
            }
            console.warn(`⚠️ Liveness check failed (${val(livenessFailures)}/3): ${errorMessage(checkError)} — retrying`);
            armLivenessTimer();
          }
        }, executionTimeout);
      };
      armLivenessTimer();

      // WS 가 끊겨도 실패시키지 않고 history/queue 폴링으로 재매칭 (#755)
      const startPolling = (reason) => {
        if (settled || pollTimer) return;
        console.log(`🔁 ${val(reason)} — switching to history polling for prompt ${val(promptId)} (#755)`);
        pollTimer = setInterval(async () => {
          if (settled) return;
          try {
            if (await tryCompleteFromHistory()) return;
            if (!(await isInComfyQueue())) {
              // 완료 직후 history 반영 전 race 대비 재확인
              if (!(await tryCompleteFromHistory())) {
                safeReject(new Error(`ComfyUI prompt disappeared (not in queue/history) after: ${reason}`));
              }
            }
          } catch (pollError) {
            console.warn(`⚠️ Polling check failed: ${errorMessage(pollError)}`);
          }
        }, 10000);
      };

      ws.on('message', async (data, isBinary) => {
        // ComfyUI sends binary messages (image previews, etc.) — skip them
        if (isBinary) return;

        try {
          const message = JSON.parse(data.toString());

          if (message.type === 'progress' && message.data.prompt_id === promptId) {
            currentProgress = Math.round((message.data.value / message.data.max) * 100);
            if (progressCallback) {
              progressCallback(currentProgress);
            }
          }

          if (message.type === 'executing' && message.data.prompt_id === promptId && message.data.node === null) {
            try {
              console.log(`📚 Fetching history for prompt ${val(promptId)}...`);
              if (!(await tryCompleteFromHistory())) {
                // 히스토리 반영 직전 race — 폴링으로 마저 수거
                startPolling('History not ready at completion signal');
              }
            } catch (error) {
              safeReject(error);
            }
          }

          if (message.type === 'execution_error' && message.data.prompt_id === promptId) {
            safeReject(new Error(`ComfyUI execution error: ${outsideText(message.data.exception_message, { secrets: connectionSecrets }) || 'Unknown error'}`));
          }
        } catch (parseError) {
          // 읽지 못한 메시지의 원문은 오류 문구에 실려 온다 — 종류만 남긴다
          console.error(`Error parsing WebSocket message: ${logFields({ kind: parseError?.name, length: data?.length })}`);
        }
      });

      ws.on('error', (error) => {
        if (settled) return;
        startPolling(`WebSocket error: ${outsideText(error?.message, { secrets: connectionSecrets })}`);
      });

      ws.on('close', (code, reason) => {
        if (settled) return;
        if (code !== 1000) {
          startPolling(`WebSocket closed unexpectedly: ${Number.isInteger(code) ? code : '?'} ${outsideText(String(reason || ''), { secrets: connectionSecrets, max: 120 })}`);
        }
      });
    });
  } catch (error) {
    // 대기 단계로 넘어가기 전에 끝났으면 소켓을 여기서 닫는다
    if (!handedOff && ws) { try { ws.close(); } catch (_) { /* already closed */ } }
    if (error.code === 'ERR_CANCELED' && signal?.aborted) throw error;   // 취소는 제출 실패가 아니다 (#1327)
    // 400 등의 원인(검증 종류 · 어느 노드의 어느 입력인지)은 남기되, 응답 본문을 통째로 옮기지 않는다 (#1410)
    const cause = summarizeComfyError(error.response?.data, workflowJson);
    const failure = new Error(`Failed to submit workflow: ${errorMessage(error)}${cause ? ` | ${cause}` : ''}`);
    if (cause) logError('❌ ComfyUI 가 작업을 거절했다:', failure);
    throw failure;
  }
};

const getServerInfo = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/system_stats`, {
      timeout: 5000
    });
    return {
      available: true,
      stats: response.data
    };
  } catch (error) {
    return {
      available: false,
      error: error.message
    };
  }
};

const getObjectInfo = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/object_info`, {
      timeout: 10000
    });
    return response.data;
  } catch (error) {
    throw new Error(`Failed to get object info: ${outsideText(error.message, { secrets: sentSecrets(serverUrl) })}`);
  }
};

/**
 * ComfyUI-Manager 의 node→repo 매핑 조회 (#614, 방어적).
 * Manager 미설치/엔드포인트 차이로 실패하면 null 반환(예외 던지지 않음).
 * 알려진 엔드포인트를 순서대로 시도한다.
 */
const fetchNodeRepoMap = async (serverUrl) => {
  const endpoints = [
    // Manager v4 (ComfyUI 내장, #609 P4) — /v2 경로가 우선
    `${serverUrl}/v2/customnode/getmappings?mode=nightly`,
    `${serverUrl}/v2/customnode/getmappings?mode=local`,
    // 구버전 Manager 폴백
    `${serverUrl}/customnode/getmappings?mode=local`,
    `${serverUrl}/customnode/getmappings?mode=nickname`,
    `${serverUrl}/api/customnode/getmappings?mode=local`,
  ];
  for (const url of endpoints) {
    try {
      const response = await axios.get(url, { timeout: 10000 });
      if (response.data && typeof response.data === 'object') {
        return response.data; // 정규화는 workflowConverterService.normalizeManagerMap 가 담당
      }
    } catch {
      // 다음 엔드포인트 시도
    }
  }
  return null; // Manager 없음 / 조회 실패
};


// ── ComfyUI-Manager v4 (내장 Manager, #609 P4) ─────────────────────
// /api/features 의 extension.manager.supports_v4 로 가용성 판단.
const managerV4Available = async (serverUrl) => {
  try {
    const r = await axios.get(`${serverUrl}/api/features`, { timeout: 8000 });
    return !!r.data?.extension?.manager?.supports_v4;
  } catch {
    return false;
  }
};

// 커스텀 노드 설치 태스크 큐잉 — informed one-click 의 실행부.
// installId = cnr 팩 id('was-ns') 또는 github slug/URL. 큐잉 후 start 를 호출해야 처리 시작.
const managerQueueInstall = async (serverUrl, installId, uiId) => {
  await axios.post(`${serverUrl}/v2/manager/queue/task`, {
    ui_id: uiId,
    client_id: 'vcc-manager',
    kind: 'install',
    params: { id: installId, version: 'latest', selected_version: 'latest', mode: 'remote', channel: 'default' },
  }, { timeout: 15000 });
  await axios.post(`${serverUrl}/v2/manager/queue/start`, {}, { timeout: 15000 });
};

const managerQueueStatus = async (serverUrl) => {
  const r = await axios.get(`${serverUrl}/v2/manager/queue/status`, { timeout: 8000 });
  return r.data;
};

const managerHistoryEntry = async (serverUrl, uiId) => {
  const r = await axios.get(`${serverUrl}/v2/manager/queue/history`, { timeout: 8000 });
  return r.data?.history?.[uiId] || null;
};

// 재시작 — 프로세스가 내려가며 연결이 끊기는 것(ECONNRESET 등)이 정상 신호다.
const managerReboot = async (serverUrl) => {
  try {
    await axios.post(`${serverUrl}/v2/manager/reboot`, {}, { timeout: 8000 });
    return true;
  } catch (e) {
    if (e.code === 'ECONNRESET' || e.code === 'ECONNABORTED' || e.code === 'ECONNREFUSED') return true;
    if (e.response) throw new Error(`재시작 요청 거부 (${e.response.status}) — Manager 보안 정책을 확인하세요.`);
    throw e;
  }
};

const validateWorkflow = async (serverUrl, workflowJson) => {
  try {
    const response = await axios.post(`${serverUrl}/prompt`, {
      prompt: workflowJson,
      validate_only: true
    });
    
    return {
      valid: true,
      errors: []
    };
  } catch (error) {
    return {
      valid: false,
      errors: [error.response?.data?.error || error.message]
    };
  }
};

const interruptExecution = async (serverUrl) => {
  try {
    await axios.post(`${serverUrl}/interrupt`);
    return true;
  } catch (error) {
    logError(`Failed to interrupt execution:`, error);
    return false;
  }
};

const getQueue = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/queue`);
    return response.data;
  } catch (error) {
    throw new Error(`Failed to get queue: ${outsideText(error.message, { secrets: sentSecrets(serverUrl) })}`);
  }
};

const getLoraModels = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/object_info/LoraLoader`);
    const loraLoader = response.data?.LoraLoader;
    
    if (loraLoader && loraLoader.input && loraLoader.input.required && loraLoader.input.required.lora_name) {
      const models = loraLoader.input.required.lora_name[0] || [];
      return [...models].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }
    
    return [];
  } catch (error) {
    throw new Error(`Failed to get LoRA models: ${outsideText(error.message, { secrets: sentSecrets(serverUrl) })}`);
  }
};

const getCheckpointModels = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/object_info/CheckpointLoaderSimple`);
    const checkpointLoader = response.data?.CheckpointLoaderSimple;

    if (checkpointLoader && checkpointLoader.input && checkpointLoader.input.required && checkpointLoader.input.required.ckpt_name) {
      const models = checkpointLoader.input.required.ckpt_name[0] || [];
      return [...models].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }

    return [];
  } catch (error) {
    throw new Error(`Failed to get checkpoint models: ${outsideText(error.message, { secrets: sentSecrets(serverUrl) })}`);
  }
};

// ComfyUI /upload/image 는 input 디렉토리에 파일을 저장하는 범용 엔드포인트 —
// 비디오도 같은 경로로 올리고 VHS LoadVideo 등에서 파일명으로 소비한다 (#753).
const uploadImage = async (serverUrl, imageBuffer, filename, contentType = 'image/png') => {
  const FormData = require('form-data');

  try {
    const form = new FormData();
    form.append('image', imageBuffer, {
      filename: filename,
      contentType
    });
    form.append('overwrite', 'true');

    console.log(`📤 Uploading file to ComfyUI: ${val(filename)} (${val(contentType)})`);

    const response = await axios.post(`${serverUrl}/upload/image`, form, {
      headers: {
        ...form.getHeaders()
      },
      // 비디오는 이미지보다 크므로 여유 있는 타임아웃 (#753)
      timeout: contentType.startsWith('video/') ? 120000 : 30000
    });
    
    console.log(`✅ Image uploaded successfully: ${logFields({ name: response.data?.name, subfolder: response.data?.subfolder, type: response.data?.type })}`);
    
    return {
      success: true,
      name: response.data.name,
      subfolder: response.data.subfolder || '',
      type: response.data.type || 'input'
    };
  } catch (error) {
    console.error(`❌ Failed to upload image to ComfyUI: ${errorMessage(error)}`);
    throw new Error(`Failed to upload image to ComfyUI: ${outsideText(error.message, { secrets: sentSecrets(serverUrl) })}`);
  }
};

module.exports = {
  summarizeComfyError,
  submitWorkflow,
  managerV4Available,
  managerQueueInstall,
  managerQueueStatus,
  managerHistoryEntry,
  managerReboot,
  getServerInfo,
  getObjectInfo,
  fetchNodeRepoMap,
  validateWorkflow,
  interruptExecution,
  cancelPrompt,
  getQueue,
  getLoraModels,
  getCheckpointModels,
  uploadImage
};
