export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
  /** Prefix maximum of `endSec` over `cues[0..=i]` for exact O(log N + K) overlap search. */
  maxEndPrefix?: number;
}

function parseTimestampSec(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) return (Number(parts[0]) || 0) * 3600 + (Number(parts[1]) || 0) * 60 + (Number(parts[2]) || 0);
  if (parts.length === 2) return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
  return Number(cleaned) || 0;
}

function stripHtmlAndAssTags(text: string): string {
  return text
    .replace(/\{[^}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\h/g, ' ')
    .trim();
}

function finalizeCues(cues: SubtitleCue[]): SubtitleCue[] {
  cues.sort((a, b) => a.startSec - b.startSec);
  let maxEnd = -Infinity;
  for (const c of cues) {
    if (c.endSec > maxEnd) maxEnd = c.endSec;
    c.maxEndPrefix = maxEnd;
  }
  return cues;
}

/** Parses WebVTT (.vtt), SubRip (.srt), or ASS/SSA (.ass/.ssa) text into sorted SubtitleCue[]. */
export function parseSubtitleText(rawInput: string): SubtitleCue[] {
  const raw = rawInput.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues: SubtitleCue[] = [];

  if (raw.includes('[Events]') && raw.includes('Dialogue:')) {
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('Dialogue:')) continue;
      const body = trimmed.slice('Dialogue:'.length);
      const parts: string[] = [];
      let cursor = 0;
      for (let i = 0; i < 9; i += 1) {
        const comma = body.indexOf(',', cursor);
        if (comma === -1) break;
        parts.push(body.slice(cursor, comma));
        cursor = comma + 1;
      }
      if (parts.length < 9) continue;
      const text = stripHtmlAndAssTags(body.slice(cursor));
      if (!text) continue;
      const startSec = parseTimestampSec(parts[1]);
      const endSec = parseTimestampSec(parts[2]);
      if (endSec > startSec) cues.push({ startSec, endSec, text });
    }
    return finalizeCues(cues);
  }

  const tsLineRe = /(\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}/;
  for (const block of raw.split(/\n{2,}/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const tsIndex = lines.findIndex((l) => tsLineRe.test(l));
    if (tsIndex === -1) continue;
    const [startRaw, endRest] = lines[tsIndex].split('-->');
    if (!startRaw || !endRest) continue;
    const startSec = parseTimestampSec(startRaw);
    const endSec = parseTimestampSec(endRest.trim().split(/\s+/)[0] || '');
    if (endSec <= startSec) continue;
    const text = stripHtmlAndAssTags(lines.slice(tsIndex + 1).join('\n'));
    if (text) cues.push({ startSec, endSec, text });
  }
  return finalizeCues(cues);
}

/** Decodes an uploaded local subtitle file trying strict UTF-8 first, then GB18030. */
export async function readLocalSubtitleFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return new TextDecoder('utf-8').decode(buf);
    }
  }
}

/**
 * Finds all active cues at `currentSec` applying user `offsetSec`.
 * Uses `maxEndPrefix` when available so arbitrarily long overlapping cues are NEVER missed.
 */
export function findActiveSubtitleTexts(
  cues: SubtitleCue[],
  currentSec: number,
  offsetSec: number,
): string[] {
  if (cues.length === 0) return [];
  const t = currentSec - offsetSec;
  if (t < 0) return [];

  // Upper bound: first index where startSec > t
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startSec <= t) lo = mid + 1;
    else hi = mid;
  }

  // Scan backward from lo - 1, stopping early as soon as maxEndPrefix < t (exact!)
  const matched: string[] = [];
  for (let i = lo - 1; i >= 0; i -= 1) {
    const c = cues[i];
    if (c.maxEndPrefix !== undefined && c.maxEndPrefix < t) break;
    if (t >= c.startSec && t <= c.endSec) matched.push(c.text);
  }
  matched.reverse();
  return matched;
}
