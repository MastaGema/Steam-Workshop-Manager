// Cloudflare on skymods.io / modsbase.com fingerprints Node's TLS stack and answers 403,
// while the OS curl passes. The mirror chain therefore runs through system curl.

import { spawn } from 'node:child_process';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { platform } from '../platform.ts';

const CURL = platform() === 'win' ? 'C:\\Windows\\System32\\curl.exe' : 'curl';
export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function runCurl(args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(CURL, args, { windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('curl timed out')); }, timeoutMs);
    child.stdout?.on('data', c => { out += c.toString('utf8'); if (out.length > 4_000_000) out = out.slice(-2_000_000); });
    child.stderr?.on('data', c => { out += c.toString('utf8'); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? -1, out }); });
    child.on('error', e => { clearTimeout(timer); reject(new Error('curl not available: ' + String(e))); });
  });
}

/** GET/POST a document; returns { status, body } parsed from `-w` output. */
export async function curlDoc(url: string, opts: { referer?: string; post?: string; timeoutMs?: number } = {}): Promise<{ status: number; body: string }> {
  // NB: do NOT add custom Accept headers — the site's Cloudflare rule 403s requests
  // carrying them; a UA-only request in curl's default shape passes.
  const args = ['-sS', '-L', '--max-time', String(Math.floor((opts.timeoutMs ?? 30_000) / 1000)),
    '-A', BROWSER_UA];
  if (opts.referer) args.push('-e', opts.referer);
  if (opts.post !== undefined) args.push('-X', 'POST', '-H', 'content-type: application/x-www-form-urlencoded', '--data', opts.post);
  args.push('-w', '\n__SWM_%{http_code}__', url);
  const { code, out } = await runCurl(args, (opts.timeoutMs ?? 30_000) + 5_000);
  if (code !== 0) throw new Error(`curl failed (${code}) for ${url}`);
  const m = out.match(/__SWM_(\d+)__\s*$/);
  const status = m ? Number(m[1]) : 0;
  const body = m ? out.slice(0, m.index) : out;
  return { status, body };
}

/** Resume-capable download to a file (-C -); one clean retry without resume on HTTP error. */
export async function curlDownload(url: string, destPath: string, onLog?: (s: string) => void): Promise<void> {
  if (existsSync(destPath)) return;
  const partial = destPath + '.partial';
  const base = ['-sS', '-L', '--max-time', '1800', '-A', BROWSER_UA, '-o', partial];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const args = attempt === 1 ? [...base, '-C', '-', '-w', '%{http_code}', url] : [...base, '-w', '%{http_code}', url];
    const { code, out } = await runCurl(args, 1_860_000);
    const status = Number(out.trim().match(/(\d{3})$/)?.[1] ?? 0);
    if (code === 0 && status >= 200 && status < 300 && existsSync(partial)) {
      renameSync(partial, destPath);
      return;
    }
    onLog?.(`curl attempt ${attempt}: exit ${code}, HTTP ${status}`);
    rmSync(partial, { force: true });
  }
  throw new Error('Mirror download failed');
}
