// Community notes per mod: quick-text parsing, edges feeding the order solver,
// conflict hints, and a self-contained JSON store. Notes are local in v1; the
// serialize/parse pair is the body of a future swmpack v2 `notes` field.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DepEdge } from './order.ts';

export type NoteKind = 'load_after' | 'breaks_with' | 'works_with' | 'info';

export type ModNote = {
  nid?: string; // stable delete handle, assigned by the store
  modId: string;
  kind: NoteKind;
  targetId?: string;
  text: string;
  author: string;
  version?: string;
  created: number; // epoch seconds
  updated: number;
};

export type NoteInput = Partial<ModNote> & Pick<ModNote, 'modId' | 'kind' | 'text'>;

const QUICK_RE = /\b(load[s]?\s+after|breaks(\s+with)?|works\s+with)\b[:\-]?\s+/i;
const ID_RE = /^\d{9,}/; // workshop ids are 9+ digits

/** "load after <title or id> extra text" -> { kind, targetId, rest }. Longest known title wins. */
export function parseQuickNote(
  text: string, knownMods: { id: string; title: string }[]
): { kind: NoteKind; targetId?: string; rest: string } {
  const m = text.match(QUICK_RE);
  if (!m || m.index === undefined) return { kind: 'info', rest: text.trim() };
  const p = m[1]!.toLowerCase();
  const kind: NoteKind = p.startsWith('load') ? 'load_after' : p.startsWith('breaks') ? 'breaks_with' : 'works_with';
  const tail = text.slice(m.index + m[0].length);
  const lower = tail.toLowerCase();
  const idm = tail.match(ID_RE);
  if (idm) return { kind, targetId: idm[0], rest: clean(tail.slice(idm[0].length)) };
  let best: { id: string; title: string } | null = null;
  for (const k of knownMods) {
    const t = k.title.toLowerCase();
    if (t && lower.includes(t) && (!best || k.title.length > best.title.length)) best = k;
  }
  if (!best) return { kind, rest: tail.trim() };
  const bt = best.title.toLowerCase();
  const at = lower.indexOf(bt);
  return { kind, targetId: best.id, rest: clean(tail.slice(0, at) + ' ' + tail.slice(at + bt.length)) };
}

const clean = (s: string) => s.replace(/^[\s,;.\-]+/, '').replace(/\s{2,}/g, ' ').trim();

/** load_after notes are hard deps: target loads BEFORE the noted mod. breaks/works/info contribute no order edge. */
export function notesToOrderEdges(notes: ModNote[]): DepEdge[] {
  return notes
    .filter(n => n.kind === 'load_after' && n.targetId)
    .map(n => ({ from: n.targetId!, to: n.modId, confidence: 1, why: 'note: "load after"' }));
}

/** breaks_with pairs where both sides are in the pack, deduped, for the conflict report. */
export function notesToConflictHints(
  notes: ModNote[], inPack: (id: string) => boolean
): { a: string; b: string; why: string }[] {
  const seen = new Set<string>();
  const out: { a: string; b: string; why: string }[] = [];
  for (const n of notes) {
    if (n.kind !== 'breaks_with' || !n.targetId) continue;
    if (!inPack(n.modId) || !inPack(n.targetId)) continue;
    const key = [n.modId, n.targetId].sort().join('>');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ a: n.modId, b: n.targetId, why: 'note: "breaks with" (by ' + n.author + ')' });
  }
  return out;
}

type StoreFile = { version: 1; notes: ModNote[] };

export class JsonNotesStore {
  readonly path: string;
  notes: ModNote[] | null = null; // null until first read; corrupt/missing file keeps last good copy

  constructor(path: string) { this.path = path; }

  private load(): ModNote[] {
    if (this.notes) return this.notes;
    try {
      const j = JSON.parse(readFileSync(this.path, 'utf8')) as StoreFile;
      this.notes = Array.isArray(j?.notes) ? j.notes.filter(n => n && n.modId && n.kind && n.text) : [];
    } catch { this.notes = []; }
    return this.notes;
  }

  list(modId?: string): ModNote[] {
    return this.load().filter(n => !modId || n.modId === modId).map(n => ({ ...n }));
  }

  put(input: NoteInput): ModNote {
    const now = Math.floor(Date.now() / 1000);
    const notes = this.load();
    const existing = input.nid ? notes.findIndex(n => n.nid === input.nid) : -1;
    const note: ModNote = {
      ...input,
      nid: input.nid ?? randomUUID(),
      author: input.author ?? 'local',
      created: existing >= 0 ? notes[existing]!.created : (input.created ?? now),
      updated: now,
    };
    if (existing >= 0) notes[existing] = note; else notes.push(note);
    this.save();
    return { ...note };
  }

  /** key is a nid, or an index into list(modId) when modId is given. */
  remove(modId: string, key: string | number): boolean {
    const notes = this.load();
    const i = typeof key === 'number'
      ? notes.findIndex((n, idx) => idx === key && n.modId === modId)
      : notes.findIndex(n => n.nid === key);
    if (i < 0) return false;
    notes.splice(i, 1);
    this.save();
    return true;
  }

  private save() {
    const data = JSON.stringify({ version: 1 as const, notes: this.notes }, null, 1);
    const tmp = this.path + '.tmp';
    try { mkdirSync(dirname(this.path), { recursive: true }); } catch { /* exists */ }
    writeFileSync(tmp, data);
    renameSync(tmp, this.path); // atomic: readers never see a half-written file
  }
}

/** .swmpack v2 ready: pure JSON round-trip, no file IO. nid is local-only; author 'local' is kept. */
export function serializeNotes(notes: ModNote[]): string {
  return JSON.stringify(notes.map(({ nid, ...n }) => n));
}

export function parseNotes(json: string): ModNote[] {
  const arr = JSON.parse(json);
  if (!Array.isArray(arr)) return [];
  const KINDS = new Set(['load_after', 'breaks_with', 'works_with', 'info']);
  return arr
    .filter((n: any) => n?.modId && n?.text && KINDS.has(n.kind))
    .map((n: any): ModNote => ({
      nid: randomUUID(), modId: String(n.modId), kind: n.kind,
      ...(n.targetId ? { targetId: String(n.targetId) } : {}),
      text: String(n.text), author: String(n.author ?? 'local'),
      ...(n.version ? { version: String(n.version) } : {}),
      created: Number(n.created) || 0, updated: Number(n.updated) || 0,
    }));
}
