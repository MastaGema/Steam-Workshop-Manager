// Merge-mod redundancy miner: bundles ("Complete Pack: includes X + Y") whose members
// also sit standalone in the pack are redundant. Pure description mining, no I/O.

export type BundleEdge = { container: string; contained: string; confidence: number; why: string };
export type Redundancy = {
  containerId: string;
  containerTitle: string;
  redundant: { id: string; title: string; confidence: number; why: string }[];
};

const BUNDLE_PHRASE = /(includes|contains|bundl\w+|integrat\w+|combines|merges|ships with|packs in|brings together)/gi;
/** Header line of a bullet list: ends with ':' and names a bundle verb. */
const BULLET_HEAD = /^\s*(?:[-*•]\s*)?\b(includes|contains|bundles?|integrates?|combines|merges|packs in|brings together)\b[^\n]*[:：]\s*$/i;
const LINK_RE = /steamcommunity\.com\/sharedfiles\/filedetails\/\?id=(\d+)/g;
const NEGATION_RE = /\bnot\b|doesn.t include/i;
const PHRASE_WINDOW = 250; // chars between phrase and link to count as related
const NEG_LOOKBACK = 40; // "does NOT include" guard window before the phrase

/** Description text from a stored raw payload (object or JSON string, per db.ts). */
function descriptionOf(raw: any): string {
  let d = raw ?? {};
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { d = {}; } }
  return String(d.description ?? '');
}

/**
 * Container -> contained edges from one mod's description. Two layouts:
 * an "Includes:" bullet block (0.9) and inline phrase + nearby links (0.8).
 * Self-links, duplicates and negated phrases ("does not include") are skipped.
 */
export function mineBundles(mod: { id: string; title: string; raw: any }): BundleEdge[] {
  const desc = descriptionOf(mod.raw);
  const out: BundleEdge[] = [];
  const seen = new Set<string>();
  const add = (id: string, confidence: number, why: string) => {
    if (!id || id === mod.id || seen.has(id)) return;
    seen.add(id);
    out.push({ container: mod.id, contained: id, confidence, why });
  };

  // Bullet-list layout: header line, then link lines until the first blank line.
  const lines = desc.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i]!;
    if (!BULLET_HEAD.test(head)) continue;
    if (NEGATION_RE.test(head.slice(0, NEG_LOOKBACK))) continue;
    for (let j = i + 1; j < lines.length && lines[j]!.trim() !== ''; j++) {
      for (const m of lines[j]!.matchAll(LINK_RE)) add(m[1]!, 0.9, 'description: "Includes:" bullet list');
    }
  }

  // Inline layout: bundle phrase, then any links within PHRASE_WINDOW chars.
  for (const ph of desc.matchAll(BUNDLE_PHRASE)) {
    const start = ph.index ?? 0;
    if (NEGATION_RE.test(desc.slice(Math.max(0, start - NEG_LOOKBACK), start))) continue;
    const end = start + ph[0].length;
    for (const m of desc.matchAll(LINK_RE)) {
      const idx = m.index ?? 0;
      if (idx < end || idx - end > PHRASE_WINDOW) continue;
      add(m[1]!, 0.8, `description: "${ph[0]}" + link`);
    }
  }
  return out;
}

/**
 * Edges for every pack mod, kept only when the contained mod is also in the pack,
 * grouped per container and sorted by confidence (bundle members listed first).
 */
export function detectRedundant<T extends { id: string; title: string }>(
  packMods: T[], getRaw: (id: string) => any, getTitle: (id: string) => string | undefined
): Redundancy[] {
  const titles = new Map(packMods.map(m => [m.id, m.title]));
  const groups = new Map<string, Redundancy>();
  for (const m of packMods) {
    for (const e of mineBundles({ id: m.id, title: m.title, raw: getRaw(m.id) })) {
      if (!titles.has(e.contained)) continue;
      let g = groups.get(e.container);
      if (!g) {
        g = { containerId: e.container, containerTitle: getTitle(e.container) ?? m.title, redundant: [] };
        groups.set(e.container, g);
      }
      g.redundant.push({ id: e.contained, title: titles.get(e.contained)!, confidence: e.confidence, why: e.why });
    }
  }
  for (const g of groups.values()) g.redundant.sort((a, b) => b.confidence - a.confidence);
  return [...groups.values()];
}
