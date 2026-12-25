// Skymods.io → ModsBase HTTP mirror resolution (harvested from the v6.4 userscript).
// SteamCMD cannot fetch workshop files for games the account doesn't own (depot keys),
// so downloads for e.g. Game-Pass Victoria 3 go through the public mirror chain instead:
//   beta.skymods.io search → modsbase file page → one-shot POST → signed direct zip link.

import { paths } from '../platform.ts';
import { curlDoc, curlDownload } from './curl.ts';
import { extractArchive, findModRoot, installMod } from './install.ts';
import type { Store } from '../db.ts';
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SKY_BASE = 'https://beta.skymods.io';
const MODSBASE_PAGE_RE = /https?:\/\/modsbase\.com\/[A-Za-z0-9_-]{4,}\/[^"'\s\\<>]+?\.html/g;
const MODSBASE_GONE = /file not found|no such file|file (?:was )?(?:removed|deleted)|has been removed/i;

const clean = (u: string) => u.replace(/\\u0026/g, '&').replace(/\\u002f/gi, '/').replace(/\\+$/, '');

async function getHtml(url: string, referer?: string): Promise<string> {
  const r = await curlDoc(url, { referer });
  if (r.status >= 400) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return r.body;
}

/** Find the ModsBase file page for a workshop id via the skymods search index. */
export async function findModsbasePage(workshopId: string): Promise<string> {
  const html = await getHtml(`${SKY_BASE}/search?q=${encodeURIComponent(workshopId)}`);
  if (!html.includes(`filedetails/?id=${workshopId}`)) {
    // Search may fuzzy-match; make sure the card really points at this workshop item.
    const exact = new RegExp(`filedetails[^"]*\\bid=${workshopId}\\b`);
    if (!exact.test(html)) throw new Error(`Not on Skymods yet: ${workshopId}`);
  }
  const pages = [...new Set((html.match(MODSBASE_PAGE_RE) ?? []).map(clean))];
  if (pages.length) return pages[0]!;

  // Fallback: follow the first matching mod-page link, then its download anchor.
  const modPages = [...new Set([...html.matchAll(/href="(\/[a-z0-9-]+\/\d+)"/g)].map(m => m[1]!))].slice(0, 3);
  for (const rel of modPages) {
    const page = await getHtml(SKY_BASE + rel).catch(() => '');
    const dl = page.match(/href="(https?:\/\/modsbase\.com\/[^"]+?)"/);
    const hit = dl ? clean(dl[1]!) : (page.match(MODSBASE_PAGE_RE) ?? [])[0];
    if (hit && page.includes(workshopId)) return hit;
  }
  throw new Error(`No ModsBase mirror found for ${workshopId}`);
}

/** Turn a modsbase file-page URL into the short-lived signed direct file URL. */
export async function resolveDirectUrl(modsbaseUrl: string): Promise<string> {
  const code = new URL(modsbaseUrl).pathname.split('/').filter(Boolean)[0] ?? '';

  // One-shot: modsbase's root accepts the form directly and skips the countdown.
  const oneShot = await curlDoc('https://modsbase.com/', {
    referer: modsbaseUrl,
    post: new URLSearchParams({ op: 'download2', id: code, rand: '', referer: modsbaseUrl, method_free: '', method_premium: '' }).toString()
  }).catch(() => null);
  if (oneShot && (oneShot.status === 404 || oneShot.status === 410)) throw new Error('File gone from ModsBase');
  if (oneShot && oneShot.status < 400) {
    const quick = extractFileLink(oneShot.body, modsbaseUrl);
    if (quick) return quick;
  }

  // Regular flow: GET the file page, wait out its countdown, POST the hidden F1 form.
  const html = await getHtml(modsbaseUrl);
  if (MODSBASE_GONE.test(html)) throw new Error('File gone from ModsBase');
  const already = extractFileLink(html, modsbaseUrl);
  if (already) return already;
  if (/cf-turnstile|g-recaptcha|name="password"/i.test(html)) throw new Error('ModsBase wants a captcha — try again later');

  const form = html.match(/<form[^>]*name="F1"[^>]*>([\s\S]*?)<\/form>/i)?.[1] ?? '';
  const fields: Record<string, string> = {};
  for (const inp of form.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)) {
    const tag = inp[0];
    const name = tag.match(/name="([^"]+)"/)?.[1];
    const value = tag.match(/value="([^"]*)"/)?.[1] ?? '';
    if (name) fields[name] = value;
  }
  if (!Object.keys(fields).length) throw new Error('ModsBase page has no download form');
  const wait = Math.min(Number(html.match(/id="countdown"[^>]*data-total="(\d+)"/)?.[1] ?? 6) + 1, 31);
  await new Promise(r => setTimeout(r, wait * 1000));

  const res = await curlDoc(modsbaseUrl, {
    referer: modsbaseUrl,
    post: new URLSearchParams(fields).toString()
  });
  if (res.status >= 400) throw new Error(`ModsBase answered HTTP ${res.status}`);
  const final = extractFileLink(res.body, modsbaseUrl);
  if (!final) throw new Error('ModsBase did not return a download link');
  return final;
}

function extractFileLink(html: string, base: string): string | null {
  let href = html.match(/<a[^>]+class="dl2-btn"[^>]+href="([^"]+)"/i)?.[1]
    ?? html.match(/href="([^"]*response-content-disposition[^"]*)"/i)?.[1];
  if (!href) return null;
  href = clean(href).replace(/&amp;/g, '&');
  if (!/^https:\/\//i.test(href) || /\.html?($|\?)/i.test(href)) return null;
  return href;
}

/** Filename advertised by the signed link (response-content-disposition). */
export function mirrorFileName(directUrl: string): string | undefined {
  const cd = new URL(directUrl).searchParams.get('response-content-disposition') ?? '';
  const m = cd.match(/filename\*?=(?:utf-8'')?"?([^";]+)"?/i);
  return m ? decodeURIComponent(m[1]!) : undefined;
}

/**
 * Download + install one workshop item through the mirror chain.
 * Returns the cache path, same contract as the steamcmd engine.
 */
export async function mirrorFetchItem(store: Store, modId: string, appid: number, version: number, onLog: (s: string) => void): Promise<string> {
  const page = await findModsbasePage(modId);
  onLog(`Mirror: ${page.slice(0, 80)}`);
  const direct = await resolveDirectUrl(page);
  const name = mirrorFileName(direct) ?? `${modId}.zip`;

  const dir = join(paths.cache(), 'staging', 'mirror', modId);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  onLog(`Downloading ${name}…`);
  const file = join(dir, name);
  await curlDownload(direct, file, onLog);

  const lower = name.toLowerCase();
  let root = dir;
  if (/\.(zip|tar|tar\.gz|tgz)$/.test(lower)) {
    const out = join(dir, 'unpacked');
    await extractArchive(file, out);
    root = findModRoot(out) ?? out;
  } else {
    root = findModRoot(dir) ?? dir;
  }
  const dest = installMod(store, modId, appid, version, root, 'mirror');
  rmSync(dir, { recursive: true, force: true });
  return dest;
}
