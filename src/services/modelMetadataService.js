const axios = require('axios');
require('../utils/outboundGuard');
const ServerModelCache = require('../models/ServerModelCache');
const SystemSettings = require('../models/SystemSettings');
const { serverApiKey } = require('../utils/serverSecrets');
const { getServerTypeSpec } = require('../constants/serverTypes');
const { foldersOfModels } = require('../utils/modelFolders');
const { workboardFilterReason } = require('../utils/workboardModelFilters');
const { errorMessage, logError, val } = require('../utils/logError');
const { NO_REDIRECT, outsideText, sentSecrets } = require('../utils/outsideText');

// LoRA service 와 동일한 Civitai rate limit / 재시도 정책.
// 단순 재구현 (Phase B 에서는 두 서비스가 독립으로 진화할 여지를 두기 위해
// 공통화는 하지 않음 — Phase D 정리 시점에 재검토).

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const CIVITAI_RATE_LIMIT_MS_NO_KEY = 1000;
const CIVITAI_RATE_LIMIT_MS_WITH_KEY = 200;
const CIVITAI_RETRY_DELAY_MS = 5000;
const CIVITAI_MAX_RETRIES = 2;
const MAX_PREVIEW_IMAGES = 5;
const HASH_REQUEST_TIMEOUT = 60000;

/**
 * Civitai API 키 조회 (DB 우선, 환경변수 폴백)
 */
const getCivitaiApiKey = async () => {
  try {
    return await SystemSettings.getCivitaiApiKey();
  } catch (error) {
    console.error(`Failed to get Civitai API key from DB: ${errorMessage(error)}`);
    return process.env.CIVITAI_API_KEY || null;
  }
};

/**
 * ComfyUI 서버에서 checkpoint 파일명 목록 조회.
 * `/object_info/CheckpointLoaderSimple` 의 ckpt_name 입력 후보를 사용.
 */
