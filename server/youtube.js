// YouTube via yt-dlp (installed separately; free, no API key). Run with execFile/spawn, never a shell.
// `yt` is a mutable object so tests can replace its functions with fakes (no network).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';

const BIN = process.env.YTDLP_BIN || 'yt-dlp';

// Runs yt-dlp; resolves with stdout. onLine(line) sees stdout line by line (for progress).
function run(args, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, ['--no-warnings', ...args]);
    let out = '';
    let err = '';
    let partial = '';
    p.stdout.on('data', (d) => {
      out += d;
      if (!onLine) return;
      const lines = (partial + d).split(/\r?\n|\r/);
      partial = lines.pop();
      lines.forEach(onLine);
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'yt-dlp is not installed' : e.message)));
    p.on('close', (code) => {
      if (code === 0) return resolve(out);
      // "ERROR: [youtube] abc123: This video is private" -> "YouTube: This video is private"
      const msg = err.match(/ERROR: (?:\[[^\]]+\] )?(?:[\w-]+: )?(.+)/)?.[1]?.trim();
      reject(new Error(msg ? `YouTube: ${msg}` : `yt-dlp failed (exit ${code})`));
    });
  });
}

export const yt = {
  // A video or a playlist (a watch URL with &list= counts as the playlist). Playlist entries are
  // read "flat": just their URL, title and duration, nothing downloaded.
  // Returns { type: 'video'|'playlist', title, duration, chapters: [{ start, end, title }], entries: [{ url, title, duration }] }
  async info(url) {
    const d = JSON.parse(await run(['-J', '--flat-playlist', url]));
    if (d._type === 'playlist') {
      const entries = (d.entries ?? [])
        .filter((e) => e?.url && e.duration != null) // hidden, private and deleted videos have no duration
        .map((e) => ({ url: e.url, title: e.title, duration: e.duration }));
      return { type: 'playlist', title: d.title, entries };
    }
    const chapters = (d.chapters ?? []).map((c) => ({ start: c.start_time, end: c.end_time, title: c.title }));
    return { type: 'video', title: d.title, duration: d.duration, chapters };
  },

  // Downloads the best audio-only stream to `${destBase}.<ext>`. onProgress(0..1). Returns the file path.
  async downloadAudio(url, destBase, onProgress) {
    await run(
      ['-f', 'bestaudio[ext=m4a]/bestaudio', '--no-playlist', '--newline', '-o', `${destBase}.%(ext)s`,
        '--progress-template', 'download:PROGRESS %(progress._percent_str)s', url],
      (line) => {
        const pct = line.match(/^PROGRESS\s+([\d.]+)%/)?.[1];
        if (pct) onProgress?.(Number(pct) / 100);
      },
    );
    const file = readdirSync(dirname(destBase)).find((f) => f.startsWith(`${basename(destBase)}.`) && !/\.(part|ytdl|vtt)$/.test(f));
    if (!file) throw new Error('YouTube: the download produced no audio file');
    return `${dirname(destBase)}/${file}`;
  },

  // The video's human-made subtitles in `lang` (never auto-generated captions), as a .vtt file path, or null.
  async downloadSubs(url, lang, destBase) {
    await run(['--skip-download', '--no-playlist', '--write-subs', '--sub-langs', `${lang},${lang}-.*`,
      '--sub-format', 'vtt', '-o', destBase, url]);
    const file = readdirSync(dirname(destBase)).find((f) => f.startsWith(`${basename(destBase)}.`) && f.endsWith('.vtt'));
    return file && existsSync(`${dirname(destBase)}/${file}`) ? `${dirname(destBase)}/${file}` : null;
  },
};

// Audiobook playlists are often out of order ("Teil 49" before "Teil 22"). If every title has a
// distinct number, order by it; otherwise keep the playlist's own order.
export function byPartNumber(entries) {
  const nums = entries.map((e) => Number(String(e.title).match(/\d+/)?.[0]));
  if (nums.some(Number.isNaN) || new Set(nums).size !== nums.length) return entries;
  return entries.map((e, k) => [nums[k], e]).sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}
