import { useQuery } from '@tanstack/react-query';
import { lookupAttachedMedia } from '../utils/attachedMedia';

const NONE = new Map();

/**
 * 저장된 첨부를 그리는 화면이 쓴다 (#1419) — 적힌 id 의 미디어를 지금 읽어 온다.
 * 대화 메시지 같은 기록에는 첨부의 id 와 그때의 주소가 함께 적혀 있는데, 그 주소는 그리지 않는다.
 *
 * @param {'image'|'video'|'audio'} type
 * @param {Array<string>} ids 기록에 적힌 미디어 id
 * @returns {Map<string, object>} id(소문자) → 미디어 문서. 읽는 중인 id · 찾지 못한 id(지워졌다 · 내가 첨부할 수 있는 것이 아니다)는 없다
 */
export function useAttachedMedia(type, ids) {
  const wanted = [...new Set((ids || []).filter(Boolean).map((id) => String(id).toLowerCase()))].sort();
  const { data } = useQuery({
    queryKey: ['attachedMedia', type, wanted],
    queryFn: () => lookupAttachedMedia(type, wanted),
    enabled: wanted.length > 0,
  });
  return data || NONE;
}

export default useAttachedMedia;