const getCheckpointFilenames = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/object_info/CheckpointLoaderSimple`, {
      timeout: 30000
    });
    const node = response.data?.CheckpointLoaderSimple;

    if (node && node.input && node.input.required && node.input.required.ckpt_name) {
      return node.input.required.ckpt_name[0] || [];
    }

    return [];
  } catch (error) {
    throw new Error(`Failed to get checkpoint list from ComfyUI: ${outsideText(error.message)}`);
  }
};

/**
 * ComfyUI 서버에서 diffusion model 파일명 목록 조회 (#410).
 * `/object_info/UNETLoader` 의 unet_name 입력 후보. Wan / Flux 등 unet 단독 로드 모델.
 * 엔드포인트 없으면 빈 배열 반환 (구 ComfyUI 호환).
 */
const getDiffusionModelFilenames = async (serverUrl) => {
  try {
    const response = await axios.get(`${serverUrl}/object_info/UNETLoader`, {
      timeout: 30000,
    });
    const node = response.data?.UNETLoader;
    if (node && node.input && node.input.required && node.input.required.unet_name) {
      return node.input.required.unet_name[0] || [];
    }
    return [];
  } catch (error) {
    if (error.response?.status === 404) return [];
    console.warn(`[ModelSync] UNETLoader unavailable: ${errorMessage(error)}`);
    return [];
  }
};

/**
 * 두 폴더(checkpoints · diffusion_models)의 파일 이름을 source 를 붙여 가져온다 (#410).
 * 캐시를 새로 만들거나 이름만 다시 읽을 때 쓴다 — 한쪽만 읽으면 다른 쪽이 캐시에서 빠진다 (#1150).
 */
const getModelFileEntries = async (serverUrl) => {
  const checkpointFilenames = await getCheckpointFilenames(serverUrl);
  const diffusionFilenames = await getDiffusionModelFilenames(serverUrl);
  return [
    ...checkpointFilenames.map((filename) => ({ filename, source: 'checkpoints' })),
    ...diffusionFilenames.map((filename) => ({ filename, source: 'diffusion_models' })),
  ];
};

/**
 * 다시 읽은 파일 목록을 캐시 항목과 합친다 (#1150).
 * 같은 (source, filename) 의 기존 항목은 해시·Civitai 정보째 그대로 두고, 새 파일은 빈 메타데이터로 넣는다.
 * 목록에 없는 항목은 빠진다. source 가 없는 옛 항목은 checkpoints 로 본다 (전체 동기화와 같은 규칙).
 */
const mergeModelFileEntries = (existingModels, entries) => {
  const existing = {};
  for (const m of existingModels || []) {
    const item = typeof m.toObject === 'function' ? m.toObject() : m;
    existing[`${item.source || 'checkpoints'}:${item.filename}`] = item;
  }
  return entries.map(({ filename, source }) => existing[`${source}:${filename}`]
    || { filename, source, hash: null, hashError: null, civitai: { found: false } });
};

/**
 * VCC File Hash 커스텀 노드 설치 여부 확인.
 * 신규 `/file-hash/ping` 우선, 실패 시 legacy `/lora-hash/ping` 으로 fallback
 * (사용자가 아직 노드 업데이트 전인 경우라도 LoRA 가 동작하도록).
 */
const checkVccFileHashNodeAvailable = async (serverUrl) => {
  try {
    const r = await axios.get(`${serverUrl}/api/vcc/file-hash/ping`, { timeout: 5000 });
    if (r.data?.success === true) return true;
  } catch (_e) {
    // fallthrough
  }
  try {
    const r = await axios.get(`${serverUrl}/api/vcc/lora-hash/ping`, { timeout: 5000 });
    return r.data?.success === true;
  } catch (_e) {
    return false;
  }
};

/**
 * ComfyUI folder_paths 의 특정 folder_type 캐시 강제 갱신 요청.
 * vcc-file-hash 노드 v3.1+ 의 \`POST /api/vcc/file-hash/refresh/{folder_type}\` 사용.
 * 노드가 구 버전이면 endpoint 가 없어 404 — silently 무시 (#349).
 */
const refreshFolderCache = async (serverUrl, folderType) => {
  try {
    const response = await axios.post(
      `${serverUrl}/api/vcc/file-hash/refresh/${folderType}`,
      null,
      { timeout: 10000 }
    );
    if (response.data?.success) {
      console.log(`[ModelSync] folder_paths cache refreshed for ${val(folderType)} (${val(response.data.count)} files)`);
      return true;
    }
  } catch (error) {
    // 404 (endpoint 없음) 은 정상적인 fallback. 다른 에러는 로깅만.
    if (error.response?.status !== 404) {
      console.warn(`[ModelSync] folder refresh failed for ${val(folderType)}: ${errorMessage(error)}`);
    }
  }
  return false;
};

/**
 * 단일 모델 파일의 SHA256 해시 조회. 폴더 종류는 source 로 결정 (#410).
 * 신규 노드 (file-hash/{source}/{filename}) 사용.
 */
const getModelHash = async (serverUrl, filename, source = 'checkpoints') => {
  try {
    const encoded = encodeURIComponent(filename);
    const response = await axios.get(
      `${serverUrl}/api/vcc/file-hash/${source}/${encoded}`,
      { timeout: HASH_REQUEST_TIMEOUT }
    );
    if (response.data?.success && response.data?.sha256) {
      return response.data.sha256;
    }
    return null;
  } catch (error) {
    console.error(`Failed to get model hash for ${val(source)}/${val(filename)}: ${errorMessage(error)}`);
    return null;
  }
};

// Backward-compat alias (#410)
const getCheckpointHash = (serverUrl, filename) => getModelHash(serverUrl, filename, 'checkpoints');

/**
 * Civitai API 로 해시 기반 모델 메타데이터 조회.
 * loraMetadataService 와 동일 정책 (재시도, rate limit 핸들링).
 */
const fetchCivitaiMetadataByHash = async (hash, apiKey = null, retryCount = 0) => {
  if (!hash) {
    return { found: false, error: 'No hash provided' };
  }

  try {
    const headers = {};
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const response = await axios.get(
      `https://civitai.com/api/v1/model-versions/by-hash/${hash}`,
      {
        timeout: 15000,
        headers,
        ...NO_REDIRECT
      }
    );

    const data = response.data;
    if (!data) return { found: false };

    const images = (data.images || [])
      .slice(0, MAX_PREVIEW_IMAGES)
      .map(img => ({
        url: img.url,
        nsfw: img.nsfw !== 'None' && img.nsfw !== false,
        type: img.type === 'video' ? 'video' : 'image'
      }));

    return {
      found: true,
      modelId: data.modelId,
      modelVersionId: data.id,
      name: data.model?.name || data.name,
      versionName: data.name || null,
      description: data.description || data.model?.description,
      baseModel: data.baseModel,
      trainedWords: data.trainedWords || [],
      images,
      nsfw: data.model?.nsfw || false,
      // civitai 정책: NSFW 모델은 civitai.red 도메인으로만 접근 (#331)
      modelUrl: `https://${data.model?.nsfw ? 'civitai.red' : 'civitai.com'}/models/${data.modelId}?modelVersionId=${data.id}`,
      fetchedAt: new Date()
    };
  } catch (error) {
    if (error.response?.status === 404) return { found: false };

    if (error.response?.status === 429 && retryCount < CIVITAI_MAX_RETRIES) {
      console.warn(`Civitai rate limit hit, waiting ${val(CIVITAI_RETRY_DELAY_MS)}ms before retry ${val(retryCount + 1)}/${val(CIVITAI_MAX_RETRIES)}`);
      await delay(CIVITAI_RETRY_DELAY_MS);
      return fetchCivitaiMetadataByHash(hash, apiKey, retryCount + 1);
    }

    console.error(`Civitai API error for hash ${val(hash)}: ${errorMessage(error)}`);
    return {
      found: false,
      error: error.response?.status === 429 ? 'Rate limit exceeded' : error.message
    };
  }
};

