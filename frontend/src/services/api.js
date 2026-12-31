import axios from 'axios';
import toast from 'react-hot-toast';

export const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// 로그인은 서버가 심은 쿠키로 한다 (#1417) — 화면의 스크립트는 로그인 토큰을 읽지도 싣지도 않는다.
// 대신 모든 요청에 이 헤더를 붙인다: 서버는 이 헤더가 없는 쓰기 요청을 받지 않는다 (다른 사이트가 보낸 요청은 이 헤더를 붙일 수 없다).
export const BROWSER_HEADER = { 'X-VCC-Request': '1' };

// 쿠키는 이 브라우저의 모든 탭이 함께 쓴다 — 다른 탭에서 로그인이 바뀌면 이 탭의 요청도 그 로그인으로 나간다.
// 그래서 이 화면이 아는 로그인의 번호(GET /auth/me 가 준다)를 요청에 싣고, 서버는 번호가 지금의 로그인과 다르면 받지 않는다 (409).
// 번호는 메모리에만 둔다. 알아도 로그인할 수 없는 값이다
let sessionId = null;
export const setSessionId = (id) => { sessionId = typeof id === 'string' && id ? id : null; };
/** 공용 클라이언트를 안 거치는 요청(fetch · 스트리밍)이 실을 헤더 */
export const browserHeaders = () => (sessionId ? { ...BROWSER_HEADER, 'X-VCC-Session': sessionId } : { ...BROWSER_HEADER });

// 서버가 "로그인을 다시 확인하라"고 답했을 때 부를 것 — AuthContext 가 넣는다.
// 401(로그인이 풀렸을 수 있다)과 409 session_changed(다른 탭에서 로그인이 바뀌었다) 모두 서버에 다시 물어 정리한다
let onUnauthorized = null;
export const setUnauthorizedHandler = (handler) => { onUnauthorized = handler; };
/** 공용 클라이언트를 안 거치는 요청(fetch · 스트리밍)이 401 · 409 를 받았을 때도 같은 길로 보낸다 */
export const reportUnauthorized = () => { if (onUnauthorized) onUnauthorized(); };
export const isSessionChanged = (status, body) => status === 409 && body?.code === 'session_changed';

