const token = location.hash.slice(1);
const api = async (path, opts = {}) => {
  const res = await fetch('/api' + path, {
    ...opts,
    headers: { 'content-type': 'application/json', 'x-swm-token': token, ...(opts.headers || {}) }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
};

const $ = sel => document.querySelector(sel);
const fmtDate = ts => ts ? new Date(ts * 1000).toLocaleDateString() : '—';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const GAME_NAMES = { 529340: 'Victoria 3', 3450310: 'Europa Universalis V', 394360: 'Hearts of Iron IV', 236850: 'Europa Universalis IV', 281990: 'Stellaris' };

let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false; t.classList.toggle('bad', !!bad);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 4000);
}

let packs = [];
let mods = [];

async function refreshLists() {
  packs = await api('/packs');
  mods = await api('/mods');
  const sel = $('#paste-target');
  const keep = sel.value;
  sel.innerHTML = '<option value="">→ new pack</option>' +
    packs.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  sel.value = keep;
  const bsel = $('#br-d-pack');
  const bkeep = bsel.value;
  bsel.innerHTML = '<option value="">add to pack…</option>' +
    packs.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  bsel.value = bkeep;
}

function renderPacks() {
  $('#pack-grid').innerHTML = packs.length ? packs.map(p => `
    <div class="card" data-pack="${p.id}">
      <div class="card-title">${esc(p.name)}</div>
      <div class="card-meta">${p.mod_count} mod${p.mod_count === 1 ? '' : 's'} · app ${p.appid}</div>
      <div class="card-meta dim">updated ${new Date(p.updated_at).toLocaleDateString()}</div>
    </div>`).join('')
    : '<p class="empty">No packs yet. Paste a Workshop link above, or create an empty pack.</p>';
}