/**
 * OpenAI 모델 id 로부터 outputFormat 추론 (#354).
 * `/v1/models` 응답에 타입 필드가 없어 id 패턴으로 분류.
 * 매칭 실패 시 빈 배열 → 필터에서 fallback (안전: 미분류 모델은 노출됨)
 */
const inferOpenAIOutputFormats = (modelId) => {
  if (!modelId || typeof modelId !== 'string') return [];
  const id = modelId.toLowerCase();
  // 영상 생성 (sora) — 예전엔 image 로 봐서 이미지 판 선택 목록에 sora-2 가 떴다 (#1139).
  // vcc 의 OpenAI 서버는 image·text 만 지원하므로 video 로 두면 어느 판에도 안 보인다
  if (id.startsWith('sora')) {
    return ['video'];
  }
  // image 생성 (DALL-E, GPT-Image — chatgpt-image-latest 포함)
  if (id.startsWith('dall-e') || id.includes('gpt-image')) {
    return ['image'];
  }
  // text/chat 모델
  if (
    id.startsWith('gpt-') || id.startsWith('chatgpt-') ||
    id.startsWith('o1-') || id.startsWith('o1') ||
    id.startsWith('o3-') || id.startsWith('o3') ||
    id.startsWith('o4-') || id.startsWith('o4')
  ) {
    return ['text'];
  }
  // 그 외 (whisper / tts / embedding / moderation 등) — 현재 워크플로 미지원이라
  // 빈 배열 반환하여 어느 outputFormat 의 picker 에도 안 보이게.
  return [];
};

/**
 * Gemini 모델 정보로부터 outputFormat 추론 (#354).
 * 신호 우선순위:
 *   1. supportedGenerationMethods.predict / predictLongRunning → Imagen 류 image 생성
 *   2. generateContent + 이름/설명에 image 키워드 → multimodal image (Nano Banana 등)
 *   3. generateContent 단독 → text
 */
