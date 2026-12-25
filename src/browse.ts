// Workshop browsing / search — zero-dependency client for the new Steam Workshop SPA
// (steamcommunity.com/workshop/browse/) plus the classic item/comment pages.
//
// ============================================================================
// ROUTES (for the integrator — nothing is wired here)
// ----------------------------------------------------------------------------
// GET  /api/browse?q=<searchtext>&sort=trend|toprated|mostrecent|lastupdated&page=1&trendDays=7
//      -> const { items, total } = await browseWorkshop({ searchText: q, sort, page, trendDays });
// GET  /api/browse/comments?id=<modId>&limit=50
//      -> const comments = await fetchComments(modId, { limit });
// GET  /api/browse/extra?id=<modId>
//      -> const media = await fetchItemPageExtra(modId);
// ============================================================================
//
// Live-verified (2026-12):
// * The browse page embeds a `<script type="application/json" id="valve-ssr-data">`
//   blob whose renderContext.queryData (a JSON *string*) contains the React-Query
//   cache; the browse query's state.data has { current_page, total_pages,
//   total_count, next_cursor, results[], creator_player_link_details[] }.
//   Anonymous works. Sorts accepted: trend, toprated, mostrecent, lastupdated.
//   `p` paginates (30/page fixed), `searchtext` filters, `trend_days` tunes trend.
//   The legacy `sharedfiles/filedetails/?appid=...&browsesort=...` list is dead
//   (renders the empty generic page), so there is one primary route; a degraded
//   HTML-link scrape fallback is included if the SSR blob ever moves.
// * Comments: `sharedfiles/filedetails/comments/<id>` renders up to 50 recent
//   comments server-side for anonymous users (the /comment/.../GetComments ajax
//   needs a session). Paging beyond 50 is client-side only, so limit is capped.
// * Item media: `sharedfiles/filedetails/?id=` carries the full screenshot set as
//   steamusercontent UGC urls; workshop "movies" are YouTube ids (the preview
//   player is a YT player); any raw .mp4 urls found on the page are passed through.
// * steamcommunity rate-limits bursts with HTTP 429 — pace calls (see sleep).

export const VICTORIA3_APPID = 529340;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36';

export type BrowseSort =
  | 'trend'        // popular now
  | 'toprated'     // top rated (votes/favorites)
  | 'mostrecent'   // newest items
  | 'lastupdated'  // recently updated
  | 'subscribed';  // most subscribed — server has no anonymous sort for this; proxies as toprated (results still carry .subscriptions)

export type BrowseOptions = {
  appid?: number;
  searchText?: string;
  sort?: BrowseSort;
  page?: number;        // 1-based
  trendDays?: number;   // window for 'trend' (7 default, use 30 for "last 30 days")
  section?: string;     // 'readytouseitems' (default) | 'allitems' | 'collections' ...
  signal?: AbortSignal;
};

export type BrowseItem = {
  id: string;
  title: string;
  author?: string;
  subtitle?: string;        // short_description
  votes?: number;           // favorited count (proxy for RankedByTotalVotesUp)
  updated?: string;         // ISO date
  previewUrl?: string;
  subscriptions?: number;
  views?: number;
  comments?: number;
  steamid?: string;         // creator
  tags?: string[];
};

export type BrowseResult = {
  items: BrowseItem[];
  page: number;
  total: number;
  totalPages: number;
};

export type WorkshopComment = {
  author: string;
  steamid?: string;
  text: string;
  time: string;   // ISO
  ts: number;     // unix seconds
};

