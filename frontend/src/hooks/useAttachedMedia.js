import { useQuery } from '@tanstack/react-query';
import { lookupAttachedMedia } from '../utils/attachedMedia';

const NONE = new Map();

/** 첨부 조회의 캐시 키 — 같은 id 묶음이면 순서 · 대소문자 · 겹침과 무관하게 같은 키다 */
export function attachedMediaKey(type, ids) {
  const wanted = [...new Set((ids || []).filter(Boolean).map((id) => String(id).toLowerCase()))].sort();
  return ['attachedMedia', type, wanted];
}

/**
 * 저장된 첨부를 그리는 화면이 쓴다 (#1419) — 적힌 id 의 미디어를 지금 읽어 온다.
 * 대화 메시지 같은 기록에는 첨부의 id 와 그때의 주소가 함께 적혀 있는데, 그 주소는 그리지 않는다.
 * 첫 답이 오기 전에는 primeAttachedMedia 가 넣어 둔 미리보기가 있을 수 있다 (#1483).
 *
 * @param {'image'|'video'|'audio'} type
 * @param {Array<string>} ids 기록에 적힌 미디어 id
 * @returns {Map<string, object>} id(소문자) → 미디어 문서. 읽는 중인 id · 찾지 못한 id(지워졌다 · 내가 첨부할 수 있는 것이 아니다)는 없다
 */
export function useAttachedMedia(type, ids) {
  const queryKey = attachedMediaKey(type, ids);
  const wanted = queryKey[2];
  const { data } = useQuery({
    queryKey,
    queryFn: () => lookupAttachedMedia(type, wanted),
    enabled: wanted.length > 0,
  });
  return data || NONE;
}

/**
 * 방금 보낸 첨부의 미리보기를 그 id 묶음의 조회 자리에 처음 값으로 넣어 둔다 (#1483 — 채팅 화면이 보낸 직후에 부른다).
 * 같은 id 묶음을 그리는 말풍선은 첫 답이 오기 전에도 그림을 그리고, 보낸 직후의 줄이 저장본의 줄로 바뀌어도 같은 자리를 읽는다.
 * - 미리보기 주소는 부르는 화면이 올리거나 고르면서 서버에게 받은 것이어야 한다. 저장된 메시지에 적힌 주소를 넣지 않는다 (#1419)
 * - 묵은 값으로 넣는다 (updatedAt 0) — 그 자리를 읽는 화면이 뜨면 곧바로 다시 읽고, 답이 오면 답으로 바뀐다
 *   (답에 없는 id 는 사라진다). 다시 읽기가 실패하면 미리보기가 남는다
 * - 그 자리에 이미 값(답 또는 앞서 넣은 미리보기)이 있으면 넣지 않는다
 * - 캐시에서 걷히면(아무도 읽지 않은 채 시간이 지나면) 미리보기도 함께 걷힌다
 * - 보낸 것이 서버에 받아들여지지 않았으면 dropPrimedAttachedMedia 로 걷는다 — 그 이미지를 그리는 다른 화면에 남기지 않는다
 *
 * @param {import('@tanstack/react-query').QueryClient} queryClient
 * @param {'image'|'video'|'audio'} type
 * @param {Array<{ id: string, url?: string }>} entries 보낸 첨부 전부 — 키는 모든 id 로, 미리보기는 주소가 있는 것만
 * @returns {{ queryKey: Array, previews: Map }|null} 넣은 것 (넣지 않았으면 null) — dropPrimedAttachedMedia 에 넘긴다
 */
export function primeAttachedMedia(queryClient, type, entries) {
  const list = (entries || []).filter((e) => e && e.id);
  const queryKey = attachedMediaKey(type, list.map((e) => e.id));
  const previews = new Map();
  for (const e of list) {
    if (typeof e.url === 'string' && e.url) previews.set(String(e.id).toLowerCase(), { _id: String(e.id), url: e.url });
  }
  if (previews.size === 0 || queryClient.getQueryData(queryKey) !== undefined) return null;
  queryClient.setQueryData(queryKey, previews, { updatedAt: 0 });
  return { queryKey, previews };
}

/**
 * primeAttachedMedia 가 넣은 미리보기를 걷는다 — 그 자리가 아직 그 미리보기일 때만 (답이 와서 바뀌었으면 답을 둔다).
 * 그 자리를 읽고 있는 화면이 있으면 자리를 처음 상태로 되돌린다 — 그 화면은 곧바로 미리보기를 내리고 다시 읽는다
 * (지우기만 하면 읽던 화면에 남는다). 읽는 화면이 없으면 자리를 지운다 (되돌리기만 하면 빈 자리가 캐시에서 걷히지 않는다).
 * @param {import('@tanstack/react-query').QueryClient} queryClient
 * @param {{ queryKey: Array, previews: Map }|null} primed primeAttachedMedia 가 돌려준 것
 * @returns {boolean} 걷었는가
 */
export function dropPrimedAttachedMedia(queryClient, primed) {
  if (!primed || queryClient.getQueryData(primed.queryKey) !== primed.previews) return false;
  const query = queryClient.getQueryCache().find({ queryKey: primed.queryKey, exact: true });
  if (query && query.getObserversCount() > 0) queryClient.resetQueries({ queryKey: primed.queryKey, exact: true });
  else queryClient.removeQueries({ queryKey: primed.queryKey, exact: true });
  return true;
}

export default useAttachedMedia;
