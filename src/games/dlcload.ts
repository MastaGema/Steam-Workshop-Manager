// Classic Paradox enablement (HOI4, EU4 — verified against a real install):
//   <docs>/mod/ugc_<id>.mod  descriptors with path="..." + replace_path fields,
//   <docs>/dlc_load.json     { "enabled_mods": ["mod/x.mod", ...], "disabled_dlcs": [...] }
// The GAME reads dlc_load.json only; launcher-v2.sqlite is launcher-side state.
// We keep the original descriptor (its replace_path list is load-bearing) and
// rewrite only its path to the SWM-deployed folder.

import { existsSync, readdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

export function findOriginalDescriptor(modDir: string): string | null {
  try {
    const f = readdirSync(modDir).find(x => /\.mod$/i.test(x));
    return f ? join(modDir, f) : null;
  } catch { return null; }
}

function descriptorText(id: string, title: string, deployedDir: string, orig: string | null): string {
  const fwd = deployedDir.replace(/\\/g, '/');
  const rid = /^\d+$/.test(id) ? `remote_file_id="${id}"\n` : ''; // local mods (compat patches) have no workshop id
  if (orig) {
    let t = readFileSync(orig, 'utf8');
    if (/^\s*path\s*=\s*"[^"]*"\s*$/im.test(t)) t = t.replace(/^(\s*path\s*=\s*)"[^"]*"/im, `$1"${fwd}"`);
    else t += `\npath="${fwd}"\n`;
    if (rid && !/remote_file_id\s*=/i.test(t)) t += rid;
    return t;
  }
  return `name="${title.replace(/"/g, "'")}"\npicture="thumbnail.png"\npath="${fwd}"\nsupported_version=""\n${rid}`;
}

export function writeDlcLoad(
  docs: string, dlcFile: string,
  mods: { id: string; title: string; dir: string; srcDir: string }[]
): { wrote: string; count: number; backedUp: boolean } {
  const modDir = join(docs, 'mod');
  const rel: string[] = [];
  for (const m of mods) {
    const name = `swm_${/^\d+$/.test(m.id) ? m.id : m.id.replace(/[^A-Za-z0-9_-]/g, '_')}.mod`;
    writeFileSync(join(modDir, name), descriptorText(m.id, m.title, m.dir, findOriginalDescriptor(m.srcDir)));
    rel.push(`mod/${name}`);
  }
  const target = join(docs, dlcFile);
  let current: Record<string, unknown> = { enabled_mods: [], disabled_dlcs: [] };
  if (existsSync(target)) {
    try { current = JSON.parse(readFileSync(target, 'utf8')); } catch { /* corrupt: rebuild */ }
    copyFileSync(target, join(docs, 'dlc_load.swm-prev.json'));
  }
  current.enabled_mods = rel;
  writeFileSync(target, JSON.stringify(current, null, 2));
  return { wrote: target, count: rel.length, backedUp: existsSync(join(docs, 'dlc_load.swm-prev.json')) };
}
