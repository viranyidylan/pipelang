// Long recordings (audiobooks) become a collection of ~30-minute parts.
// planParts is pure; the ffmpeg/ffprobe helpers live on the mutable `ff` object so tests can fake them.
import { spawn } from 'node:child_process';

export const LONG = 35 * 60; // longer than this -> split into parts
const TARGET = 30 * 60; // part length without chapters, and the length an over-long chapter is cut to
const MIN_CHAPTER = 3 * 60; // shorter chapters are merged into the next one
const MAX_CHAPTER = 45 * 60; // longer chapters are cut into ~TARGET pieces
const SNAP = 60; // a cut may move this far (seconds) to land in a pause

// Returns [{ start, end, title }] covering 0..duration with no gaps.
// chapters: [{ start, end, title }] (YouTube chapters or the file's chapter markers), possibly empty.
export function planParts(duration, chapters = []) {
  let parts = chapters
    .filter((c) => c.end > c.start)
    .map((c) => ({ start: c.start, end: c.end, title: c.title || '' }));
  if (!parts.length) parts = [{ start: 0, end: duration, title: '' }];
  parts[0].start = 0;
  parts[parts.length - 1].end = duration;
  for (let k = 1; k < parts.length; k++) parts[k].start = parts[k - 1].end; // no gaps or overlaps

  // Merge short chapters into the next one (the last into the one before).
  const merged = [];
  for (const p of parts) {
    const prev = merged.at(-1);
    if (prev && prev.end - prev.start < MIN_CHAPTER) {
      prev.end = p.end;
      prev.title ||= p.title;
    } else merged.push({ ...p });
  }
  const last = merged.at(-1);
  if (merged.length > 1 && last.end - last.start < MIN_CHAPTER) merged.at(-2).end = merged.pop().end;

  // Cut long stretches into equal ~TARGET pieces. (A single recording with no chapters is one long stretch.)
  const out = [];
  for (const p of merged) {
    const len = p.end - p.start;
    const n = len > (chapters.length ? MAX_CHAPTER : LONG) ? Math.round(len / TARGET) || 1 : 1;
    for (let k = 0; k < n; k++) {
      out.push({
        start: p.start + (len * k) / n,
        end: k === n - 1 ? p.end : p.start + (len * (k + 1)) / n,
        title: n > 1 && p.title ? `${p.title} (${k + 1}/${n})` : p.title,
      });
    }
  }
  return out.map((p, k) => ({ ...p, title: p.title || `Part ${k + 1}` }));
}

// Moves each cut between parts to the longest pause within ±SNAP seconds, so no sentence is cut in half.
// Chapter boundaries are left alone: they're already where the book breaks.
export async function snapCuts(parts, file, chapterStarts = []) {
  const fixed = new Set(chapterStarts.map((t) => Math.round(t)));
  for (let k = 1; k < parts.length; k++) {
    if (fixed.has(Math.round(parts[k].start))) continue;
    const t = await ff.quietestNear(file, parts[k].start, SNAP);
    if (t != null && t > parts[k - 1].start && t < parts[k].end) parts[k - 1].end = parts[k].start = t;
  }
  return parts;
}

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? `${bin} is not installed` : e.message)));
    p.on('close', (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(`${bin} failed: ${err.trim().split('\n').at(-1)}`))));
  });
}

export const ff = {
  async duration(file) {
    const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    return Number(out.trim());
  },
  async chapters(file) {
    const { out } = await run('ffprobe', ['-v', 'error', '-show_chapters', '-of', 'json', file]);
    return (JSON.parse(out).chapters ?? []).map((c) => ({ start: Number(c.start_time), end: Number(c.end_time), title: c.tags?.title || '' }));
  },
  // The middle of the longest silence within ±window seconds of t, or null.
  async quietestNear(file, t, window) {
    const from = Math.max(0, t - window);
    const { err } = await run('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(2 * window), '-i', file,
      '-af', 'silencedetect=noise=-35dB:d=0.3', '-f', 'null', '-']);
    let best = null;
    let start = null;
    for (const line of err.split('\n')) {
      const s = line.match(/silence_start: ([\d.]+)/);
      const e = line.match(/silence_end: ([\d.]+)/);
      if (s) start = Number(s[1]);
      if (e && start != null) {
        const end = Number(e[1]);
        if (!best || end - start > best.end - best.start) best = { start, end };
        start = null;
      }
    }
    return best ? from + (best.start + best.end) / 2 : null;
  },
  // Copies start..end of src into dest without re-encoding.
  async cut(src, start, end, dest) {
    await run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-ss', String(start), '-i', src, '-t', String(end - start), '-c', 'copy', dest]);
  },
};