const inferGeminiOutputFormats = (modelData) => {
  const name = (modelData.name || '').toLowerCase();
  const displayName = (modelData.displayName || '').toLowerCase();
  const description = (modelData.description || '').toLowerCase();
  const fullText = `${name} ${displayName} ${description}`;
  const methods = Array.isArray(modelData.supportedGenerationMethods) ? modelData.supportedGenerationMethods : [];

  const hasPredict = methods.includes('predict') || methods.includes('predictLongRunning');
  const hasGenerateContent = methods.includes('generateContent');
  const hasEmbed = methods.includes('embedContent') || methods.includes('batchEmbedContents');

  // image 키워드 — 이름 + displayName + description 통합 검사
  const imagePattern = /imagen|image-generation|image-preview|image-edit|nano-banana|-image-|-image$|image\s*generation/;
  const isImageByName = imagePattern.test(fullText);
  // vision = image INPUT 전용 (gemini-pro-vision). image OUT 으로 분류하지 않음.
  const isVision = /\bvision\b/.test(fullText) && !isImageByName;

  const formats = [];
  if (!isVision && (hasPredict || (isImageByName && hasGenerateContent))) {
    formats.push('image');
  }
  if (formats.length === 0 && hasGenerateContent && !isImageByName) {
    formats.push('text');
  }
  // embed 전용 모델은 현재 워크플로 미지원 → 빈 배열 반환하여 picker 미노출

  return formats;
};

/**
 * OpenAI / OpenAI Compatible 서버의 모델 목록 조회 (`GET /v1/models`).
 * 응답 스펙: { data: [{ id, object, created, owned_by, ... }] }
 */
const getOpenAIProviderModels = async (serverUrl, apiKey) => {
  const headers = {};
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  try {
    const response = await axios.get(`${serverUrl}/v1/models`, {
      timeout: 30000,
      headers,
      ...NO_REDIRECT
    });
    const list = response.data?.data || [];
    return list.map(m => ({
      id: m.id,
      name: m.id,
      description: m.description || '',
      capabilities: [],
      outputFormats: inferOpenAIOutputFormats(m.id),
      contextWindow: m.context_window || null,
      ownedBy: m.owned_by || null
    }));
  } catch (error) {
    throw new Error(`Failed to fetch OpenAI models: ${outsideText(error.message, { secrets: sentSecrets(serverUrl, apiKey) })}`);
  }
};

/**
 * Gemini 서버의 모델 목록 조회 (`GET /v1beta/models`).
 * 응답 스펙: { models: [{ name, displayName, description, supportedGenerationMethods, inputTokenLimit, outputTokenLimit, ... }] }
 */