export type ItemPageExtra = {
  id: string;
  screenshots: string[];
  videos: Array<{ youtubeId?: string; mp4?: string }>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const iso = (unix: number) => (unix ? new Date(unix * 1000).toISOString() : undefined as unknown as string);

/** GET with browser UA + 429/5xx backoff. Throws naming the failing endpoint. */
async function steamGet(url: string, signal?: AbortSignal, tries = 4): Promise<string> {
  let last = 'request failed';
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(3000 * (i + 1));
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
        redirect: 'follow',
        signal
      });
      if (res.status === 429 || res.status >= 500) { last = `HTTP ${res.status}`; continue; }
      if (!res.ok) throw new Error(`Steam browse endpoint ${url} returned HTTP ${res.status}`);
      const text = await res.text();
      if (/<title>Steam Community :: Error/i.test(text)) { last = 'error page'; continue; }
      return text;
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      last = String((e as Error)?.message ?? e);
    }
  }
  throw new Error(`Steam browse endpoint ${url} failed (${last})`);
}

const SORT_MAP: Record<BrowseSort, string> = {
  trend: 'trend',
  toprated: 'toprated',
  mostrecent: 'mostrecent',
  lastupdated: 'lastupdated',
  subscribed: 'toprated'
};

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}

/** Locate the browse result set inside the valve-ssr-data React-Query cache. */
function extractBrowseData(ssrJson: string): any | null {
  const d = JSON.parse(ssrJson);
  const raw = d?.renderContext?.queryData;
  const qd = typeof raw === 'string' ? JSON.parse(raw) : raw;
  for (const q of qd?.queries ?? []) {
    const data = q?.state?.data;
    if (Array.isArray(data?.results) && data.results[0]?.publishedfileid) return data;
  }
  return null;
}

function normalize(data: any): BrowseItem[] {
  const names = new Map<string, string>();
  for (const p of data.creator_player_link_details ?? []) {
    const pd = p?.public_data ?? p;
    if (pd?.steamid && pd?.persona_name) names.set(String(pd.steamid), pd.persona_name);
  }
  const out: BrowseItem[] = [];
  for (const r of data.results ?? []) {
    if (!r?.publishedfileid) continue;
    out.push({
      id: String(r.publishedfileid),
      title: r.title ?? '',
      author: names.get(String(r.creator)) ?? r.creator_name ?? undefined,
      subtitle: r.short_description ?? undefined,
      votes: r.favorited || undefined,
      updated: iso(r.time_updated),
      previewUrl: r.preview_url ?? undefined,
      subscriptions: r.subscriptions || undefined,
      views: r.views || undefined,
      comments: r.num_comments_public || undefined,
      steamid: String(r.creator ?? '') || undefined,
      tags: (r.tags ?? []).map((t: any) => t.tag).filter(Boolean)
    });
  }
  return out;
}

/** Degraded fallback: mine item ids from HTML if the SSR blob moves/changes. */
function scrapeIds(html: string): BrowseItem[] {
  const ids = [...new Set([...html.matchAll(/filedetails\/\?id=(\d+)/g)].map((m) => m[1]!))];
  return ids.map((id) => ({ id, title: '' }));
}

/**
 * Search/browse the Workshop (Victoria 3 by default). Primary: the SPA browse page's
 * valve-ssr-data JSON. Fallback: HTML link scrape (ids only, titles empty).
 */
export async function browseWorkshop(opts: BrowseOptions = {}): Promise<BrowseResult> {
  const appid = opts.appid ?? VICTORIA3_APPID;
  const sort = SORT_MAP[opts.sort ?? 'trend'] ?? 'trend';
  const params = new URLSearchParams({
    appid: String(appid),
    browsefilter: 'all',
    browsesort: sort,
    section: opts.section ?? 'readytouseitems',
    p: String(Math.max(1, opts.page ?? 1))
  });
  if (opts.searchText) params.set('searchtext', opts.searchText);
  if (opts.trendDays) params.set('trend_days', String(opts.trendDays));
  const url = 'https://steamcommunity.com/workshop/browse/?' + params.toString();

  const html = await steamGet(url, opts.signal);
  const m = html.match(/<script type="application\/json" id="valve-ssr-data"[^>]*>([\s\S]*?)<\/script>/);
  const data = m ? extractBrowseData(m[1]!) : null;
  if (data) {
    return {
      items: normalize(data),
      page: data.current_page ?? +(params.get('p') ?? 1),
      total: data.total_count ?? 0,
      totalPages: data.total_pages ?? 0
    };
  }
  const items = scrapeIds(html);
  if (!items.length) throw new Error(`Steam browse endpoint ${url} returned no items (shape changed?)`);
  return { items, page: opts.page ?? 1, total: 0, totalPages: 0 };
}