api.interceptors.request.use(
  (config) => {
    // noLogin: 지금의 로그인과 무관한 요청(로그인 시도 · 로그인 여부 확인)에는 번호를 싣지 않는다
    Object.assign(config.headers, config.noLogin ? BROWSER_HEADER : browserHeaders());
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

function deriveErrorMessage(error) {
  // 1. 백엔드가 보낸 message 우선
  const apiMessage = error.response?.data?.message || error.response?.data?.error?.message;
  if (apiMessage) return apiMessage;

  // 2. axios timeout
  if (error.code === 'ECONNABORTED' || /timeout/i.test(error.message || '')) {
    return '서버 응답이 시간 초과되었습니다. 잠시 후 다시 시도해주세요.';
  }

  // 3. 응답 자체가 없는 경우 (네트워크 / CORS / DNS 등)
  if (!error.response) {
    return '서버에 연결할 수 없습니다. 네트워크 상태를 확인해주세요.';
  }

  // 4. status 별 일반 메시지
  const status = error.response.status;
  if (status >= 500) return `서버 오류가 발생했습니다 (HTTP ${status}). 잠시 후 다시 시도해주세요.`;
  if (status === 429) return '요청 횟수가 너무 많습니다. 잠시 후 다시 시도해주세요.';
  if (status === 403) return '권한이 없습니다.';
  if (status === 404) return '요청한 리소스를 찾을 수 없습니다.';
  return `요청 실패 (HTTP ${status})`;
}

/** 오류 알림의 id — 문구가 같으면 같은 알림이다 */
export const errorToastId = (message) => `api-error:${message}`;

api.interceptors.response.use(
  (response) => response,
  (error) => {
    // 401 은 "로그인이 풀렸는지 다시 확인하라"는 신호다 — 여기서 바로 로그인을 지우지 않는다 (#1417).
    // 옛 로그인으로 보낸 요청의 401 이 늦게 와도, 다시 물었을 때 로그인돼 있으면 아무 일도 없다.
    // noLogin: 지금의 로그인과 무관한 요청(로그인 시도 · 로그인 여부 확인 자체)은 이 신호로 보지 않는다
    if (error.response?.status === 401 && !error.config?.noLogin) reportUnauthorized();
    // 다른 탭에서 로그인이 바뀌었다 — 다시 확인하는 쪽이 화면을 정리한다. 여기서 따로 알리지 않는다
    if (isSessionChanged(error.response?.status, error.response?.data)) {
      reportUnauthorized();
      return Promise.reject(error);
    }

    // 같은 문구의 알림은 하나만 둔다 (#1298) — 서버가 내려가 있으면 주기적으로 다시 읽는 화면(채팅 응답 대기 ·
    // 작업 히스토리 등)이 읽을 때마다 같은 알림을 쌓는다. id 가 같으면 새로 쌓지 않고 있던 알림을 갱신한다
    // skipErrorToast: 화면이 결과를 스스로 알리는 요청은 여기서 알리지 않는다 (요청 설정에 넣는다).
    // 화면이 사라진 뒤에 온 실패가 다른 화면에 알림으로 뜨거나, 같은 실패가 두 번 알려지지 않게 한다
    if (error.config?.skipErrorToast) return Promise.reject(error);

    const message = deriveErrorMessage(error);
    toast.error(message, { id: errorToastId(message) });

    return Promise.reject(error);
  }
);

export const authAPI = {
  // 로그인돼 있는지 묻는다 — 401 은 '아니다'라는 답이지 다시 확인할 신호가 아니다
  getProfile: () => api.get('/auth/me', { noLogin: true, skipErrorToast: true }),
  // 실패는 AuthContext 가 알린다 (로그인 상태를 지우지 않고)
  logout: () => api.post('/auth/logout', undefined, { skipErrorToast: true }),
  // 로그인 전 화면이 묻는다 — 지금의 로그인과 무관하고, 실패해도 알리지 않는다 (#1416)
  getStatus: () => api.get('/auth/status', { skipErrorToast: true, noLogin: true }),
  signup: (data) => api.post('/auth/signup', data),
  signin: (data) => api.post('/auth/signin', data, { noLogin: true }),
  checkEmail: (email) => api.get(`/auth/check-email/${encodeURIComponent(email)}`),
  checkNickname: (nickname) => api.get(`/auth/check-nickname/${encodeURIComponent(nickname)}`),
  requestPasswordReset: (email) => api.post('/auth/forgot-password', { email }),
  // 토큰은 본문으로 보낸다 — 주소에 실으면 서버 · 프록시의 로그에 남는다 (#1402)
  // 재설정 화면이 결과를 스스로 알린다 (만료 · 지금 확인할 수 없음 · 제출 실패) — 공용 오류 알림은 띄우지 않는다
  verifyResetToken: (token) => api.post('/auth/verify-reset-token', { token }, { skipErrorToast: true }),
  resetPassword: (data) => api.post('/auth/reset-password', data, { skipErrorToast: true })
};

export const userAPI = {
  getProfile: () => api.get('/users/profile'),
  updateProfile: (data) => api.put('/users/profile', data),
  changePassword: (data) => api.put('/users/password', data), // #663
  getStats: () => api.get('/users/stats'),
  deleteAccount: () => api.delete('/users/account'),
};

export const workboardAPI = {
  getAll: (params) => api.get('/workboards', { params }),
  getById: (id) => api.get(`/workboards/${id}`),
  getByIdAdmin: (id) => api.get(`/workboards/admin/${id}`), // 관리자 전용 - workflowData 포함
  installNode: (serverId, installId) => api.post('/workboards/install-node', { serverId, installId }), // #609 P4
  installStatus: (serverId, uiId) => api.get('/workboards/install-status', { params: { serverId, uiId } }),
  rebootComfyUI: (serverId) => api.post('/workboards/reboot-comfyui', { serverId }),
  create: (data) => api.post('/workboards', data),
  update: (id, data) => api.put(`/workboards/${id}`, data),
  delete: (id) => api.delete(`/workboards/${id}`),
  deactivate: (id) => api.patch(`/workboards/${id}/deactivate`),
  activate: (id) => api.patch(`/workboards/${id}/activate`),
  duplicate: (id, data) => api.post(`/workboards/${id}/duplicate`, data),
  getStats: (id) => api.get(`/workboards/${id}/stats`),
  getLoraModels: (id) => api.get(`/workboards/${id}/lora-models`),
  refreshLoraModels: (id) => api.post(`/workboards/${id}/lora-models/refresh`),
  export: (id) => api.get(`/workboards/${id}/export`),
  import: (data, serverId) => api.post('/workboards/import', { data, serverId }),
  // ComfyUI 워크플로 변환 (#607/#608)
  analyzeWorkflow: (workflow, serverId) => api.post('/workboards/analyze-workflow', { workflow, serverId }),
  draftFromWorkflow: (workflow, serverId) => api.post('/workboards/draft-from-workflow', { workflow, serverId }),
  resolveNodes: (serverId, nodes) => api.post('/workboards/resolve-nodes', { serverId, nodes }),
  // 즐겨찾기 (#1216) — 대시보드 "즐겨찾기 작업판"
  getFavorites: () => api.get('/workboards/favorites'),
  toggleFavorite: (id) => api.post(`/workboards/${id}/favorite`),
};

export const jobAPI = {
  create: (data) => api.post('/jobs/generate', data),
  createPromptJob: (data) => api.post('/jobs/generate-prompt', data),
  getMy: (params) => api.get('/jobs/my', { params }),
  getById: (id) => api.get(`/jobs/${id}`),
  delete: (id, deleteContent) => api.delete(`/jobs/${id}`, {
    params: { deleteContent },
  }),
  retry: (id) => api.post(`/jobs/${id}/retry`),
  cancel: (id) => api.post(`/jobs/${id}/cancel`),
  updateMemo: (id, memo) => api.patch(`/jobs/${id}/memo`, { memo }),   // #879
  bulkDelete: (ids, deleteContent) => api.post('/jobs/bulk-delete', { ids, deleteContent }),   // #902
  getQueueStats: () => api.get('/jobs/queue/stats'),
};

// 채팅 화면 (#1288). 메시지 전송은 SSE 라 services/streamChat 의 streamChatMessage 로 보낸다
export const chatAPI = {
  getWorkboards: () => api.get('/chat/workboards'),
  getSessions: (params) => api.get('/chat/sessions', { params }),
  getSession: (id) => api.get(`/chat/sessions/${id}`),
  getSessionJobs: (id) => api.get(`/chat/sessions/${id}/jobs`),
  renameSession: (id, title) => api.patch(`/chat/sessions/${id}`, { title }),
  deleteSession: (id) => api.delete(`/chat/sessions/${id}`),
};

// LLM 대화 히스토리 (#373)
export const conversationAPI = {
  getMy: (params) => api.get('/conversations/my', { params }),
  getById: (id) => api.get(`/conversations/${id}`),
  delete: (id) => api.delete(`/conversations/${id}`),
  getAll: (params) => api.get('/conversations/all', { params }),
};

// 텍스트 콘텐츠 — UploadedText (직접 작성) / GeneratedText (대화에서 저장) (#387)
export const textAPI = {
  // 직접 작성
  getUploaded: (params) => api.get('/texts/uploaded', { params }),
  getUploadedById: (id) => api.get(`/texts/uploaded/${id}`),
  createUploaded: (data) => api.post('/texts/uploaded', data),
  updateUploaded: (id, data) => api.patch(`/texts/uploaded/${id}`, data),
  deleteUploaded: (id) => api.delete(`/texts/uploaded/${id}`),
  // 대화에서 저장
  getGenerated: (params) => api.get('/texts/generated', { params }),
  getGeneratedById: (id) => api.get(`/texts/generated/${id}`),
  createGenerated: (data) => api.post('/texts/generated', data),
  updateGenerated: (id, data) => api.patch(`/texts/generated/${id}`, data),
  deleteGenerated: (id) => api.delete(`/texts/generated/${id}`),
};

export const imageAPI = {
  upload: (formData) => api.post('/images/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  getUploaded: (params) => api.get('/images/uploaded', { params }),
  getGenerated: (params) => api.get('/images/generated', { params }),
  getUploadedById: (id) => api.get(`/images/uploaded/${id}`),
  getGeneratedById: (id) => api.get(`/images/generated/${id}`),
  // 첨부로 쓸 수 있는 미디어를 id 로 다시 읽는다 (#1419). type 은 image · video · audio, ids 는 한 번에 50개까지.
  // 화면은 utils/attachedMedia 를 거쳐 부른다 (나눠 청하기 · 찾지 못한 id 처리가 거기 있다)
  getAttachments: (type, ids) => api.get('/images/attachments', { params: { type, ids: ids.join(',') } }),
  updateUploaded: (id, data) => api.put(`/images/uploaded/${id}`, data),
  updateGenerated: (id, data) => api.put(`/images/generated/${id}`, data),
  deleteUploaded: (id) => api.delete(`/images/uploaded/${id}`),
  deleteGenerated: (id, deleteJob) => api.delete(`/images/generated/${id}`, {
    params: { deleteJob },
  }),
  getStats: () => api.get('/images/stats'),
  downloadGenerated: (id) => api.post(`/images/generated/${id}/download`, {}, {
    responseType: 'blob',
  }),
  // 참조 비디오 업로드 (#753)
  uploadVideo: (formData) => api.post('/images/upload-video', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  getUploadedVideos: (params) => api.get('/images/uploaded-videos', { params }),
  deleteUploadedVideo: (id) => api.delete(`/images/uploaded-videos/${id}`),
  // 참조 오디오 업로드 (#772)
  uploadAudio: (formData) => api.post('/images/upload-audio', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  getUploadedAudios: (params) => api.get('/images/uploaded-audios', { params }),
  deleteUploadedAudio: (id) => api.delete(`/images/uploaded-audios/${id}`),
  getVideos: (params) => api.get('/images/videos', { params }),
  getVideoById: (id) => api.get(`/images/videos/${id}`),
  // 생성 오디오 (#805)
  getAudios: (params) => api.get('/images/audios', { params }),
  downloadAudio: (id) => api.post(`/images/audios/${id}/download`, {}, { responseType: 'blob' }),
  getAudioById: (id) => api.get(`/images/audios/${id}`),
  updateAudio: (id, data) => api.put(`/images/audios/${id}`, data),
  deleteAudio: (id, deleteJob) => api.delete(`/images/audios/${id}`, { params: { deleteJob } }),
  updateVideo: (id, data) => api.put(`/images/videos/${id}`, data),
  deleteVideo: (id, deleteJob) => api.delete(`/images/videos/${id}`, {
    params: { deleteJob },
  }),
  downloadVideo: (id) => api.post(`/images/videos/${id}/download`, {}, {
    responseType: 'blob',
  }),
  bulkDelete: (items, deleteJob) => api.post('/images/bulk-delete', { items, deleteJob }),
  // filters 에는 목록 응답이 준 대상 지문(expectedDigest)이 들어간다 — utils/bulkDeleteByFilter (#1314)
  bulkDeleteByFilter: (type, filters) => api.post('/images/bulk-delete-by-filter', { type, ...filters }),
};

export const adminAPI = {
  getUsers: (params) => api.get('/admin/users', { params }),
  deleteUser: (id) => api.delete(`/admin/users/${id}`),
  approveUser: (id) => api.post(`/admin/users/${id}/approve`),
  rejectUser: (id) => api.post(`/admin/users/${id}/reject`),
  getStats: () => api.get('/admin/stats'),
  getJobs: (params) => api.get('/admin/jobs', { params }),
  // 데이터 정합성 (#662 P2)
  getIntegrity: (params) => api.get('/admin/integrity', { params }),
  cleanupOwnerOrphans: (apply) => api.post('/admin/integrity/cleanup-owner-orphans', { apply }),
  // 작업 히스토리를 원본(작업 · 대화 · 실행)에 다시 맞춘다 (#1348)
  rebuildHistory: () => api.post('/admin/integrity/rebuild-history'),
  // LoRA 설정 API
  getLoraSettings: () => api.get('/admin/settings/lora'),
  updateLoraSettings: (data) => api.put('/admin/settings/lora', data),
};

export const backupAPI = {
  create: () => api.post('/admin/backup'),
  getStatus: (id) => api.get(`/admin/backup/status/${id}`),
  getLockStatus: () => api.get('/admin/backup/lock-status'),
  download: (id) => api.get(`/admin/backup/download/${id}`, { responseType: 'blob' }),
  // signed URL 발급. 클라이언트는 받은 url 로 직접 navigate 해 브라우저 네이티브 스트림 다운로드 (#241).
  getSignedDownloadUrl: (id) => api.post(`/admin/backup/${id}/signed-url`),
  list: (params) => api.get('/admin/backup/list', { params }),
  delete: (id) => api.delete(`/admin/backup/${id}`),
  validate: (file) => {
    const formData = new FormData();
    formData.append('backup', file);
    return api.post('/admin/backup/restore/validate', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },
  restore: (data) => api.post('/admin/backup/restore', data),
  getRestoreStatus: (id) => api.get(`/admin/backup/restore/status/${id}`),
  listRestores: (params) => api.get('/admin/backup/restore/list', { params }),
  // 서버사이드 복원 (업로드 우회 #634)
  listServerBackupFiles: () => api.get('/admin/backup/restore/server-files'),
  validateServerBackup: (fileName) => api.post('/admin/backup/restore/server-validate', { fileName }),
};

export const serverAPI = {
  getServers: (params) => api.get('/servers', { params }),
  getServer: (id) => api.get(`/servers/${id}`),
  createServer: (data) => api.post('/servers', data),
  updateServer: (id, data) => api.put(`/servers/${id}`, data),
  deleteServer: (id) => api.delete(`/servers/${id}`),
  checkServerHealth: (id) => api.post(`/servers/${id}/health-check`),
  checkAllServersHealth: () => api.post('/servers/health-check/all'),
  getCheckpointModels: (id, params) => api.get(`/servers/${id}/models`, { params }),
  // 모델 메타데이터 API (Phase E1+ - ServerModelCache 기반 detailed 응답)
  getDetailedModels: (id, params) => api.get(`/servers/${id}/models`, { params: { ...params, detailed: true } }),
  syncModels: (id, options = {}) => api.post(`/servers/${id}/models/sync`, options),
  getModelsSyncStatus: (id) => api.get(`/servers/${id}/models/status`),
  resetModelsSync: (id) => api.post(`/servers/${id}/models/sync/reset`),
  clearModelCache: (id) => api.delete(`/servers/${id}/models/cache`),
  // LoRA 메타데이터 API
  getLoras: (id, params) => api.get(`/servers/${id}/loras`, { params }),
  syncLoras: (id, options = {}) => api.post(`/servers/${id}/loras/sync`, options),
  getLorasSyncStatus: (id) => api.get(`/servers/${id}/loras/status`),
  resetLorasSync: (id) => api.post(`/servers/${id}/loras/sync/reset`),
  clearLoraCache: (id) => api.delete(`/servers/${id}/loras/cache`),
};

// 사용자 그룹 (#198)
export const groupAPI = {
  getMyGroups: () => api.get('/groups/me'),
  getAll: () => api.get('/groups'),
  getById: (id) => api.get(`/groups/${id}`),
  create: (data) => api.post('/groups', data),
  update: (id, data) => api.put(`/groups/${id}`, data),
  delete: (id) => api.delete(`/groups/${id}`),
  setMember: (id, userId, action = 'add') => api.post(`/groups/${id}/members`, { userId, action }),
};

// 프롬프트 가이드 (#766) — 소유자 없는 전역 문서. 조회는 인증 사용자, 변경은 admin.
// getAll 응답에는 content 가 없다 (본문 41K 자 회피) — contentLength 만 온다.
export const promptGuideAPI = {
  getAll: (includeInactive = false) =>
    api.get('/prompt-guides', { params: includeInactive ? { includeInactive: 'true' } : {} }),
  getById: (id) => api.get(`/prompt-guides/${id}`),
  create: (data) => api.post('/prompt-guides', data),
  update: (id, data) => api.put(`/prompt-guides/${id}`, data),
  delete: (id) => api.delete(`/prompt-guides/${id}`),
};

// 모델 라이선스 (#1073) — 조회·판정은 인증 사용자, 변경은 admin. 판정은 서버만 한다
export const modelLicenseAPI = {
  getAll: () => api.get('/model-licenses'),
  resolve: (filename) => api.get('/model-licenses/resolve', { params: { filename } }),
  create: (data) => api.post('/model-licenses', data),
  update: (id, data) => api.put(`/model-licenses/${id}`, data),
  delete: (id) => api.delete(`/model-licenses/${id}`),
};

export const promptDataAPI = {
  getAll: (params) => api.get('/prompt-data', { params }),
  getById: (id) => api.get(`/prompt-data/${id}`),
  create: (data) => api.post('/prompt-data', data),
  update: (id, data) => api.put(`/prompt-data/${id}`, data),
  delete: (id) => api.delete(`/prompt-data/${id}`),
  use: (id) => api.post(`/prompt-data/${id}/use`),
};

export const updatelogAPI = {
  get: (majorVersion) => api.get(`/updatelog/${majorVersion}`),
  // 버전 업데이트 공지 (#999)
  notice: () => api.get('/updatelog/notice'),
  markNoticeSeen: () => api.post('/updatelog/notice/seen'),
};

export const projectAPI = {
  getAll: (params) => api.get('/projects', { params }),
  export: (id) => api.get(`/projects/${id}/export`), // admin 전용 (#404)
  import: (payload) => api.post('/projects/import', payload), // admin 전용 (#404 P1)
  getById: (id) => api.get(`/projects/${id}`),
  getByTag: (tagId) => api.get(`/projects/by-tag/${tagId}`),
  create: (data) => api.post('/projects', data),
  update: (id, data) => api.put(`/projects/${id}`, data),
  delete: (id) => api.delete(`/projects/${id}`),
  toggleFavorite: (id) => api.post(`/projects/${id}/favorite`),
  getImages: (id, params) => api.get(`/projects/${id}/images`, { params }),
  getPromptData: (id, params) => api.get(`/projects/${id}/prompt-data`, { params }),
  getJobs: (id, params) => api.get(`/projects/${id}/jobs`, { params }),
  getFavorites: () => api.get('/projects/favorites'),
  // 작업판 멤버십 (#396)
  getWorkboards: (id) => api.get(`/projects/${id}/workboards`),
  addWorkboard: (id, workboardId) => api.post(`/projects/${id}/workboards/${workboardId}`),
  removeWorkboard: (id, workboardId) => api.delete(`/projects/${id}/workboards/${workboardId}`),
  // 프로젝트 컨텍스트로 실행된 LLM 대화 (#396)
  getConversations: (id, params) => api.get(`/projects/${id}/conversations`, { params }),
};

// 프로젝트 종속 파이프라인 (#397)
export const pipelineAPI = {
  list: (projectId) => api.get(`/projects/${projectId}/pipelines`),
  get: (projectId, pipelineId) => api.get(`/projects/${projectId}/pipelines/${pipelineId}`),
  create: (projectId, data) => api.post(`/projects/${projectId}/pipelines`, data),
  update: (projectId, pipelineId, data) => api.patch(`/projects/${projectId}/pipelines/${pipelineId}`, data),
  delete: (projectId, pipelineId) => api.delete(`/projects/${projectId}/pipelines/${pipelineId}`),
};

// 파이프라인 실행 영속 (#407)
export const pipelineRunAPI = {
  list: (projectId, params) => api.get(`/projects/${projectId}/pipeline-runs`, { params }),
  get: (projectId, runId) => api.get(`/projects/${projectId}/pipeline-runs/${runId}`),
  start: (projectId, data) => api.post(`/projects/${projectId}/pipeline-runs`, data),
  retry: (projectId, runId, data) => api.post(`/projects/${projectId}/pipeline-runs/${runId}/retry`, data),
  delete: (projectId, runId) => api.delete(`/projects/${projectId}/pipeline-runs/${runId}`),
};

// 작업 절차 (#952) — 운영자가 작업판을 정형화한 공유 자산. 목록·실행은 그룹, 변경은 admin.
// list/get 에 { view: 'manage' } 를 주면 편집기용 전체 정의 (admin 전용)
export const sequenceAPI = {
  list: (params) => api.get('/sequences', { params }),
  get: (id, params) => api.get(`/sequences/${id}`, { params }),
  create: (data) => api.post('/sequences', data),
  update: (id, data) => api.patch(`/sequences/${id}`, data),
  delete: (id) => api.delete(`/sequences/${id}`),
  // 편집 중인 단계 구성의 입력 출처(노출·잠금·앞 단계) — 분류는 서버가 계산한다 (#953)
  previewInputs: (steps) => api.post('/sequences/preview-inputs', { steps }),
};

// 작업 절차 문서 (#952) — 소유자 없는 문서, 전부 admin 전용. list 응답에는 본문이 없다.
export const sequenceDocAPI = {
  list: () => api.get('/sequence-docs'),
  get: (id) => api.get(`/sequence-docs/${id}`),
  create: (data) => api.post('/sequence-docs', data),
  update: (id, data) => api.put(`/sequence-docs/${id}`, data),
  delete: (id) => api.delete(`/sequence-docs/${id}`),
};

// 작업 절차 실행 기록 (#952) — 본인 것만
export const sequenceRunAPI = {
  list: (params) => api.get('/sequence-runs', { params }),
  get: (runId) => api.get(`/sequence-runs/${runId}`),
  start: (data) => api.post('/sequence-runs', data),
  retry: (runId, data) => api.post(`/sequence-runs/${runId}/retry`, data),
  delete: (runId) => api.delete(`/sequence-runs/${runId}`),
};

// 통합 작업 히스토리 (#1348) — 생성 작업 · 대화 · 채팅 · 파이프라인 실행을 한 목록으로
export const historyAPI = {
  list: (params) => api.get('/history', { params }),
  counts: (params) => api.get('/history/counts', { params }),
  // 고른 것을 한 번에 지운다 — items: [{ kind, id }] (200개까지), deleteContent: 생성 작업의 결과물도 지울지
  bulkDelete: (items, deleteContent = false) => api.post('/history/bulk-delete', { items, deleteContent }),
};

// 대시보드 위젯 전용 집계 (#453)
export const dashboardAPI = {
  getActivePipelineRuns: () => api.get('/dashboard/active-pipeline-runs'),
  getMediaTrend: (days = 7) => api.get('/dashboard/media-trend', { params: { days } }),
  getWorkboardUsage: (limit = 4) => api.get('/dashboard/workboard-usage', { params: { limit } }),
  // 작업 히스토리 통합 피드 — 전역(전 프로젝트) 파이프라인 런
  getAllPipelineRuns: (params) => api.get('/dashboard/pipeline-runs', { params }),
};

export const apiKeyAPI = {
  getAll: () => api.get('/apikeys'),
  create: (data) => api.post('/apikeys', data),
  revoke: (id) => api.delete(`/apikeys/${id}`),
};

export const tagAPI = {
  getAll: (params) => api.get('/tags', { params }),
  create: (data) => api.post('/tags', data),
  update: (id, data) => api.put(`/tags/${id}`, data),
  delete: (id) => api.delete(`/tags/${id}`),
  search: (params) => api.get('/tags/search', { params }),
  getMy: () => api.get('/tags/my'),
  // 세계관 역할 태그 — 없으면 자동 생성 (#396)
  getWorldview: () => api.get('/tags/worldview'),
  // 시스템 프롬프트 역할 태그 — 없으면 자동 생성 (#400)
  getSystemPrompt: () => api.get('/tags/system-prompt'),
  // 임의 name 으로 lookup / 자동 생성 — builtin / custom 무관
  getByName: (name) => api.get(`/tags/by-name/${encodeURIComponent(name)}`),
};

export default api;