function renderLibrary() {
  $('#lib-table tbody').innerHTML = mods.map(m => `
    <tr data-mod="${esc(m.id)}">
      <td>${esc(m.title)}</td><td class="dim">${esc(m.id)}</td><td>${m.appid}</td>
      <td>${fmtDate(m.time_updated)}</td>
      <td class="row-actions">
        <select class="add-to"><option value="">add to pack…</option>${packs.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
        <button class="ghost" data-family="${esc(m.id)}">family</button>
        <button class="ghost" data-aspack="${esc(m.id)}" title="Rebuild the pack carried inside this mod (needs it downloaded)">as pack</button>
        <button class="danger ghost" data-remove="${esc(m.id)}">remove</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="5" class="empty">Nothing tracked yet.</td></tr>';
}

let currentPack = null;

async function openPack(id) {
  const detail = await api('/packs/' + id);
  currentPack = detail;
  $('#pack-updates').hidden = true;
  $('#pack-audit').hidden = true;
  $('#pack-order').hidden = true;
  $('#pack-deep').hidden = true;
  $('#pack-crash').hidden = true;
  $('#pack-notes').hidden = true;
  $('#pack-share').hidden = true;
  $('#pack-compat').hidden = true;
  $('#pack-name').textContent = detail.pack.name;
  $('#pack-apply').textContent = 'Apply to ' + (GAME_NAMES[detail.pack.appid] ?? 'the game');
  $('#pack-launch-btn').textContent = 'Launch ' + (GAME_NAMES[detail.pack.appid] ?? 'game') + ' ▾';
  $('#launch-menu').hidden = true;
  $('#pack-mods').innerHTML = detail.mods.map((m, i) => `
    <li data-mod="${esc(m.mod_id)}">
      <div class="mod-line">
        <span class="pos">${i + 1}</span>
        <a class="mod-title" target="_blank" href="https://steamcommunity.com/sharedfiles/filedetails/?id=${esc(m.mod_id)}">${esc(m.title)}</a>
        ${m.pinned_version ? `<span class="badge pin">pinned ${fmtDate(m.pinned_version)}</span>` : ''}
        ${m.source !== 'workshop' ? '<span class="badge local">local-only</span>' : ''}
      </div>
      <div class="mod-actions">
        <button data-up title="Move up">↑</button><button data-down title="Move down">↓</button>
        <button data-pin title="Freeze this mod at the current Workshop version">${m.pinned_version ? 'unpin' : 'pin ' + fmtDate(m.time_updated)}</button>
        <button data-note title="Edit note">note</button>
        <button data-qn title="Community note: &quot;load after X&quot; / &quot;breaks with X&quot;">✎</button>
        <button class="danger" data-rm>remove</button>
      </div>
    </li>`).join('') || '<li class="empty">Empty pack — add mods from the paste bar or the Library.</li>';
  showView('pack');
}

function showView(v) {
  $('#view-packs').hidden = v !== 'packs';
  $('#view-library').hidden = v !== 'library';
  $('#view-pack').hidden = v !== 'pack';
  $('#view-browse').hidden = v !== 'browse';
  $('#view-saves').hidden = v !== 'saves';
  $('#view-settings').hidden = v !== 'settings';
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === v || (v === 'pack' && b.dataset.tab === 'packs')));
}

// ---- events ----

$('#tabs').addEventListener('click', e => {
  const tab = e.target?.dataset?.tab;
  if (!tab) return;
  if (tab === 'packs') { refreshLists().then(renderPacks); showView('packs'); }
  else if (tab === 'browse') { showView('browse'); if (!brItems.length) browseRun(); }
  else if (tab === 'saves') { refreshLists().then(loadSaves); showView('saves'); }
  else if (tab === 'settings') { showView('settings'); loadSettings(); }
  else { $('#lib-family').hidden = true; refreshLists().then(renderLibrary); showView('library'); }
});
$('#back-to-packs').onclick = () => { refreshLists().then(renderPacks); showView('packs'); };
$('#pack-grid').addEventListener('click', e => {
  const card = e.target.closest('[data-pack]');
  if (card) openPack(Number(card.dataset.pack));
});

$('#pastebar').addEventListener('submit', async e => {
  e.preventDefault();
  const url = $('#paste').value.trim();
  if (!url) return;
  const packId = $('#paste-target').value;
  try {
    const out = await api('/import', { method: 'POST', body: JSON.stringify({ url, pack_id: packId || undefined }) });
    $('#paste').value = '';
    await refreshLists();
    if (out.kind === 'mod') {
      if (packId) { openPack(Number(packId)); toast(`Added "${out.mod.title}" to pack`); }
      else toast(`Tracked "${out.mod.title}" — pick a pack above to add it`);
    } else {
      openPack(out.pack.id);
      toast(out.kind === 'collection' ? `Collection imported → ${out.added} mods` : `Pack imported → ${out.added} mods${out.missing.length ? `, ${out.missing.length} gone` : ''}`);
    }
  } catch (err) { toast(err.message, true); }
});

$('#new-pack').onclick = async () => {
  const name = prompt('Pack name:'); if (!name) return;
  const appid = Number(prompt('Game appid — V3 529340, EU5 3450310, HOI4 394360, EU4 236850, Stellaris 281990:', '529340')); if (!appid) return;
  try { const p = await api('/packs', { method: 'POST', body: JSON.stringify({ name, appid }) }); await refreshLists(); openPack(p.id); }
  catch (e) { toast(e.message, true); }
};

$('#swmpack-file').onchange = async e => {
  const f = e.target.files?.[0]; if (!f) return;
  try {
    const out = await api('/packs/import', { method: 'POST', body: JSON.stringify({ text: await f.text() }) });
    await refreshLists();
    openPack(out.pack.id);
    toast(`Imported: ${out.added} mods${out.missing.length ? ' — missing: ' + out.missing.join(', ') : ''}`, out.missing.length > 0);
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
};

$('#pack-export').onclick = () => {
  if (currentPack) location.href = `/api/packs/${currentPack.pack.id}/export?swm_token=${token}`;
};
$('#pack-share-btn').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-share-btn');
  btn.disabled = true; btn.textContent = 'Building…';
  try {
    const r = await api(`/packs/${currentPack.pack.id}/packmod`, { method: 'POST', body: JSON.stringify({}) });
    const box = $('#pack-share');
    box.hidden = false;
    box.innerHTML = `<div class="au-head">Pack mod built — upload it once, and the pack travels with it</div>
      <div class="au-row ok"><span class="au-icon">📦</span><div>Folder: <b>${esc(r.dir)}</b>
        <div class="au-reasons">Contains the pack manifest + README with the full mod list. <a class="ghost-link" href="/api/packs/${currentPack.pack.id}/packmod/zip?swm_token=${token}">Download as .zip</a></div></div></div>
      <div class="au-row ok"><span class="au-icon">🔗</span><div>If the upload tool offers dependencies / required items, use these:
        <div class="au-reasons">${r.links.map(l => esc(l)).join('<br>')}</div></div></div>
      <div class="au-row warn"><span class="au-icon">ℹ</span><div>Anyone with SWM (you on another PC too) pastes the uploaded mod's link, then presses <b>as pack</b> in the Library — order, pins and notes come back with it.</div></div>`;
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Share as mod';
};
$('#pack-queue').onclick = async () => {
  if (!currentPack) return;
  try {
    const out = await api(`/packs/${currentPack.pack.id}/prepare`, { method: 'POST' });
    let msg = `${out.adopted} adopted from Steam, ${out.queued} queued`;
    if (out.queued > 0) { await api('/queue/run', { method: 'POST' }); msg += ' — downloading…'; }
    toast(msg);
    watchQueue();
  } catch (e) { toast(e.message, true); }
};
$('#pack-apply').onclick = async () => {
  if (!currentPack) return;
  try {
    const out = await api(`/packs/${currentPack.pack.id}/apply`, { method: 'POST', body: JSON.stringify({}) });
    toast(`Applied ${out.count} mods to Victoria 3${out.launcher ? ' — ' + out.launcher : ''}`);
  } catch (e) { toast(e.message, true); }
};

$('#pack-check').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-check');
  btn.disabled = true; btn.textContent = 'Checking…';
  try {
    const r = await api(`/packs/${currentPack.pack.id}/check`, { method: 'POST', body: JSON.stringify({}) });
    const box = $('#pack-updates');
    if (!r.updates.length) {
      box.hidden = true;
      toast(`All ${r.checked} mods current`);
    } else {
      box.hidden = false;
      box.innerHTML = `<b>${r.updates.length} of ${r.checked} updated on the Workshop:</b> ` +
        r.updates.map(u => `${esc(u.title)} (${fmtDate(u.from)} → ${fmtDate(u.to)})`).join(' · ') +
        ' — press <b>Download</b> to fetch the new versions, then <b>Apply</b>.';
    }
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Check updates';
};

const AUDIT_ICON = { ok: '✓', warn: '⚠', problem: '✗' };
$('#pack-audit-btn').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-audit-btn');
  btn.disabled = true; btn.textContent = 'Auditing…';
  try {
    const r = await api(`/packs/${currentPack.pack.id}/audit`, { method: 'POST', body: JSON.stringify({}) });
    const box = $('#pack-audit');
    box.hidden = false;
    const head = r.gameVersion
      ? `Audit vs Victoria 3 ${esc(r.gameVersion)} — ${r.items.filter(i => i.status !== 'ok').length} of ${r.items.length} flagged`
      : `Audit — game version not set in Settings, so version claims were not compared`;
    box.innerHTML = `<div class="au-head">${head}</div>` + r.items.map(i => `
      <div class="au-row ${i.status}">
        <span class="au-icon">${AUDIT_ICON[i.status]}</span>
        <div><b>${esc(i.title)}</b><div class="au-reasons">${i.reasons.map(esc).join(' · ')}${i.status !== 'ok' && /^\d+$/.test(i.id) ? ` · <button class="ghost" data-succ="${esc(i.id)}">find successor</button>` : ''}</div></div>
      </div>`).join('');
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Audit';
};

$('#pack-deep-btn').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-deep-btn');
  btn.disabled = true; btn.textContent = 'Scanning…';
  try {
    const r = await api(`/packs/${currentPack.pack.id}/deepscan`, { method: 'POST', body: JSON.stringify({}) });
    const titleOf = id => currentPack?.mods.find(m => m.mod_id === id)?.title ?? id;
    const box = $('#pack-deep');
    const rows = [];
    for (const g of r.redundancy) {
      rows.push(`<div class="au-row warn"><span class="au-icon">⚠</span><div><b>${esc(g.containerTitle)}</b> already includes: <b>${g.redundant.map(x => esc(x.title)).join(', ')}</b><div class="au-reasons">redundant in this pack (${g.redundant.map(x => esc(x.why)).join(' · ')}) — you can remove those.</div></div></div>`);
    }
    for (const c of r.conflicts) {
      const cnt = (d) => c.duplicateFiles.filter(f => f.danger === d).length;
      const parts = [];
      if (cnt('high')) parts.push(`${cnt('high')} high-risk duplicate file(s) (events/common)`);
      if (cnt('medium')) parts.push(`${cnt('medium')} localization overlap(s)`);
      if (cnt('low')) parts.push(`${cnt('low')} minor duplicate(s)`);
      if (c.sharedNamespaces.length) parts.push(`shared namespace(s): ${c.sharedNamespaces.map(esc).join(', ')}`);
      rows.push(`<div class="au-row ${c.score >= 6 ? 'problem' : c.score > 0 ? 'warn' : 'ok'}">
        <span class="au-icon">${c.score >= 6 ? '✗' : c.score > 0 ? '⚠' : '✓'}</span>
        <div><b>${esc(titleOf(c.a))}</b> vs <b>${esc(titleOf(c.b))}</b>
        <div class="au-reasons">${parts.join(' · ') || 'no overlapping files'}</div></div></div>`);
    }
    for (const h of (r.noteHints ?? [])) {
      rows.push(`<div class="au-row problem"><span class="au-icon">✗</span><div><b>${esc(titleOf(h.a))}</b> vs <b>${esc(titleOf(h.b))}</b><div class="au-reasons">${esc(h.why)}</div></div></div>`);
    }
    if (!r.scanned) rows.push('<div class="au-row ok"><span class="au-icon">ℹ</span><div>No downloaded mod folders for this pack yet — download it first, then deep scan compares real files.</div></div>');
    else if (!rows.length) rows.push('<div class="au-row ok"><span class="au-icon">✓</span><div>Nothing overlapping — the mods in this pack look independent.</div></div>');
    box.hidden = false;
    box.innerHTML = `<div class="au-head">Deep scan — ${r.scanned} downloaded mod folder(s) compared${r.redundancy.length ? `, ${r.redundancy.length} redundancy group(s)` : ''}${r.conflicts.length ? `, ${r.conflicts.length} overlap(s)` : ''}${(r.noteHints ?? []).length ? `, ${(r.noteHints ?? []).length} note-based break(s)` : ''}</div>` + rows.join('');
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Deep scan';
};

$('#pack-compat-btn').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-compat-btn');
  btn.disabled = true; btn.textContent = 'Building…';
  const box = $('#pack-compat');
  try {
    const r = await api(`/packs/${currentPack.pack.id}/compat`, { method: 'POST', body: JSON.stringify({}) });
    let html;
    if (!r.created) {
      html = `<div class="au-row ok"><span class="au-icon">✓</span><div>${esc(r.reason ?? 'Nothing to merge — no overlapping content files.')}</div></div>`;
    } else {
      const rows = [`<div class="au-row ok"><span class="au-icon">✓</span><div><b>${r.mergedFiles}</b> shadowed file(s) merged into <b>${esc(r.dir)}</b>. The patch mod <b>${esc(r.title)}</b> is now the LAST mod in the pack, so its merged copies win.</div></div>`];
      for (const m of (r.manual ?? [])) {
        rows.push(`<div class="au-row warn"><span class="au-icon">⚠</span><div><b>${esc(m.relPath)}</b><div class="au-reasons">both mods define: ${esc(m.keys.slice(0, 12).join(', '))}${m.keys.length > 12 ? ` (+${m.keys.length - 12} more)` : ''} — the later mod's copy was kept; edit that file inside the patch folder to combine both.</div></div></div>`);
      }
      if (r.skipped) rows.push(`<div class="au-row ok"><span class="au-icon">ℹ</span><div>${r.skipped} duplicate file(s) skipped (binary images/sounds or stale scan results).</div></div>`);
      html = `<div class="au-head">Compat patch — details in COMPAT-REPORT.md inside the patch folder</div>` + rows.join('');
      toast('Compat patch added to the pack — press Apply');
    }
    const packId = currentPack.pack.id;
    await openPack(packId);
    box.innerHTML = html; box.hidden = false;
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Compat patch';
};

$('#pack-crash-btn').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-crash-btn');
  btn.disabled = true; btn.textContent = 'Hunting…';
  try {
    const r = await api(`/packs/${currentPack.pack.id}/crash`, { method: 'POST', body: JSON.stringify({}) });
    const box = $('#pack-crash');
    const rows = [];
    for (const c of r.crashes) {
      const label = c.file.split(/[\\/]/).slice(-2).join(' / ');
      const tail = c.errorLines.slice(0, 8).map(l => `<div class="au-reasons">${esc(l)}</div>`).join('');
      rows.push(`<div class="au-row ok"><span class="au-icon">📄</span><div><b>${esc(label)}</b> <span class="dim">${esc(c.when.slice(0, 16).replace('T', ' '))}</span><div class="au-reasons">${c.errorLines.length} error line(s), ${c.suspectPaths.length} file path(s) mentioned${c.modHints.length ? `, ${c.modHints.length} mod reference(s)` : ''}</div>${tail}</div></div>`);
    }
    if (!r.crashes.length) {
      rows.push('<div class="au-row ok"><span class="au-icon">ℹ</span><div>No crash logs or game logs found in the Victoria 3 documents folder yet.</div></div>');
    } else if (!r.suspects.length) {
      rows.push('<div class="au-row warn"><span class="au-icon">⚠</span><div>No pack mod could be pinned to these errors with confidence — the engine only reports file paths. Read the error lines above.</div></div>');
    }
    for (const s of r.suspects) {
      rows.push(`<div class="au-row problem"><span class="au-icon">✗</span><div><b>${esc(s.title)}</b><div class="au-reasons">${s.hits.map(esc).join(' · ')}</div></div></div>`);
    }
    box.hidden = false;
    box.innerHTML = `<div class="au-head">Crash hunt — ${r.crashes.length} source(s) read${r.suspects.length ? `, ${r.suspects.length} suspect(s)` : ''}</div>` + rows.join('');
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Crash hunt';
};

// ---- community notes ----

async function loadPackNotes() {
  if (!currentPack) return;
  const ids = new Set(currentPack.mods.map(m => m.mod_id));
  const notes = (await api('/notes')).filter(n => ids.has(n.modId) || ids.has(n.targetId));
  const titleOf = id => currentPack?.mods.find(m => m.mod_id === id)?.title ?? mods.find(m => m.id === id)?.title ?? id;
  const KIND = { load_after: ['⬇', 'ok'], breaks_with: ['✗', 'problem'], works_with: ['⚠', 'warn'], info: ['ℹ', 'warn'] };
  const rows = notes.map(n => {
    const [ic, cls] = KIND[n.kind] ?? ['ℹ', 'warn'];
    return `<div class="au-row ${cls}"><span class="au-icon">${ic}</span><div><b>${esc(titleOf(n.modId))}</b>${n.targetId ? ` ⇄ <b>${esc(titleOf(n.targetId))}</b>` : ''}<div class="au-reasons">${esc(n.text)} <span class="dim">· ${esc(n.kind)} · ${esc(n.author)}</span> <button class="ghost" data-delnote="${esc(n.nid)}">×</button></div></div></div>`;
  });
  if (!rows.length) rows.push('<div class="au-row ok"><span class="au-icon">ℹ</span><div>No notes on these mods yet — press ✎ on a mod row. "load after ..." feeds Auto-order, "breaks with ..." feeds Deep scan.</div></div>');
  const box = $('#pack-notes');
  box.hidden = false;
  box.innerHTML = `<div class="au-head">Mod notes — ${notes.length} note(s) touching this pack</div>` + rows.join('');
}
$('#pack-notes-btn').onclick = async () => {
  const box = $('#pack-notes');
  if (!box.hidden) { box.hidden = true; return; }
  try { await loadPackNotes(); } catch (e) { toast(e.message, true); }
};
$('#pack-notes').addEventListener('click', async e => {
  const b = e.target.closest('[data-delnote]');
  if (!b) return;
  try { await api('/notes/' + b.dataset.delnote, { method: 'DELETE' }); await loadPackNotes(); }
  catch (err) { toast(err.message, true); }
});

// ---- successor finder (from audit rows) ----

$('#pack-audit').addEventListener('click', async e => {
  const b = e.target.closest('[data-succ]');
  if (!b || b.disabled) return;
  b.disabled = true; b.textContent = 'Searching…';
  try {
    const r = await api('/mods/' + b.dataset.succ + '/successors');
    const rows = r.candidates.length
      ? r.candidates.map(c => `<div class="au-row ok"><span class="au-icon">→</span><div><b>${esc(c.title)}</b> <span class="dim">score ${c.score}</span><div class="au-reasons">${c.reasons.map(esc).join(' · ')} — <a class="ghost-link" target="_blank" href="https://steamcommunity.com/sharedfiles/filedetails/?id=${esc(c.id)}">open on Steam</a></div></div></div>`).join('')
      : '<div class="au-row warn"><span class="au-icon">⚠</span><div>No convincing successor found — try a Workshop search in the Browse tab.</div></div>';
    b.closest('.au-row').insertAdjacentHTML('afterend', `<div class="au-head">Successor candidates${r.gameVersion ? ` (vs game ${esc(r.gameVersion)})` : ''}:</div>` + rows);
    b.textContent = 'searched';
  } catch (err) { toast(err.message, true); b.disabled = false; b.textContent = 'find successor'; }
});

// ---- save profiles tab ----

async function loadSaves() {
  const tbody = $('#sv-table tbody');
  try {
    const r = await api('/saves?appid=' + $('#sv-game').value);
    tbody.innerHTML = r.saves.map(s => `
      <tr data-save="${esc(s.save)}">
        <td>${esc(s.save)}</td>
        <td>${fmtDate(Math.floor(s.mtime / 1000))}</td>
        <td>${s.pack?.name ? esc(s.pack.name) : s.assignment ? 'pack #' + s.assignment.packId : s.match ? `<span class="dim">guess: ${esc(s.match.name)} (${Math.round(s.match.score * 100)}%)</span>` : '<span class="dim">—</span>'}</td>
        <td class="row-actions">
          <select class="sv-assign"><option value="">assign pack…</option>${packs.map(p => `<option value="${p.id}"${s.assignment?.packId === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
          ${s.assignment ? '<button class="danger ghost" data-unassign>clear</button>' : ''}
        </td>
      </tr>`).join('') || '<tr><td colspan="4" class="empty">No save files found for this game — set its documents folder in Settings if it keeps saves elsewhere.</td></tr>';
  } catch (e) { toast(e.message, true); }
}
$('#sv-game').onchange = loadSaves;
$('#sv-refresh').onclick = loadSaves;
$('#sv-table').addEventListener('change', async e => {
  const sel = e.target.closest('.sv-assign');
  if (!sel?.value) return;
  try {
    await api('/saves', { method: 'POST', body: JSON.stringify({ save: sel.closest('tr').dataset.save, pack_id: Number(sel.value) }) });
    toast('Save linked to pack'); await loadSaves();
  } catch (err) { toast(err.message, true); }
});
$('#sv-table').addEventListener('click', async e => {
  if (!e.target.closest('[data-unassign]')) return;
  try {
    await api('/saves?save=' + encodeURIComponent(e.target.closest('tr').dataset.save), { method: 'DELETE' });
    await loadSaves();
  } catch (err) { toast(err.message, true); }
});

$('#pack-order-btn').onclick = async () => {
  if (!currentPack) return;
  const btn = $('#pack-order-btn');
  btn.disabled = true; btn.textContent = 'Solving…';
  try {
    const r = await api(`/packs/${currentPack.pack.id}/order/solve`, { method: 'POST', body: JSON.stringify({}) });
    const box = $('#pack-order');
    const rows = [];
    if (!r.edges) rows.push('<div class="au-row ok"><span class="au-icon">✓</span><div>No dependency links found between these mods — order left as is.</div></div>');
    for (const m of r.moved) rows.push(`<div class="au-row ok"><span class="au-icon">↑</span><div><b>${esc(m.title)}</b><div class="au-reasons">moved ${m.from + 1} → ${m.to + 1}</div></div></div>`);
    for (const c of r.cycles) rows.push(`<div class="au-row warn"><span class="au-icon">⚠</span><div>Circular dependency involving <b>${esc(c)}</b> — left in current order.</div></div>`);
    for (const x of r.missing) rows.push(`<div class="au-row warn"><span class="au-icon">⚠</span><div>Missing dependency: <b>${esc(x.title)}</b> is required by a mod in this pack (${esc(x.why)})${/^\d+$/.test(x.id) ? ` — <a class="ghost-link" href="https://steamcommunity.com/sharedfiles/filedetails/?id=${esc(x.id)}" target="_blank">open on Steam</a>` : ''}</div></div>`);
    box.hidden = false;
    box.innerHTML = `<div class="au-head">Auto-order — ${r.edges} dependency edge(s) found${r.changed ? ', order updated' : ', nothing to move'}</div>` + rows.join('');
    if (r.changed && currentPack) await openPack(currentPack.pack.id), $('#pack-order').hidden = false;
    await refreshLists();
  } catch (e) { toast(e.message, true); }
  btn.disabled = false; btn.textContent = 'Auto-order';
};

async function launcherToggle(enabled) {  if (!currentPack) return;
  try {
    const r = await api(`/packs/${currentPack.pack.id}/launcher`, { method: 'POST', body: JSON.stringify({ enabled }) });
    toast(`${enabled ? 'Enabled' : 'Disabled'} ${r.toggled} mod(s) in playset "${r.playset}"${r.added ? ` (${r.added} newly registered)` : ''}`);
  } catch (e) { toast(e.message, true); }
}
$('#pack-launcher-on').onclick = () => launcherToggle(true);
$('#pack-launcher-off').onclick = () => launcherToggle(false);

let queueTimer = null;
function watchQueue() {
  const box = $('#queue-box');
  box.hidden = false;
  clearInterval(queueTimer);
  queueTimer = setInterval(pollQueue, 1500);
  pollQueue();
}
async function pollQueue() {
  try {
    const q = await api('/queue');
    const done = q.rows.filter(r => r.status === 'done').length;
    const pend = q.rows.filter(r => r.status === 'pending' || r.status === 'running').length;
    $('#queue-status').textContent = q.running
      ? `Downloading… ${done} done, ${pend} left`
      : `Queue idle — ${done} done${q.rows.some(r => r.status === 'failed') ? ', ' + q.rows.filter(r => r.status === 'failed').length + ' failed' : ''}`;
    $('#queue-logs').textContent = q.logs.join('\n');
    if (!q.running && pend === 0) { clearInterval(queueTimer); queueTimer = null; if (currentPack) openPack(currentPack.pack.id); }
  } catch { clearInterval(queueTimer); queueTimer = null; }
}

$('#pack-delete').onclick = async () => {
  if (!currentPack || !confirm('Delete this pack? Files go to the SWM trash.')) return;
  await api('/packs/' + currentPack.pack.id, { method: 'DELETE' });
  showView('packs'); refreshLists().then(renderPacks);
};

$('#pack-mods').addEventListener('click', async e => {
  if (!currentPack) return;
  const li = e.target.closest('li[data-mod]'); if (!li) return;
  const id = li.dataset.mod;
  const ids = [...$('#pack-mods').querySelectorAll('li[data-mod]')].map(x => x.dataset.mod);
  const i = ids.indexOf(id);
  const move = n => api('/packs/' + currentPack.pack.id + '/order', { method: 'PUT', body: JSON.stringify({ ids: swap(ids, i, n) }) });
  const btn = e.target;
  try {
    if (btn.dataset.up) await move(Math.max(0, i - 1));
    else if (btn.dataset.down) await move(Math.min(ids.length - 1, i + 1));
    else if (btn.dataset.rm) await api(`/packs/${currentPack.pack.id}/mods/${id}`, { method: 'DELETE' });
    else if (btn.dataset.pin) {
      const cur = currentPack.mods.find(m => m.mod_id === id);
      await api(`/packs/${currentPack.pack.id}/mods/${id}`, { method: 'PATCH', body: JSON.stringify({ pin_version: cur?.pinned_version ? null : (cur?.time_updated || null) }) });
    } else if (btn.dataset.note) {
      const cur = currentPack.mods.find(m => m.mod_id === id);
      const note = prompt('Pack note for this mod:', cur?.note ?? '');
      if (note !== null) await api(`/packs/${currentPack.pack.id}/mods/${id}`, { method: 'PATCH', body: JSON.stringify({ note }) });
    } else if (btn.dataset.qn) {
      const cur = currentPack.mods.find(m => m.mod_id === id);
      const text = prompt(`Note for "${cur?.title ?? id}" — e.g. "load after Some Mod" or "breaks with Other Mod":`, '');
      if (text && text.trim()) {
        const n = await api('/notes', { method: 'POST', body: JSON.stringify({ modId: id, text: text.trim() }) });
        toast(`Saved ${n.kind.replace('_', ' ')} note${n.targetId ? ' (linked to a mod)' : ''}`);
        await openPack(currentPack.pack.id); await refreshLists(); await loadPackNotes();
        return;
      }
    } else return;
    await openPack(currentPack.pack.id); await refreshLists();
  } catch (err) { toast(err.message, true); }
});

$('#lib-table').addEventListener('change', async e => {
  const sel = e.target.closest('.add-to');
  if (sel?.value) {
    const id = sel.closest('tr').dataset.mod;
    try { await api(`/packs/${sel.value}/mods`, { method: 'POST', body: JSON.stringify({ id }) }); toast('Added to pack'); }
    catch (err) { toast(err.message, true); }
    sel.value = '';
  }
});
$('#lib-table').addEventListener('click', async e => {
  const fam = e.target?.dataset?.family;
  if (fam) {
    try {
      const f = await api('/family/' + encodeURIComponent(fam));
      const box = $('#lib-family');
      box.hidden = false;
      const link = (x) => `<b>${esc(x.title)}</b> <span class="au-reasons">(${esc(x.why)})</span>`;
      box.innerHTML = `<div class="au-head">Family of “${esc(f.base?.title ?? fam)}” — within your library</div>` +
        (f.needs.length ? `<div class="au-row ok"><span class="au-icon">↑</span><div>It needs: ${f.needs.map(link).join(', ')}</div></div>` : '') +
        (f.children.length ? f.children.map(c => `<div class="au-row ok"><span class="au-icon">↓</span><div>${link(c)} is made for it</div></div>`).join('') :
          '<div class="au-row"><span class="au-icon">·</span><div>No library mods declare it as a base. Add more mods (or whole collections) — the family grows as the library does.</div></div>');
      box.scrollIntoView({ block: 'nearest' });
    } catch (err) { toast(err.message, true); }
    return;
  }
  const ap = e.target?.dataset?.aspack;
  if (ap) {
    try {
      const out = await api('/mods/' + ap + '/as-pack', { method: 'POST' });
      await refreshLists();
      openPack(out.pack.id);
      toast(`Pack “${out.pack.name}” rebuilt — ${out.added} mods${out.missing.length ? ', ' + out.missing.length + ' gone from Steam' : ''}${out.notesApplied ? ', ' + out.notesApplied + ' notes' : ''}`);
    } catch (err) { toast(err.message, true); }
    return;
  }
  const id = e.target?.dataset?.remove;
  if (id && confirm('Remove this mod from the library?')) {
    await api('/mods/' + id, { method: 'DELETE' });
    await refreshLists(); renderLibrary();
  }
});

$('#tm-file').onchange = async e => {
  const f = e.target.files?.[0]; if (!f) return;
  try {
    const text = await f.text();
    const plan = await api('/migrate/plan', { method: 'POST', body: JSON.stringify({ text }) });
    if (!confirm(`Userscript export: ${plan.mods.length} mods, ${plan.lists.length} pack(s).\n${plan.warnings.slice(0, 3).join('\n')}\n\nMigrate into your library?`)) return;
    const out = await api('/migrate', { method: 'POST', body: JSON.stringify({ text }) });
    await refreshLists();
    toast(`Migrated: ${out.addedMods} mods, ${out.addedPacks} packs${out.warnings.length ? ' · ' + out.warnings.length + ' notes' : ''}`);
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
};

function swap(arr, i, j) { const a = [...arr]; [a[i], a[j]] = [a[j], a[i]]; return a; }

// ---- browse tab ----

let brPage = 1, brTotalPages = 1, brItems = [];
const fmtNum = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : n ?? '—';

// Version badges: mods claim compatibility in their title/description ("1.15", "for 1.14.3").
const VER_KEY = { 529340: 'v3', 3450310: 'eu5', 394360: 'hoi4', 236850: 'eu4', 281990: 'stellaris' };
let gameVersCache = null;
async function ensureGameVers() {
  if (!gameVersCache) { try { gameVersCache = await api('/settings'); } catch { gameVersCache = {}; } }
  const k = VER_KEY[$('#br-game').value];
  return (k && gameVersCache[k + '.version']) || '';
}
const fmtUpd = u => { if (u == null || u === '') return null; const d = new Date(typeof u === 'number' ? u * 1000 : u); return isNaN(d) ? null : d; };
function claimVer(text) {
  let best = null;
  for (const m of (text ?? '').matchAll(/\b([1-9])\.(\d{1,2})(?:\.(\d{1,2}))?\b/g)) {
    const v = [+m[1], +m[2], +(m[3] ?? 0), m[3] != null];
    if (!best || v[0] > best[0] || (v[0] === best[0] && (v[1] > best[1] || (v[1] === best[1] && v[2] > best[2])))) best = v;
  }
  return best;
}
const verLabel = c => `${c[0]}.${c[1]}${c[3] ? '.' + c[2] : ''}`;
// fit = same major.minor, and an exact patch claim must not exceed the game's patch;
// a bare "1.15" fits any 1.15.x. Newer claims are a warning, not a pass.
function verVerdict(c, gv) {
  const g = String(gv).split('.').map(Number);
  if (c[0] !== g[0]) return c[0] > g[0] ? 'newer' : 'older';
  if (c[1] !== g[1]) return c[1] > g[1] ? 'newer' : 'older';
  if (c[3] && c[2] > (g[2] ?? 0)) return 'newer';
  return 'fit';
}
const verNote = (v, gv) => v === 'fit' ? 'fits your game' : v === 'newer' ? 'needs newer than your ' + gv : 'older than your ' + gv;

async function browseRun() {
  $('#br-grid').innerHTML = '<p class="empty">Loading…</p>';
  try {
    const gv = await ensureGameVers();
    const out = await api('/browse?appid=' + $('#br-game').value + '&q=' + encodeURIComponent($('#br-q').value.trim()) +
      '&sort=' + $('#br-sort').value + '&p=' + brPage);
    brItems = out.items; brTotalPages = out.totalPages || 1;
    $('#br-pageinfo').textContent = `page ${out.page} / ${brTotalPages} · ${out.total ?? '?'} mods` + (gv ? ` · game ${gv}` : '');
    $('#br-prev').disabled = out.page <= 1;
    $('#br-next').disabled = out.page >= brTotalPages;
    $('#br-grid').innerHTML = brItems.map(m => {
      const c = claimVer((m.title ?? '') + ' ' + (m.subtitle ?? ''));
      const upd = fmtUpd(m.updated);
      const verdict = c && gv ? verVerdict(c, gv) : null;
      const verHtml = c ? `<div class="card-meta"><span class="badge ${!gv ? 'v-claim' : verdict === 'fit' ? 'v-ok' : 'v-bad'}">${verLabel(c)}</span>${gv ? ` <span class="v-note ${verdict === 'fit' ? 'ok' : 'bad'}">${esc(verNote(verdict, gv))}</span>` : ''}</div>` : '';
      return `
      <div class="card bcard" data-bid="${esc(m.id)}">
        ${m.previewUrl ? `<img loading="lazy" src="${esc(m.previewUrl)}" alt="">` : ''}
        <div class="card-title ell">${esc(m.title)}</div>
        <div class="card-meta dim">${esc(m.author ?? '')}</div>
        <div class="card-meta">★ ${fmtNum(m.subscriptions)} subs${m.votes != null ? ' · ' + fmtNum(m.votes) + ' votes' : ''}</div>
        <div class="card-meta dim">${upd ? 'updated ' + upd.toLocaleDateString() : ''}</div>
        ${verHtml}
      </div>`;
    }).join('') || '<p class="empty">Nothing found.</p>';
  } catch (e) { $('#br-grid').innerHTML = `<p class="empty">Browse failed: ${esc(e.message)}</p>`; }
}

$('#br-go').onclick = () => { brPage = 1; browseRun(); };
$('#br-q').onkeydown = e => { if (e.key === 'Enter') { brPage = 1; browseRun(); } };
$('#br-sort').onchange = () => { brPage = 1; browseRun(); };
$('#br-game').onchange = () => { brPage = 1; browseRun(); };
$('#br-prev').onclick = () => { if (brPage > 1) { brPage--; browseRun(); } };
$('#br-next').onclick = () => { if (brPage < brTotalPages) { brPage++; browseRun(); } };

$('#br-grid').addEventListener('click', e => {
  const card = e.target.closest('[data-bid]');
  if (card) openBrowseDetail(card.dataset.bid);
});

async function openBrowseDetail(id) {
  const item = brItems.find(m => m.id === id);
  $('#br-grid').style.display = 'none';
  document.querySelector('.br-pager').style.display = 'none';
  $('#br-detail').hidden = false;
  $('#br-d-title').textContent = item?.title ?? id;
  if (item) {
    const upd = fmtUpd(item.updated);
    const c = claimVer((item.title ?? '') + ' ' + (item.subtitle ?? ''));
    const gv = await ensureGameVers();
    const verdict = c && gv ? verVerdict(c, gv) : null;
    $('#br-d-meta').textContent = `${item.author ?? ''} · ${fmtNum(item.subscriptions)} subscriptions · ${fmtNum(item.votes)} votes` +
      (upd ? ` · updated ${upd.toLocaleDateString()}` : '') +
      (c ? ` · claims ${verLabel(c)}${gv ? ` (${verNote(verdict, gv)})` : ''}` : '');
  } else $('#br-d-meta').textContent = '';
  $('#br-d-steam').href = 'https://steamcommunity.com/sharedfiles/filedetails/?id=' + id;
  $('#br-d-shots').innerHTML = ''; $('#br-d-desc').textContent = 'Loading details…'; $('#br-d-comments').innerHTML = '';
  $('#br-d-pack').dataset.mod = id;
  try {
    const [det] = await api('/workshop/details', { method: 'POST', body: JSON.stringify({ ids: [id] }) });
    $('#br-d-desc').textContent = det?.description ? det.description.slice(0, 1500) : 'No description.';
  } catch (e) { $('#br-d-desc').textContent = 'Description unavailable: ' + e.message; }
  api('/browse/extra/' + id).then(x => {
    $('#br-d-shots').innerHTML = (x.screenshots ?? []).slice(0, 8).map(s => `<img loading="lazy" src="${esc(s)}" alt="">`).join('');
  }).catch(() => {});
  api('/browse/comments/' + id + '?limit=10').then(cs => {
    $('#br-d-comments').innerHTML = cs.map(c => `<li><b>${esc(c.author)}</b> <span class="dim">${c.time ?? ''}</span><p>${esc(c.text.slice(0, 400))}</p></li>`).join('') || '<li class="empty">No comments.</li>';
  }).catch(() => { $('#br-d-comments').innerHTML = '<li class="empty">Comments unavailable.</li>'; });
}
$('#br-back').onclick = () => {
  $('#br-detail').hidden = true;
  $('#br-grid').style.display = '';
  document.querySelector('.br-pager').style.display = '';
};
$('#br-d-pack').addEventListener('change', async e => {
  const packId = e.target.value, modId = e.target.dataset.mod;
  if (!packId || !modId) return;
  try {
    await api(`/packs/${packId}/mods`, { method: 'POST', body: JSON.stringify({ id: modId }) });
    toast('Added to pack');
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
});

// ---- launch menu (game, launcher, folders, per-game extras) ----

async function openLaunchMenu(btn, appid) {
  const menu = $('#launch-menu');
  if (!menu.hidden && menu.dataset.appid === String(appid)) { menu.hidden = true; return; }
  try {
    const { actions } = await api('/launch/' + appid);
    menu.innerHTML = actions.map(a => `
      <button class="lm-item${a.available ? '' : ' off'}" data-act="${esc(a.id)}" data-avail="${a.available ? 1 : 0}" ${a.available ? '' : 'disabled'}>
        ${esc(a.label)}${a.available ? '' : `<span class="lm-detail">${esc(a.detail)}</span>`}
      </button>`).join('');
    const r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 300)) + 'px';
    menu.style.top = (r.bottom + window.scrollY + 6) + 'px';
    menu.dataset.appid = String(appid);
    menu.hidden = false;
  } catch (e) { toast(e.message, true); }
}

$('#launch-menu').addEventListener('click', async e => {
  const it = e.target.closest('.lm-item');
  if (!it || it.dataset.avail !== '1') return;
  try {
    const r = await api('/launch/' + $('#launch-menu').dataset.appid, { method: 'POST', body: JSON.stringify({ action: it.dataset.act }) });
    toast(`${r.game}: ${r.did}`);
  } catch (err) { toast(err.message, true); }
  $('#launch-menu').hidden = true;
});

document.addEventListener('click', e => {
  if (!e.target.closest('#launch-menu') && !e.target.closest('[data-lm]')) $('#launch-menu').hidden = true;
});

$('#pack-launch-btn').onclick = e => {
  if (currentPack) openLaunchMenu(e.currentTarget, currentPack.pack.appid);
};

// ---- settings ----
const SET_KEYS = {
  'download.engine': '#set-download-engine',
  'steamcmd.path': '#set-steamcmd',
  'steam.root': '#set-steamroot',
  'v3.docs': '#set-v3docs',
  'v3.version': '#set-gamever',
  'v3.exe': '#set-v3exe',
  'eu5.exe': '#set-eu5exe',
  'stellaris.exe': '#set-stellarisexe',
  'eu5.docs': '#set-eu5docs',
  'eu5.version': '#set-eu5ver'
};

async function loadSettings() {
  try {
    const s = await api('/settings');
    for (const [key, sel] of Object.entries(SET_KEYS)) $(sel).value = s[key] ?? '';
    $('#set-status').textContent = '';
    await Promise.all([showDetected(), loadProto()]);
  } catch (e) { $('#set-status').textContent = e.message; }
}

async function showDetected() {
  try {
    const st = await api('/status');
    const gameRows = await Promise.all(Object.values(st.games || {}).map(async (g) => {
      const lz = await api('/launcher?appid=' + g.appid);
      return `<div>${esc(g.name)} docs: <b>${esc(g.docs || 'not found')}</b>${g.running ? ' — <b>game is running</b>, close it before Apply' : ''}
        <button class="ghost" data-lm data-lm-appid="${esc(g.appid)}">Launch ▾</button>
        <div class="dim">Playset <b>${esc(lz.activePlayset || 'none')}</b>: ${lz.enabledMods} mod(s) enabled${lz.running ? ' — <b>launcher is running</b>' : ''}</div></div>`;
    }));
    $('#set-detected').innerHTML = gameRows.join('') + `
      <div>Steam roots: <b>${esc((st.steam.roots || []).join(', ') || 'not found')}</b></div>
      <div>SteamCMD: <b>${esc(st.steamcmd || 'not found')}</b></div>`;
  } catch (e) { $('#set-detected').textContent = 'Detection failed: ' + e.message; }
}

$('#set-detected').addEventListener('click', e => {
  const b = e.target.closest('[data-lm-appid]');
  if (b) openLaunchMenu(b, b.dataset.lmAppid);
});

$('#set-save').onclick = async () => {
  try {
    for (const [key, sel] of Object.entries(SET_KEYS)) {
      await api('/settings', { method: 'POST', body: JSON.stringify({ key, value: $(sel).value.trim() }) });
    }
    $('#set-status').textContent = 'Saved. Empty path fields mean “auto-detect”.';
  } catch (e) { $('#set-status').textContent = e.message; }
};
$('#set-detect').onclick = () => { showDetected(); };
$('#set-shortcut').onclick = async () => {
  try {
    await api('/shortcut', { method: 'POST', body: JSON.stringify({}) });
    toast('Desktop shortcut created — double-click “Steam Workshop Manager” to launch the app');
  } catch (e) { toast(e.message, true); }
};
async function loadProto() {
  try {
    const p = await api('/protocol');
    $('#set-proto-status').textContent = p.registered ? 'swm:// links are enabled on this PC' : 'swm:// links not enabled (browser buttons fall back to copy)';
  } catch { $('#set-proto-status').textContent = ''; }
}
$('#set-proto-reg').onclick = async () => {
  try { const r = await api('/protocol', { method: 'POST', body: JSON.stringify({}) }); toast(r.detail, !r.ok); loadProto(); }
  catch (e) { toast(e.message, true); }
};
$('#set-proto-del').onclick = async () => {
  try { const r = await api('/protocol', { method: 'POST', body: JSON.stringify({ remove: true }) }); toast(r.detail, !r.ok); loadProto(); }
  catch (e) { toast(e.message, true); }
};
$('#set-prune').onclick = async () => {
  try {
    const r = await api('/cache/prune', { method: 'POST', body: JSON.stringify({}) });
    toast(`Cache swept: ${r.removedDirs} folder(s), ${r.freedMb} MB freed`);
  } catch (e) { toast(e.message, true); }
};

// ---- boot ----
if (!token) { document.body.innerHTML = '<p style="padding:2rem">Open SWM from the URL printed in its console (it includes the session token).</p>'; throw new Error('no token'); }
await refreshLists();
renderPacks();
showView('packs');
