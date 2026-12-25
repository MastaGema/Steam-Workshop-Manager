// Load-order solver v1 (harvest-locked direction): required-items edges + description
// link mining, stable topological sort, cycle report. Weighted hurt-scoring stays later.

export type RawMod = { id: string; title: string; raw: any };
export type DepEdge = { from: string; to: string; confidence: number; why: string };

const DEP_WORDS = /(require|need|depend|made for|compat|together with|must have|install)/i;
const LINK_RE = /steamcommunity\.com\/sharedfiles\/filedetails\/\?id=(\d+)/g;

/** Edges from a mod's stored API payload: dependency loads BEFORE the dependent mod. */
export function mineDeps(mod: RawMod): DepEdge[] {
  const out: DepEdge[] = [];
  const d = mod.raw ?? {};
  for (const r of d.required_items ?? []) {
    const id = String(r.publishedfileid ?? '');
    if (id && id !== mod.id) out.push({ from: id, to: mod.id, confidence: 1, why: 'Steam required-items' });
  }
  const desc = String(d.description ?? '');
  const seen = new Set(out.map(e => e.from + '>' + e.to));
  for (const m of desc.matchAll(LINK_RE)) {
    const id = m[1]!;
    if (id === mod.id) continue;
    const ctx = desc.slice(Math.max(0, (m.index ?? 0) - 160), m.index);
    if (!DEP_WORDS.test(ctx)) continue;
    const key = id + '>' + mod.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: id, to: mod.id, confidence: 0.8, why: 'description: "requires" + link' });
  }
  return out;
}

/**
 * Stable Kahn topo-sort: among ready nodes take the one earliest in currentOrder,
 * so the result changes as little as possible. Nodes left over form cycles.
 */
export function topoOrder(
  currentOrder: string[], edges: DepEdge[]
): { order: string[]; cycles: string[] } {
  const inPack = new Set(currentOrder);
  const nodes = [...currentOrder];
  const incoming = new Map<string, Set<string>>(nodes.map(n => [n, new Set()]));
  const outgoing = new Map<string, Set<string>>(nodes.map(n => [n, new Set()]));
  for (const e of edges) {
    if (!inPack.has(e.from) || !inPack.has(e.to)) continue;
    incoming.get(e.to)!.add(e.from);
    outgoing.get(e.from)!.add(e.to);
  }
  const pos = new Map(nodes.map((n, i) => [n, i]));
  const result: string[] = [];
  const done = new Set<string>();
  while (result.length < nodes.length) {
    const ready = nodes.filter(n => !done.has(n) && [...incoming.get(n)!].every(d => done.has(d)));
    if (!ready.length) break;
    ready.sort((a, b) => pos.get(a)! - pos.get(b)!);
    const pick = ready[0]!;
    result.push(pick);
    done.add(pick);
  }
  const cycles = nodes.filter(n => !done.has(n));
  for (const n of cycles) result.push(n); // keep their relative order at the end
  return { order: result, cycles };
}
