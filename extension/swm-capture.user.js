// ==UserScript==
// @name         Steam Workshop Manager — Capture
// @namespace    swm-capture
// @version      0.1
// @description  One-click "send to SWM" buttons on Steam Workshop pages (capture-only companion for Steam Workshop Manager).
// @author       SWM
// @license      MIT
// @match        https://steamcommunity.com/sharedfiles/filedetails*
// @match        https://steamcommunity.com/app/529340/*
// @run-at       document-idle
// @noframes
// @grant        none
// ==/UserScript==

/*
 * DESIGN RULE (from SWM): capture-only. This script never rebuilds Steam's
 * social layer — the SWM app is the primary surface. It only moves items
 * INTO the app via the swm:// protocol.
 *
 * Why clipboard fallback + toasts: if swm:// is not registered on the OS,
 * navigating to it fails silently, so every action also copies the same
 * payload to the clipboard ("paste it in SWM" works via the app's paste bar).
 *
 * Why no localhost fetch: the SWM web UI runs on an EPHEMERAL port with a
 * per-session token, so a userscript can never discover it. Protocol +
 * clipboard only. @grant none — plain navigator.clipboard with an
 * execCommand('copy') textarea fallback.
 */

(() => {
  'use strict';

  const UI_CLASS = 'swm-ui'; // every node we inject carries this class; scans skip it

  /* ---------------- swm protocol ---------------- */

  const swmAddUri = (id) => `swm://add-mod/${id}`;

  function sendToSWM(uri) {
    // 1) hand the URI to the OS (opens SWM if swm:// is registered)
    try { window.location.href = uri; } catch (e) { /* ignore */ }
    // 2) always copy as fallback (protocol may be unregistered → silent no-op)
    copyText(uri);
  }

  /* ---------------- clipboard ---------------- */

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
    } else {
      legacyCopy(text);
    }
  }

  function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.className = UI_CLASS;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
  }

  /* ---------------- toast ---------------- */

  let toastEl = null;
  let toastTimer = 0;

  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = `${UI_CLASS} swm-toast`;
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('swm-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('swm-show'), 4200);
  }

  /* ---------------- styles ---------------- */

  function injectStyles() {
    const css = `
      .swm-btn {
        display: inline-block; margin-left: 8px; padding: 5px 12px;
        border-radius: 2px; border: 1px solid rgba(120,190,255,.45);
        background: linear-gradient(180deg,#2a475e,#1a2f3d);
        color: #c9e6ff !important; font-size: 12px; line-height: 1.3;
        cursor: pointer; vertical-align: middle; text-decoration: none;
        font-family: motiva_sans, Arial, sans-serif;
      }
      .swm-btn:hover { background: linear-gradient(180deg,#35597a,#22405a); border-color: rgba(150,215,255,.7); }
      .swm-btn-swm { margin: 4px 0 0 6px; padding: 1px 7px; font-size: 11px; }
      .swm-toast {
        position: fixed; bottom: 24px; left: 50%; transform: translate(-50%,16px);
        z-index: 999999; max-width: 80vw;
        background: rgba(20,26,34,.96); color: #d8ecff;
        border: 1px solid rgba(120,190,255,.5); border-radius: 4px;
        padding: 10px 18px; font-size: 13px; pointer-events: none;
        opacity: 0; transition: opacity .25s, transform .25s;
        font-family: motiva_sans, Arial, sans-serif;
      }
      .swm-toast.swm-show { opacity: 1; transform: translate(-50%,0); }
    `;
    const style = document.createElement('style');
    style.id = 'swm-capture-style';
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* ---------------- button factory ---------------- */

  function makeButton(label, title, onClick, compact) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `${UI_CLASS} swm-btn${compact ? ' swm-btn-swm' : ''}`;
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onClick();
    });
    return b;
  }

  const SEND_MSG = 'Sending to SWM… (if nothing opens, the link is copied — paste it in SWM)';

  function addModAction(id) {
    sendToSWM(swmAddUri(id));
    toast(SEND_MSG);
  }

  /* ---------------- detail / collection pages ---------------- */

  const FILE_ID_RE = /sharedfiles\/filedetails\/?\?id=(\d+)/;

  function currentPageItemId() {
    const m = location.href.match(FILE_ID_RE);
    return m ? m[1] : null;
  }

  function isCollectionPage() {
    // verified on a real collection page: div.collectionHeader wraps the
    // "A collection of N items" block; .collectionControls holds "Items (N)"
    return !!document.querySelector('.collectionHeader, .collectionControls');
  }

  function setupDetailPage() {
    const id = currentPageItemId();
    if (!id) return;

    if (isCollectionPage()) {
      // collection/list detail → copy the page URL; SWM paste bar auto-detects lists
      const anchor =
        document.querySelector('.collectionControls') ||
        document.querySelector('.collectionHeader');
      if (anchor) {
        const btn = makeButton('Import collection to SWM',
          'Copy this collection link and paste it in SWM', () => {
            copyText(location.href.split('#')[0]);
            toast('Collection link copied — paste it in SWM');
          });
        anchor.appendChild(btn);
        anchor.dataset.swmDone = '1';
      }
      // child item cards in the collection still get per-mod SWM buttons via scanCards
    } else {
      // single mod → add by id. Verified anchors on a real filedetails page:
      // #SubscribeItemBtn sits in the subscribe box; .workshopItemTitle in the header.
      if (document.querySelector('.swm-detail-btn')) return;
      const anchor =
        document.querySelector('#SubscribeItemBtn')?.parentElement ||
        document.querySelector('.game_area_purchase_game') ||
        document.querySelector('.workshopItemTitle')?.parentElement;
      if (!anchor) return;
      const btn = makeButton('Add to SWM', `swm://add-mod/${id}`,
        () => addModAction(id));
      btn.classList.add('swm-detail-btn');
      // place next to the Subscribe button row, else directly after the title
      const row = anchor.closest('.game_area_purchase_game') || anchor.parentElement;
      row.insertBefore(btn, anchor.nextSibling);
    }
  }

  /* ---------------- card scan (browse/search/collection items) ---------------- */

  function scanCards(root) {
    const links = (root || document).querySelectorAll(
      'a[href*="sharedfiles/filedetails"][href*="id="]');
    const selfId = currentPageItemId();
    for (const a of links) {
      if (a.closest('.' + UI_CLASS)) continue;       // inside our own UI
      if (a.dataset.swmDone) continue;               // already processed
      const m = a.href.match(FILE_ID_RE);
      if (!m || m[1] === selfId) continue;           // not an item link / current page
      if (!isCardLink(a)) continue;
      a.dataset.swmDone = '1';
      const btn = makeButton('SWM', `Add item ${m[1]} to SWM`,
        () => addModAction(m[1]), true);
      insertNearCard(a, btn);
    }
  }

  // Heuristic: the link labels a visible item card (has text, reasonable length).
  function isCardLink(a) {
    const label = (a.textContent || '').trim();
    if (!label || label.length > 120) return false;
    const card = a.closest('.item, .grid_view_card, [class*="item"]');
    return !!card;
  }

  function insertNearCard(a, btn) {
    const card = a.closest('.item, .grid_view_card, [class*="item"]');
    if (card) {
      card.appendChild(btn);
      card.dataset.swmDone = '1';
      return;
    }
    a.insertAdjacentElement('afterend', btn);
  }

  /* ---------------- bootstrap + SPA re-render handling ---------------- */

  // steamcommunity browse is an SPA with infinite scroll: watch the DOM and
  // rescan (debounced). dataset flags make injection idempotent.
  let scanQueued = false;
  function queueScan(root) {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(() => {
      scanQueued = false;
      scanCards(root && root.nodeType === 1 ? root : document);
    }, 250);
  }

  function startObserver() {
    const target = document.getElementById('sharedfiles_content_ctn') ||
      document.getElementById('mainContentsCollection') ||
      document.body;
    new MutationObserver((muts) => {
      for (const mu of muts) {
        for (const n of mu.addedNodes) {
          if (n.nodeType === 1 && !n.closest('.' + UI_CLASS) && n !== document.head) {
            queueScan(n);
          }
        }
      }
    }).observe(target, { childList: true, subtree: true });
  }

  function init() {
    if (document.getElementById('swm-capture-style')) return; // double-inject guard
    injectStyles();
    setupDetailPage();
    scanCards(document);
    startObserver();
    // detail pages also re-run the header setup if Steam patches the DOM late
    setTimeout(() => { setupDetailPage(); scanCards(document); }, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
