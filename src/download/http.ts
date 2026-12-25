import { createWriteStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';

// Resumable HTTP download (harvest E3): .partial + sidecar with size/validators,
// Range resume guarded by If-Range; an interrupted transfer is resumable, not failed.

export type PartialSidecar = { url: string; total: number | null; etag?: string; lastModified?: string; file: string };

export async function downloadResumable(
  url: string, destDir: string, onProgress: (done: number, total: number | null) => void, fileNameHint?: string
): Promise<string> {
  // Some S3-style signed links refuse HEAD (GET-only signatures); treat non-OK as absent.
  const headRes = await fetch(url, { method: 'HEAD' }).catch(() => null);
  const head = headRes?.ok ? headRes : null;
  const name = fileNameHint
    ?? head?.headers.get('content-disposition')?.match(/filename\*?="?([^";]+)/i)?.[1]?.replace(/[\\/:*?"<>|]/g, '_')
    ?? (basename(new URL(url).pathname) || 'download.bin');
  const finalPath = join(destDir, name);
  const partial = finalPath + '.partial';
  const sidecar = partial + '.json';
  if (existsSync(finalPath)) return finalPath;

  let have = 0;
  if (existsSync(partial)) {
    try {
      const meta: PartialSidecar = JSON.parse(readFileSync(sidecar, 'utf8'));
      const etagOk = !meta.etag || meta.etag === head?.headers.get('etag');
      const modOk = !meta.lastModified || meta.lastModified === head?.headers.get('last-modified');
      have = meta.url === url && etagOk && modOk ? statSync(partial).size : 0;
    } catch { have = 0; }
    if (!have) { rmSync(partial, { force: true }); rmSync(sidecar, { force: true }); }
  }

  const headers: Record<string, string> = {};
  if (have > 0) {
    headers['range'] = `bytes=${have}-`;
    const validator = head?.headers.get('etag') ?? head?.headers.get('last-modified');
    if (validator) headers['if-range'] = validator;
  }

  const res = await fetch(url, { headers });
  if (res.status === 416) {
    rmSync(partial, { force: true }); rmSync(sidecar, { force: true });
    return downloadResumable(url, destDir, onProgress, fileNameHint);
  }
  if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status} for ${url}`);
  if (res.status === 200) have = 0; // server ignored the Range — writing from scratch

  const total = res.headers.get('content-length') ? Number(res.headers.get('content-length')) + have : null;
  const out = createWriteStream(partial, { flags: res.status === 206 ? 'a' : 'w' });
  try {
    for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
      out.write(Buffer.from(chunk));
      onProgress(out.bytesWritten, total);
    }
  } finally {
    await new Promise<void>(resolve => out.end(() => resolve()));
  }

  writeFileSync(sidecar, JSON.stringify({
    url, total, etag: head?.headers.get('etag') ?? undefined, lastModified: head?.headers.get('last-modified') ?? undefined, file: name
  } satisfies PartialSidecar));
  renameSync(partial, finalPath);
  rmSync(sidecar, { force: true });
  return finalPath;
}
