import test from 'node:test';
import assert from 'node:assert/strict';
import { findActiveSubtitleTexts, parseSubtitleText, type SubtitleCue } from '../src/lib/subtitles.ts';

function makeRng(seed: number) {
  let s = BigInt(seed);
  return () => {
    s = (s + 0x9e3779b97f4a7c15n) & ((1n << 64n) - 1n);
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & ((1n << 64n) - 1n);
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & ((1n << 64n) - 1n);
    return Number((z ^ (z >> 31n)) & 0xffffffffn) / 0x100000000;
  };
}

test('Counterexample regression: long overlapping cue + 100 nested short cues is NEVER dropped', () => {
  const lines = ['WEBVTT', '', '00:00:01.000 --> 00:05:00.000', 'Long Title Card', ''];
  for (let i = 0; i < 100; i += 1) {
    const start = 2 + i * 2;
    const mm = String(Math.floor(start / 60)).padStart(2, '0');
    const ss = String(start % 60).padStart(2, '0');
    const end = start + 1;
    const em = String(Math.floor(end / 60)).padStart(2, '0');
    const es = String(end % 60).padStart(2, '0');
    lines.push(`00:${mm}:${ss}.000 --> 00:${em}:${es}.000`, `Short #${i}`, '');
  }
  const cues = parseSubtitleText(lines.join('\n'));
  const active = findActiveSubtitleTexts(cues, 150.5, 0);
  assert.ok(active.includes('Long Title Card'), `Expected Long Title Card in ${JSON.stringify(active)}`);
});

test('Property: findActiveSubtitleTexts matches brute-force oracle over 5000 random queries', () => {
  const rand = makeRng(0x50b7171e);
  for (let trial = 0; trial < 50; trial += 1) {
    const n = 1 + Math.floor(rand() * 80);
    const vttLines = ['WEBVTT', ''];
    for (let i = 0; i < n; i += 1) {
      const start = Math.floor(rand() * 3000) / 10;
      const dur = 0.5 + Math.floor(rand() * (i % 7 === 0 ? 1200 : 40)) / 10;
      const end = start + dur;
      const fmt = (sec: number) => {
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = (sec % 60).toFixed(3).padStart(6, '0');
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}`;
      };
      vttLines.push(`${fmt(start)} --> ${fmt(end)}`, `cue-${i}`, '');
    }
    const cues: SubtitleCue[] = parseSubtitleText(vttLines.join('\n'));
    // Invariant: cues are sorted by startSec and maxEndPrefix is monotone non-decreasing
    for (let i = 1; i < cues.length; i += 1) {
      assert.ok(cues[i].startSec >= cues[i - 1].startSec);
      assert.ok((cues[i].maxEndPrefix ?? 0) >= (cues[i - 1].maxEndPrefix ?? 0));
    }
    for (let q = 0; q < 100; q += 1) {
      const cur = Math.floor(rand() * 3200) / 10;
      const off = (Math.floor(rand() * 200) - 100) / 10;
      const t = cur - off;
      const oracle = t < 0 ? [] : cues.filter((c) => t >= c.startSec && t <= c.endSec).map((c) => c.text);
      const got = findActiveSubtitleTexts(cues, cur, off);
      assert.deepEqual(got, oracle, `Mismatch at trial=${trial} cur=${cur} off=${off}`);
    }
  }
});

test('Property: ASS/SRT parsing strips override/HTML tags and sorts by startSec', () => {
  const ass = [
    '[Events]',
    'Dialogue: 0,0:00:05.50,0:00:08.00,Def,,0,0,0,,{\\an8\\fs30}第二句\\N换行',
    'Dialogue: 0,0:00:01.00,0:00:03.25,Def,,0,0,0,,<b>第一句</b>',
  ].join('\n');
  const cues = parseSubtitleText(ass);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, '第一句');
  assert.equal(cues[1].text, '第二句\n换行');
  assert.ok(cues[0].startSec < cues[1].startSec);
});
