// 채팅에서도 작업판 선택기와 같은 범위만 검색한다. 모델에 넘기는 값은 캐시의 실제 파일명이다.
const { searchServerModels } = require('./modelMetadataService');
const { buildWorkboardModelFilters } = require('../utils/workboardModelFilters');
const { normalizeModelPath } = require('../utils/modelPath');

const PAGE_SIZE = 10;
const stem = (name) => name.replace(/\.(safetensors|ckpt|gguf|pt|pth|bin)$/i, '');
const compact = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// 짧은 이름과 버전 번호를 다른 모델로 자동 교정하지 않는다.
function oneTypo(a, b) {
  if (a.length < 6 || Math.abs(a.length - b.length) > 1) return false;
  if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function rank({ filename, civitai, provider }, path, query) {
  if (!query) return 1;
  if (filename === path) return 100;
  const full = filename.replace(/\\/g, '/');
  if (full === path) return 99;
  if (full.toLowerCase() === path.toLowerCase()) return 95;
  const base = full.split('/').pop();
  if (base.toLowerCase() === path.toLowerCase()) return 90;
  const name = compact(stem(base));
  const relative = compact(stem(full));
  if (name === query || relative === query) return 85;
  const aliases = [civitai?.name, provider?.name].filter(Boolean).map(compact);
  if (aliases.includes(query)) return 80;
  if ([name, relative, ...aliases].some(s => s.includes(query))) {
    // v1 검색에 v10만 남아도 자동으로 다른 버전을 선택하지 않는다.
    return /[0-9]/.test(query) ? 40 : 70;
  }
  if (oneTypo(query, name) || oneTypo(query, relative)) return 60;
  return 0;
}

async function findModels(wb, { query = '', page = 1 } = {}) {
  const field = (wb.additionalInputFields || []).find(f => f?.type === 'baseModel');
  if (!field) return { error: '이 작업판에는 베이스 모델 검색 칸이 없습니다. get_workboard에서 선택지를 확인하세요.' };
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || typeof query !== 'string' || query.length > 512) {
    return { error: '검색어는 512자 이하, 페이지는 양의 정수로 지정하세요.' };
  }
  const path = query.trim() ? normalizeModelPath(query).path : '';
  const key = path && compact(stem(path));
  if (query.trim() && !key) return { error: '모델명이나 상대 경로를 입력하세요.' };
  const { serverType, _id } = wb.serverId;
  // searchServerModels는 캐시 전체를 읽고 마지막에 잘라낸다. 페이지를 나누기 전에 순위를 매긴다.
  const { models } = await searchServerModels(_id, {
    ...buildWorkboardModelFilters(wb, serverType),
    serverType, outputFormat: wb.outputFormat, limit: Number.MAX_SAFE_INTEGER,
  });
  const byName = new Map();
  for (const model of models) {
    if (!model.filename) continue;
    const score = rank(model, path, key);
    if (score > (byName.get(model.filename) || 0)) byName.set(model.filename, score);
  }
  const ranked = Array.from(byName, ([filename, score]) => ({ filename, score }))
    .sort((a, b) => b.score - a.score || a.filename.localeCompare(b.filename));
  const best = ranked[0];
  const unique = best && best.score !== ranked[1]?.score;
  const match = unique && (best.score >= 85 || (best.score >= 60 && key.length >= 4 && ranked.length === 1))
    ? best.filename : null;
  const start = (page - 1) * PAGE_SIZE;
  return {
    field: field.name, match, page, total: ranked.length,
    models: ranked.slice(start, start + PAGE_SIZE).map(m => m.filename),
    ...(models.length ? {} : { note: '사용 가능한 모델 목록이 비어 있습니다. 서버 모델 동기화를 확인하세요.' }),
  };
}

module.exports = { findModels };