/** Parse server-rendered commentthread markup (regex scan, DOM-free). */
function parseComments(html: string, limit: number): WorkshopComment[] {
  const out: WorkshopComment[] = [];
  const blocks = html.split(/<div[^>]+id="comment_\d+"[^>]*>/).slice(1);
  for (const b of blocks) {
    const chunk = b.slice(0, 8000); // one comment rarely exceeds this
    const author = decodeEntities((chunk.match(/commentthread_author_link[^>]*>[\s\S]*?<bdi>([^<]*)<\/bdi>/) ?? [])[1] ?? '').trim();
    const stamp = chunk.match(/class="commentthread_comment_timestamp"[^>]*data-timestamp="(\d+)"/);
    const textRaw = chunk.match(/class="commentthread_comment_text"[^>]*>([\s\S]*?)<\/div>/);
    const text = decodeEntities((textRaw?.[1] ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim());
    if (!text) continue;
    const steamid = (chunk.match(/profiles\/(\d{17})/) ?? [])[1];
    out.push({ author: author || 'Unknown', steamid, text, ts: stamp ? +stamp[1]! : 0, time: iso(stamp ? +stamp[1]! : 0) });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Recent comments for a workshop item (anonymous-visible set: up to 50, most recent first).
 * Primary: the dedicated comments tab page; fallback: the filedetails page (first ~10).
 */
export async function fetchComments(modId: string, opts: { limit?: number; appid?: number; signal?: AbortSignal } = {}): Promise<WorkshopComment[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 50));
  const tabs = 'https://steamcommunity.com/sharedfiles/filedetails/comments/' + encodeURIComponent(modId);
  try {
    const html = await steamGet(tabs, opts.signal);
    const got = parseComments(html, limit);
    if (got.length) return got;
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
  }
  const legacy = 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + encodeURIComponent(modId);
  const html2 = await steamGet(legacy, opts.signal);
  const got2 = parseComments(html2, limit);
  if (!got2.length) throw new Error(`Steam comments unavailable for ${modId}: both ${tabs} and ${legacy} yielded no comment markup (blocked or shape changed)`);
  return got2;
}

/**
 * Extra media from the item HTML page that the batched Web API omits:
 * full screenshot gallery urls + video refs (workshop clips are YouTube embeds).
 */
export async function fetchItemPageExtra(modId: string, opts: { appid?: number; signal?: AbortSignal } = {}): Promise<ItemPageExtra> {
  const url = 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + encodeURIComponent(modId);
  const html = await steamGet(url, opts.signal);

  const shots = new Set<string>();
  for (const m of html.matchAll(/https:\/\/(?:shared\.|images\.|cdn\.)[a-z0-9.]*steam(?:usercontent|static)\.com\/ugc\/\d+\/[0-9A-F]+/g)) {
    const base = m[0].replace(/\/?$/, '/');
    shots.add(base);
  }

  const videos: ItemPageExtra['videos'] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/(?:YOUTUBE_VIDEO_ID|youtubevideoid)[\\":\s]+\\?"([A-Za-z0-9_-]{6,12})/gi)) {
    if (!seen.has(m[1]!)) { seen.add(m[1]!); videos.push({ youtubeId: m[1]! }); }
  }
  for (const m of html.matchAll(/https:\/\/[^"'\s\\]+\.mp4/g)) {
    if (!seen.has(m[0])) { seen.add(m[0]); videos.push({ mp4: m[0] }); }
  }

  if (!shots.size && !videos.length && /Steam Community :: Error|page cannot be found/i.test(html)) {
    throw new Error(`Steam item page ${url} returned an error page (item gone or blocked)`);
  }
  // Drop the first image if it duplicates the API preview? Keep all; caller dedupes vs preview_url.
  return { id: modId, screenshots: [...shots], videos };
}
