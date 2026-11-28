/**
 * 작업 히스토리: 따로 받아 온 여러 기록을 시간순 한 목록으로 합친다 (#1317).
 *
 * 생성 작업 · 대화 · 파이프라인 실행은 각각 "최신 N건"씩 따로 받아 온다. 기록마다 밀도가 달라서,
 * 그냥 합치면 "이틀치 작업 + 석 달치 대화"가 한 목록에 들어간다. 그 사이의 작업(N+1번째부터)은
 * 아직 받지 않았으므로 빠져 있고, 더 불러오면 이미 보이던 옛 항목 **위로** 끼어들어 목록이 다시 섞인다.
 *
 * 그래서 **모든 기록이 빠짐없이 받아진 구간까지만** 보여 준다:
 * 더 받을 것이 남은 기록마다 "받아 온 것 중 가장 오래된 시각"을 구하고, 그 가운데 가장 최근 시각을 경계로 삼는다.
 * 경계보다 오래된 항목은 받아 놓고도 보이지 않다가, 다른 기록이 거기까지 불러와지면 보인다.
 * 이렇게 하면 "더 보기"는 언제나 목록 **아래에** 덧붙는다.
 *
 * @param {Array<{ items: Array<{ time: Date|number }>, hasMore: boolean }>} sources
 *   기록마다: 받아 온 항목(순서 무관)과, 서버에 더 남아 있는지
 * @returns {{ items: Array, hasMore: boolean, held: number, loadNext: boolean[] }}
 *   items: 보여 줄 항목 (최신순). hasMore: 더 불러올 것이 있는가. held: 받아 놓고 아직 안 보이는 항목 수.
 *   loadNext: "더 보기" 때 다음 페이지를 받을 기록 (sources 와 같은 순서)
 */
export function mergeHistory(sources) {
  const list = Array.isArray(sources) ? sources : [];
  const all = list.flatMap((s) => (Array.isArray(s?.items) ? s.items : []));
  // time 은 Date 일 수도 숫자일 수도 있다 (화면은 Date 를 쓴다) — 숫자로 바꿔 견준다
  const stamp = (item) => Number(item?.time);
  const sorted = [...all].sort((a, b) => stamp(b) - stamp(a));

  // 더 받을 것이 남은 기록의 "가장 오래된 시각" 가운데 가장 최근 것이 경계다
  let boundary = -Infinity;
  let hasMore = false;
  const reach = list.map((source) => {
    if (!source?.hasMore) return null;
    hasMore = true;
    const times = (Array.isArray(source.items) ? source.items : []).map(stamp).filter((t) => Number.isFinite(t));
    // 더 남았다는데 받은 것이 없으면 어디까지 받았는지 알 수 없다 — 아무것도 확정하지 못한다
    const oldest = times.length ? Math.min(...times) : Infinity;
    boundary = Math.max(boundary, oldest);
    return oldest;
  });

  // 경계와 **같은** 시각의 항목은 아직 보여 주지 않는다. 경계를 만든 기록의 다음 페이지에 같은 시각의
  // 항목이 더 있을 수 있고, 그것이 나중에 들어오면 이미 보이던 같은 시각의 항목 사이에 끼어든다
  const items = sorted.filter((i) => stamp(i) > boundary);
  // 경계를 만든(가장 덜 내려간) 기록만 더 받으면 목록이 아래로 늘어난다. 이미 멀리 내려간 기록은 받지 않는다
  const loadNext = reach.map((oldest) => oldest !== null && oldest >= boundary);
  return { items, hasMore, held: sorted.length - items.length, loadNext };
}

/** 한 번에 받아 오는 건수 — 기록마다 이만큼씩 페이지로 받는다 */
export const HISTORY_PAGE_SIZE = 20;

/**
 * 다음에 받을 페이지 번호. 더 없으면 undefined.
 * 받는 건수를 키우는 대신 페이지를 이어 받는다 — 서버가 한 번에 주는 건수에 상한이 있어서(대화 100 · 실행 100),
 * 건수를 키우는 방식은 상한을 넘는 순간 그 기록이 더 내려가지 못하고 목록 전체가 거기서 멈춘다.
 * @param {{ current?: number, pages?: number }} [pagination]
 */
export function nextPageOf(pagination) {
  const current = Number(pagination?.current);
  const pages = Number(pagination?.pages);
  if (!Number.isInteger(current) || !Number.isInteger(pages)) return undefined;
  return current < pages ? current + 1 : undefined;
}

/**
 * 이어 받은 페이지들을 한 목록으로. 같은 항목이 두 페이지에 걸쳐 오면 한 번만 남긴다 —
 * 받는 사이 새 항목이 생기면 뒤 페이지가 한 칸씩 밀려 같은 항목이 다시 온다.
 * @param {Array} pages 페이지 응답들
 * @param {(page: any) => Array} pickList 응답에서 목록을 꺼내는 함수
 */
export function collectPages(pages, pickList) {
  const seen = new Set();
  const out = [];
  for (const page of Array.isArray(pages) ? pages : []) {
    const list = pickList(page);
    for (const item of Array.isArray(list) ? list : []) {
      const id = String(item?._id ?? item?.id ?? '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      out.push(item);
    }
  }
  return out;
}

/** 아직 끝나지 않은 상태 — 이것이 보이는 동안에는 주기적으로 다시 읽는다 */
const ACTIVE_STATUSES = new Set(['pending', 'processing', 'running']);

/**
 * 주기적으로 다시 읽을 간격. 다시 읽을 때는 받아 둔 페이지를 **전부** 다시 받는다 —
 * 여러 페이지를 펼쳐 둔 채 3초마다 돌면 한 번에 페이지 수만큼 요청이 나간다.
 * 그래서 한 페이지만 받았을 때는 늘 돌고, 더 펼쳤을 때는 진행 중인 항목이 있을 때만 돈다.
 * @param {{ pages?: Array }} data useInfiniteQuery 의 data
 * @param {(page: any) => Array} pickList 응답에서 목록을 꺼내는 함수
 * @param {number|false} interval 기본 간격
 * @returns {number|false}
 */
export function pollIntervalFor(data, pickList, interval) {
  if (!interval) return false;
  const pages = Array.isArray(data?.pages) ? data.pages : [];
  if (pages.length <= 1) return interval;
  const active = pages.some((page) => (pickList(page) || []).some((item) => ACTIVE_STATUSES.has(item?.status)));
  return active ? interval : false;
}