const getGeminiProviderModels = async (serverUrl, apiKey) => {
  try {
    const response = await axios.get(`${serverUrl}/v1beta/models`, {
      timeout: 30000,
      // 키는 주소가 아니라 헤더로 (#1412). 다른 주소로 넘어가지 않는다
      headers: apiKey ? { 'x-goog-api-key': apiKey } : undefined,
      ...NO_REDIRECT
    });
    const list = response.data?.models || [];
    return list.map(m => ({
      // name 형식이 'models/gemini-...' 라 prefix 제거
      id: typeof m.name === 'string' ? m.name.replace(/^models\//, '') : m.name,
      name: m.displayName || m.name,
      description: m.description || '',
      capabilities: m.supportedGenerationMethods || [],
      outputFormats: inferGeminiOutputFormats(m),
      contextWindow: m.inputTokenLimit || null
    }));
  } catch (error) {
    throw new Error(`Failed to fetch Gemini models: ${outsideText(error.message, { secrets: sentSecrets(serverUrl, apiKey) })}`);
  }
};

/**
 * SaaS provider (OpenAI / OpenAI Compatible / Gemini) 모델 목록 동기화.
 * Civitai / hash 무관 — provider 의 `/models` 응답을 그대로 캐시.
 * @param {Object} server — Server document (serverType / serverUrl / configuration.apiKey 사용)
 */
const syncServerProviderModels = async (server, { progressCallback = null } = {}) => {
  const cache = await ServerModelCache.findOrCreateByServerId(server._id, server.serverUrl);

  if (cache.status === 'fetching') {
    throw new Error('Sync already in progress');
  }

  const apiKey = serverApiKey(server); // at-rest 복호화 (#594)

  try {
    await cache.startSync();

    if (progressCallback) progressCallback('fetching_list', 0, 0);
    await cache.updateProgress(0, 0, 'fetching_list');

    // modelSource 는 constants/serverTypes.js 의 spec 이 단일 source (#745)
    let providerModels = [];
    const modelSource = getServerTypeSpec(server.serverType)?.modelSource;
    if (modelSource === 'openai') {
      providerModels = await getOpenAIProviderModels(server.serverUrl, apiKey);
    } else if (modelSource === 'gemini') {
      providerModels = await getGeminiProviderModels(server.serverUrl, apiKey);
    } else {
      throw new Error(`Unsupported serverType for provider sync: ${server.serverType}`);
    }

    console.log(`[ModelSync] ${val(server.serverType)}: ${val(providerModels.length)} models from /models endpoint`);

    const totalSteps = providerModels.length;
    if (progressCallback) progressCallback('fetching_metadata', totalSteps, totalSteps);
    await cache.updateProgress(totalSteps, totalSteps, 'fetching_metadata');

    cache.hashNodeAvailable = false; // SaaS provider 는 hash 무관
    cache.models = providerModels.map(pm => ({
      filename: pm.id, // SaaS 의 식별자는 모델 ID
      hash: null,
      hashError: null,
      civitai: { found: false },
      provider: {
        found: true,
        id: pm.id,
        name: pm.name,
        description: pm.description,
        capabilities: pm.capabilities,
        outputFormats: pm.outputFormats || [],
        contextWindow: pm.contextWindow,
        fetchedAt: new Date()
      }
    }));
    cache.lastMetadataSync = new Date();
    await cache.completeSync();

    return cache;
  } catch (error) {
    logError(`[ModelSync] Provider sync error:`, error);
    await cache.failSync(error.message);
    throw error;
  }
};

/**
 * server.serverType 에 따라 적절한 sync 함수로 분기.
 * 호출자는 이 단일 진입점만 알면 됨.
 */
const syncServerModels = async (server, opts = {}) => {
  const modelSource = getServerTypeSpec(server.serverType)?.modelSource;
  if (modelSource === 'checkpoint') {
    return syncServerCheckpoints(server._id, server.serverUrl, opts);
  }
  if (modelSource) {
    return syncServerProviderModels(server, opts);
  }
  throw new Error(`Unsupported serverType for model sync: ${server.serverType}`);
};

/**
 * 서버의 checkpoint 목록 + 메타데이터 동기화.
 * ComfyUI 전용. SaaS provider 는 syncServerProviderModels 사용.
 */
const syncServerCheckpoints = async (serverId, serverUrl, { progressCallback = null, forceRefresh = false } = {}) => {
  const cache = await ServerModelCache.findOrCreateByServerId(serverId, serverUrl);

  if (cache.status === 'fetching') {
    throw new Error('Sync already in progress');
  }

  const apiKey = await getCivitaiApiKey();
  const rateLimit = apiKey ? CIVITAI_RATE_LIMIT_MS_WITH_KEY : CIVITAI_RATE_LIMIT_MS_NO_KEY;
  console.log(`[ModelSync] Civitai rate limit: ${val(rateLimit)}ms (API key: ${val(apiKey ? 'present' : 'absent')})`);
  if (forceRefresh) {
    console.log('[ModelSync] Force refresh enabled');
  }

  try {
    await cache.startSync();

    if (progressCallback) progressCallback('checking_node', 0, 0);
    await cache.updateProgress(0, 0, 'checking_node');

    const hashNodeAvailable = await checkVccFileHashNodeAvailable(serverUrl);
    cache.hashNodeAvailable = hashNodeAvailable;
    console.log(`[ModelSync] VCC File Hash node available: ${val(hashNodeAvailable)}`);

    if (progressCallback) progressCallback('fetching_list', 0, 0);
    await cache.updateProgress(0, 0, 'fetching_list');

    // ComfyUI folder_paths 캐시 강제 갱신 (삭제된 파일 즉시 반영, #349). 두 폴더 모두 (#410)
    await refreshFolderCache(serverUrl, 'checkpoints');
    await refreshFolderCache(serverUrl, 'diffusion_models');

    const checkpointFilenames = await getCheckpointFilenames(serverUrl);
    const diffusionFilenames = await getDiffusionModelFilenames(serverUrl);
    console.log(`[ModelSync] Got ${val(checkpointFilenames.length)} checkpoints + ${val(diffusionFilenames.length)} diffusion_models from ComfyUI`);

    // 두 폴더 항목을 합쳐 처리. source 로 구분.
    const sourceTaggedFiles = [
      ...checkpointFilenames.map((f) => ({ filename: f, source: 'checkpoints' })),
      ...diffusionFilenames.map((f) => ({ filename: f, source: 'diffusion_models' })),
    ];
    const filenames = sourceTaggedFiles.map((x) => x.filename);

    if (sourceTaggedFiles.length === 0) {
      cache.models = [];
      await cache.completeSync();
      return cache;
    }

    // 같은 filename 이 두 폴더에 동시 존재하는 충돌은 (filename, source) 키로 기존 항목 매칭
    const existingModels = {};
    for (const m of cache.models) {
      const key = `${m.source || 'checkpoints'}:${m.filename}`;
      existingModels[key] = m;
    }

    const totalSteps = sourceTaggedFiles.length;
    if (progressCallback) progressCallback('fetching_metadata', 0, totalSteps);
    await cache.updateProgress(0, totalSteps, 'fetching_metadata');

    const newModels = [];
    let processedCount = 0;
    let civitaiCount = 0;

    for (const { filename, source } of sourceTaggedFiles) {
      processedCount++;

      if (progressCallback) progressCallback('fetching_metadata', processedCount, totalSteps);
      await cache.updateProgress(processedCount, totalSteps, 'fetching_metadata');

      const existingKey = `${source}:${filename}`;
      const existing = existingModels[existingKey];

      if (!forceRefresh && existing && existing.hash && existing.civitai?.fetchedAt) {
        newModels.push({ ...existing, source });
        if (existing.civitai?.found) civitaiCount++;
        continue;
      }

      // hash 재사용 정책 (#341): existing.hash 가 있으면 재계산 안 함. 캐시 완전 삭제 후 재동기화 시 강제 재계산.
      const item = {
        filename,
        source,
        hash: existing?.hash || null,
        hashError: null,
        civitai: existing?.civitai || { found: false }
      };

      if (hashNodeAvailable && !item.hash) {
        const hash = await getModelHash(serverUrl, filename, source);
        if (hash) {
          item.hash = hash;
        } else {
          item.hashError = 'Hash calculation failed';
        }
      } else if (!hashNodeAvailable && !item.hash) {
        item.hashError = 'VCC File Hash node not installed';
      }

      if (item.hash && (forceRefresh || !item.civitai?.fetchedAt)) {
        const civitaiData = await fetchCivitaiMetadataByHash(item.hash, apiKey);
        item.civitai = civitaiData;
        if (civitaiData.found) civitaiCount++;
        await delay(rateLimit);
      } else if (item.civitai?.found) {
        civitaiCount++;
      }

      newModels.push(item);
    }

    cache.models = newModels;
    cache.lastMetadataSync = new Date();
    await cache.completeSync();

    console.log(`[ModelSync] Completed: ${val(filenames.length)} checkpoints, ${val(civitaiCount)} with Civitai metadata`);
    return cache;
  } catch (error) {
    logError(`[ModelSync] Error:`, error);
    await cache.failSync(error.message);
    throw error;
  }
};

/**
 * 서버의 모델 캐시 조회 (없으면 두 폴더의 기본 목록만 fetch — #410).
 */
const getServerCheckpoints = async (serverId, serverUrl) => {
  let cache = await ServerModelCache.findOne({ serverId });

  if (!cache) {
    try {
      const models = mergeModelFileEntries([], await getModelFileEntries(serverUrl));

      const hashNodeAvailable = await checkVccFileHashNodeAvailable(serverUrl);

      cache = new ServerModelCache({
        serverId,
        serverUrl,
        models,
        hashNodeAvailable,
        status: 'idle',
        lastFetched: new Date()
      });

      await cache.save();
    } catch (error) {
      throw new Error(`Failed to get model list: ${outsideText(error.message)}`);
    }
  }

  return cache;
};

// #256: stale 감지 임계 — LoRA service 와 동일 정책.
const STALE_FETCHING_MS = 5 * 60 * 1000;

const getSyncStatus = async (serverId) => {
  let cache = await ServerModelCache.findOne({ serverId });

  if (!cache) {
    return {
      status: 'idle',
      progress: { current: 0, total: 0, stage: 'idle' },
      lastFetched: null
    };
  }

  if (cache.status === 'fetching' && cache.updatedAt) {
    const staleMs = Date.now() - new Date(cache.updatedAt).getTime();
    if (staleMs > STALE_FETCHING_MS) {
      cache.status = 'failed';
      cache.errorMessage = `Sync stalled (no progress for ${Math.round(staleMs / 1000)}s)`;
      try {
        await cache.save();
      } catch (e) {
        console.error(`[Model stale cleanup] save error: ${errorMessage(e)}`);
      }
    }
  }

  return {
    status: cache.status,
    progress: cache.progress,
    lastFetched: cache.lastFetched,
    lastMetadataSync: cache.lastMetadataSync,
    hashNodeAvailable: cache.hashNodeAvailable,
    totalModels: cache.models.length,
    modelsWithMetadata: cache.models.filter(m => m.civitai?.found || m.provider?.found).length,
    modelsWithHash: cache.models.filter(m => m.hash).length,
    errorMessage: cache.errorMessage
  };
};

/**
 * 동기화 상태를 idle 로 강제 reset.
 */
const resetSyncStatus = async (serverId) => {
  const cache = await ServerModelCache.findOne({ serverId });
  if (!cache) return null;
  cache.status = 'idle';
  cache.progress = { current: 0, total: 0, stage: 'idle' };
  cache.errorMessage = null;
  await cache.save();
  return cache;
};

/**
 * 검색 / 페이지네이션 / baseModel 필터를 적용한 모델 목록 조회.
 * ComfyUI checkpoint (civitai 메타데이터) + SaaS provider 모델 (provider 메타데이터)
 * 양쪽을 통합 검색.
 *
 * @param {ObjectId} serverId
 * @param {Object} opts
 * @param {string} opts.search — filename / civitai 메타 / provider 메타 통합 검색
 * @param {boolean} opts.hasMetadata — civitai 또는 provider 메타데이터 보유 여부
 * @param {string} opts.baseModel — civitai.baseModel 단일 매칭 (사용자 dropdown 필터용)
 * @param {string[]} opts.allowedBaseModels — civitai.baseModel 다중 매칭
 *   (작업판의 allowedModelTypes 와 매핑 — 필터 활성 시 Civitai 미등록 모델은 제외, #320)
 * @param {string} opts.source — 'checkpoints' | 'diffusion_models' — 작업판 로더 폴더로 한정 (#898)
 */
const searchServerModels = async (serverId, { search, hasMetadata, baseModel, allowedBaseModels, allowedFolders, whitelist, outputFormat, serverType, source, page = 1, limit = 50 } = {}) => {
  const cache = await ServerModelCache.findOne({ serverId });

  if (!cache) {
    return {
      models: [],
      pagination: { current: 1, pages: 0, total: 0 },
      availableBaseModels: [],
      availableFolders: []
    };
  }

  const availableBaseModels = [...new Set(
    cache.models
      .filter(m => m.civitai?.baseModel)
      .map(m => m.civitai.baseModel)
  )].sort();

  let filtered = [...cache.models];

  // source: 작업판의 로더 노드가 읽는 폴더로 한정 (#898). UNETLoader 판에 AIO 체크포인트가 떠서
  // 고르면 value_not_in_list 로 실패하던 것을 막는다. source 가 없는 옛 캐시 항목은 남긴다.
  if (source) {
    filtered = filtered.filter(m => !workboardFilterReason(m, { source }));
  }

  // 편집기의 "허용 모델 폴더" 후보 — 로더 폴더로 좁힌 뒤, 다른 거름 전에 뽑는다 (#1086)
  const availableFolders = foldersOfModels(filtered.map(m => m.filename));

  // 작업판 제한 (utils/workboardModelFilters — 동기화 준비 검사 #1087 과 같은 판정):
  //  - allowedFolders: allowedModelFolders (#1086). 파일 경로로 판단 — Civitai 정보가 없는 모델도 거른다
  //  - allowedBaseModels: allowedModelTypes. 활성 시 civitai 미등록 (baseModel 미상) 모델도 제외 (#320)
  //  - whitelist: modelExposurePolicy='whitelist' + modelWhitelist, filename 정확 매칭 (#198 Phase D)
  // 빈 배열/미설정은 제약 없음.
  filtered = filtered.filter(m => !workboardFilterReason(m, { allowedFolders, allowedBaseModels, whitelist }));

  if (search) {
    const s = search.toLowerCase();
    filtered = filtered.filter(m => {
      const filename = (m.filename || '').toLowerCase();
      const civName = (m.civitai?.name || '').toLowerCase();
      const civDesc = (m.civitai?.description || '').toLowerCase();
      const civTrained = (m.civitai?.trainedWords || []).join(' ').toLowerCase();
      const provName = (m.provider?.name || '').toLowerCase();
      const provDesc = (m.provider?.description || '').toLowerCase();

      return filename.includes(s) ||
             civName.includes(s) ||
             civDesc.includes(s) ||
             civTrained.includes(s) ||
             provName.includes(s) ||
             provDesc.includes(s);
    });
  }

  if (hasMetadata !== undefined) {
    filtered = filtered.filter(m => {
      const has = (m.civitai?.found === true) || (m.provider?.found === true);
      return hasMetadata ? has : !has;
    });
  }

  if (baseModel) {
    filtered = filtered.filter(m => m.civitai?.baseModel === baseModel);
  }

  // outputFormat: provider.outputFormats 기반 필터 (#354).
  // SaaS provider 모델 한정 — ComfyUI checkpoint 는 provider.found=false 라 영향 없음.
  // 미분류(빈 outputFormats) 처리: OpenAI Compatible(로컬 LLM 서버 — vLLM/Ollama/LM Studio)는
  // 모델 id 가 임의(llama/qwen/mistral 등)라 inferOpenAIOutputFormats 가 형식을 못 잡아 항상
  // 빈 배열이 된다. 이를 숨기면 로컬 모델 전체가 작업판에서 사라지므로(회귀) 반드시 노출한다.
  // 공식 OpenAI/Gemini 는 미분류(whisper/tts/embedding 등)를 계속 숨겨 picker 를 깔끔하게 유지.
  if (outputFormat) {
    const showUnclassified = serverType === 'OpenAI Compatible';
    filtered = filtered.filter(m => {
      if (!m.provider?.found) return true;  // ComfyUI checkpoint 등
      const formats = m.provider.outputFormats;
      if (!Array.isArray(formats) || formats.length === 0) return showUnclassified;
      return formats.includes(outputFormat);
    });
  }

  const total = filtered.length;
  const pages = Math.ceil(total / limit);
  const offset = (page - 1) * limit;
  const paginatedModels = filtered.slice(offset, offset + limit);

  return {
    models: paginatedModels,
    pagination: { current: page, pages, total },
    availableBaseModels,
    availableFolders,
    cacheInfo: {
      status: cache.status,
      lastFetched: cache.lastFetched,
      lastMetadataSync: cache.lastMetadataSync,
      hashNodeAvailable: cache.hashNodeAvailable
    }
  };
};

module.exports = {
  getCheckpointFilenames,
  getDiffusionModelFilenames,
  getModelFileEntries,
  mergeModelFileEntries,
  getModelHash,
  checkVccFileHashNodeAvailable,
  getCheckpointHash,
  fetchCivitaiMetadataByHash,
  getCivitaiApiKey,
  syncServerCheckpoints,
  getOpenAIProviderModels,
  getGeminiProviderModels,
  syncServerProviderModels,
  syncServerModels,
  getServerCheckpoints,
  getSyncStatus,
  resetSyncStatus,
  searchServerModels
};
