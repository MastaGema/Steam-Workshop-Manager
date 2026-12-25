// Keyless Steam Web API client — same batched endpoints the userscript proved out over a year.

const DETAILS_URL = 'https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/';
const COLLECTION_URL = 'https://api.steampowered.com/ISteamRemoteStorage/GetCollectionDetails/v1/';

export type WorkshopMod = {
  id: string;
  appid: number;
  title: string;
  description: string;
  short_description: string;
  author?: string;
  time_created: number;
  time_updated: number;
  votes?: number;
  subscriptions?: number;
  filename?: string;
  file_size?: number;
  file_url?: string;
  preview_url?: string;
  tags: string[];
  required_items: string[];
  raw: Record<string, unknown>;
};

/** Accepts a full Workshop URL or a bare publishedfileid; returns the id, or null. */
export function parseWorkshopRef(input: string): { kind: 'mod' | 'collection'; id: string } | null {
  const s = input.trim();
  const col = s.match(/steamcommunity\.com\/(?:sharedfiles|workshop)\/collection\/(\d+)/) ?? (isBareId(s) ? null : s.match(/^collection\/(\d+)$/));
  if (col) return { kind: 'collection', id: col[1]! };
  const mod = s.match(/[?&]id=(\d+)/) ?? (isBareId(s) ? [s, s] as RegExpMatchArray : null);
  if (mod) return { kind: 'mod', id: mod[1]! };
  return null;

  function isBareId(x: string): boolean { return /^\d{6,}$/.test(x); }
}

async function postForm(url: string, body: string): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!res.ok) throw new Error(`Steam API ${res.status}`);
  return res.json();
}

function normalize(d: any): WorkshopMod | null {
  if (!d || d.result !== 1 || !d.publishedfileid) return null;
  return {
    id: String(d.publishedfileid),
    appid: d.creator_app_id ?? d.consumer_app_id ?? 0,
    title: d.title ?? '',
    description: d.description ?? '',
    short_description: d.short_description ?? '',
    author: d.author ?? undefined,
    time_created: d.time_created ?? 0,
    time_updated: d.time_updated ?? 0,
    votes: (d.favorited ?? 0) || undefined,
    filename: d.filename ?? undefined,
    file_size: d.file_size ?? undefined,
    file_url: d.file_url ?? undefined,
    preview_url: d.preview_url ?? undefined,
    tags: (d.tags ?? []).map((t: any) => t.tag).filter(Boolean),
    required_items: (d.required_items ?? []).map((r: any) => String(r.publishedfileid)),
    raw: d
  };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Batched details, 100 per request, paced like the userscript. Skips unavailable items. */
export async function fetchModDetails(ids: string[]): Promise<WorkshopMod[]> {
  const out: WorkshopMod[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const body = 'itemcount=' + chunk.length +
      chunk.map((id, j) => `&publishedfileids%5B${j}%5D=${encodeURIComponent(id)}`).join('');
    try {
      const json = await postForm(DETAILS_URL, body);
      for (const d of json?.response?.publishedfiledetails ?? []) {
        const m = normalize(d);
        if (m) out.push(m);
      }
    } catch { /* chunk unavailable: caller decides what missing means */ }
    if (i + 100 < ids.length) await sleep(500);
  }
  return out;
}

/**
 * Collection expansion, ported from userscript v6.4 + launcher harvest F1:
 * GetCollectionDetails -> children (by sortorder); nested collections BFS-expanded, depth cap 3.
 * NB: a collection URL pasted as a plain filedetails/?id= link still resolves, because
 * GetCollectionDetails answers for any PublishedFileId that is a collection ("list").
 */
export async function isCollection(id: string): Promise<boolean> {
  try {
    const json = await postForm(COLLECTION_URL, 'collectioncount=1&publishedfileids%5B0%5D=' + encodeURIComponent(id));
    const c = (json?.response?.collectiondetails ?? [])[0];
    return !!c && Array.isArray(c.children) && c.children.length > 0;
  } catch { return false; }
}

export async function expandCollection(collectionId: string, maxDepth = 3): Promise<WorkshopMod[]> {
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  let frontier: string[] = [collectionId];
  let depth = 0;

  while (frontier.length && depth < maxDepth) {
    const body = 'collectioncount=' + frontier.length +
      frontier.map((id, j) => `&publishedfileids%5B${j}%5D=${encodeURIComponent(id)}`).join('');
    const next: string[] = [];
    try {
      const json = await postForm(COLLECTION_URL, body);
      for (const c of json?.response?.collectiondetails ?? []) {
        const children = (c.children ?? []).sort((a: any, b: any) => (a.sortorder ?? 0) - (b.sortorder ?? 0));
        for (const ch of children) {
          const id = String(ch.publishedfileid);
          if (seen.has(id)) continue;
          seen.add(id);
          orderedIds.push(id);
          next.push(id);
        }
      }
    } catch { break; }
    frontier = next;
    depth++;
    if (frontier.length) await sleep(300);
  }

  return fetchModDetails(orderedIds);
}
