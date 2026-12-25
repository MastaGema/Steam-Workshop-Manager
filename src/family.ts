// Family view: which mods were made FOR a given base mod (and what it needs).
// Pure library-scope derivation from the same dependency edges the order solver mines.

import { mineDeps } from './order.ts';
import type { Store } from './db.ts';

export type FamilyMember = { id: string; title: string; confidence: number; why: string };

export function familyFor(store: Store, baseId: string) {
  const base = store.getMod(baseId) ?? null;
  const children: FamilyMember[] = [];
  for (const m of store.listMods()) {
    if (m.id === baseId) continue;
    let raw: unknown = null;
    try { raw = JSON.parse(m.raw ?? 'null'); } catch { /* unparseable raw */ }
    for (const e of mineDeps({ id: m.id, title: m.title, raw })) {
      if (e.from === baseId) children.push({ id: m.id, title: m.title, confidence: e.confidence, why: e.why });
    }
  }
  const needs: FamilyMember[] = [];
  if (base) {
    let braw: unknown = null;
    try { braw = JSON.parse(base.raw ?? 'null'); } catch { /* unparseable raw */ }
    for (const e of mineDeps({ id: baseId, title: base.title, raw: braw })) {
      needs.push({ id: e.from, title: store.getMod(e.from)?.title ?? e.from, confidence: e.confidence, why: e.why });
    }
  }
  return { base, children, needs };
}
