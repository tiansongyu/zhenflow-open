import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  DEFAULT_PLAYER_PREFS,
  NEXT_EPISODE_LEAD_SEC,
  computeHoverTimeSec,
  extractHotSearchTerms,
  resolveInitialAudioState,
  sanitizePlayerPrefs,
  shouldAllowMutedAutoplayFallback,
  shouldAttemptAutoPlay,
  shouldAutoEnableSubtitle,
  shouldAutoSkipIntro,
  shouldShowNextEpisodeOverlay,
} from '../src/lib/playerPrefs.ts';

test('sanitizePlayerPrefs clamps numeric bounds and rejects invalid enum values', () => {
  assert.deepEqual(sanitizePlayerPrefs(null), DEFAULT_PLAYER_PREFS);
  const clamped = sanitizePlayerPrefs({
    volume: 99,
    muted: true,
    playbackRate: 0.1,
    aspectMode: 'invalid' as unknown as 'contain',
    subFontSize: 'huge' as unknown as 'md',
    subColor: 'amber',
    subBg: 'solid',
    subPos: 'high',
    subOffsetSec: -999,
    skipIntroSec: 500,
  });
  assert.equal(clamped.volume, 1);
  assert.equal(clamped.muted, true);
  assert.equal(clamped.playbackRate, 0.5);
  assert.equal(clamped.aspectMode, 'contain');
  assert.equal(clamped.subFontSize, 'md');
  assert.equal(clamped.subColor, 'amber');
  assert.equal(clamped.subBg, 'solid');
  assert.equal(clamped.subPos, 'high');
  assert.equal(clamped.subOffsetSec, -30);
  assert.equal(clamped.skipIntroSec, 180);
});

test('shouldAttemptAutoPlay starts on buffer readiness while strictly respecting explicit user pause', () => {
  // Buffered and waiting on first frame -> MUST auto-play
  assert.equal(
    shouldAttemptAutoPlay({ userPaused: false, isPaused: true, isEnded: false, isUserSeeking: false }),
    true,
  );
  // Already playing -> no-op
  assert.equal(
    shouldAttemptAutoPlay({ userPaused: false, isPaused: false, isEnded: false, isUserSeeking: false }),
    false,
  );
  // User explicitly paused -> MUST NEVER force resume
  assert.equal(
    shouldAttemptAutoPlay({ userPaused: true, isPaused: true, isEnded: false, isUserSeeking: false }),
    false,
  );
  // Ended or mid-seek -> do not force play
  assert.equal(
    shouldAttemptAutoPlay({ userPaused: false, isPaused: true, isEnded: true, isUserSeeking: false }),
    false,
  );
  assert.equal(
    shouldAttemptAutoPlay({ userPaused: false, isPaused: true, isEnded: false, isUserSeeking: true }),
    false,
  );
});

test('web subtitles stay OFF by default until the user explicitly selects a track', () => {
  assert.equal(shouldAutoEnableSubtitle({ userDisabled: false, activeSubId: null, hasQuarkSub: true }), false);
  assert.equal(shouldAutoEnableSubtitle({ userDisabled: true, activeSubId: null, hasQuarkSub: true }), false);
  assert.equal(shouldAutoEnableSubtitle({ userDisabled: false, activeSubId: 'online-0', hasQuarkSub: true }), false);
});

test('mobile devices always open videos at 100% volume unmuted and never downgrade to muted autoplay', () => {
  assert.deepEqual(resolveInitialAudioState({ volume: 0, muted: true }, true), { volume: 1, muted: false });
  assert.deepEqual(resolveInitialAudioState({ volume: 0.35, muted: false }, true), { volume: 1, muted: false });
  assert.equal(shouldAllowMutedAutoplayFallback(true), false);

  // Desktop preserves persisted volume/mute preferences
  assert.deepEqual(resolveInitialAudioState({ volume: 0.65, muted: false }, false), { volume: 0.65, muted: false });
  assert.deepEqual(resolveInitialAudioState({ volume: 0.5, muted: true }, false), { volume: 0.5, muted: true });
  assert.equal(shouldAllowMutedAutoplayFallback(false), true);
});

test('auto-skip intro and 20s pre-EOF next episode overlay enforce clean boundaries', () => {
  // Auto-skip intro fires at opening of a regular episode when enabled
  assert.equal(
    shouldAutoSkipIntro({
      enabled: true,
      isEpisodic: true,
      alreadySkipped: false,
      currentSec: 1.5,
      durationSec: 2700,
      skipIntroSec: 90,
    }),
    true,
  );
  // Never fires when disabled, on movies, already skipped, or resumed mid-episode
  assert.equal(
    shouldAutoSkipIntro({
      enabled: false,
      isEpisodic: true,
      alreadySkipped: false,
      currentSec: 1,
      durationSec: 2700,
      skipIntroSec: 90,
    }),
    false,
  );
  assert.equal(
    shouldAutoSkipIntro({
      enabled: true,
      isEpisodic: false,
      alreadySkipped: false,
      currentSec: 1,
      durationSec: 7200,
      skipIntroSec: 90,
    }),
    false,
  );
  assert.equal(
    shouldAutoSkipIntro({
      enabled: true,
      isEpisodic: true,
      alreadySkipped: false,
      currentSec: 120,
      durationSec: 2700,
      skipIntroSec: 90,
    }),
    false,
  );

  // 20s pre-EOF next-episode pill
  assert.equal(
    shouldShowNextEpisodeOverlay({
      currentSec: 2700 - NEXT_EPISODE_LEAD_SEC,
      durationSec: 2700,
      hasNextEpisode: true,
      dismissed: false,
      hasCountdown: false,
    }),
    true,
  );
  assert.equal(
    shouldShowNextEpisodeOverlay({
      currentSec: 2700 - NEXT_EPISODE_LEAD_SEC - 1,
      durationSec: 2700,
      hasNextEpisode: true,
      dismissed: false,
      hasCountdown: false,
    }),
    false,
  );
  assert.equal(
    shouldShowNextEpisodeOverlay({
      currentSec: 2690,
      durationSec: 2700,
      hasNextEpisode: true,
      dismissed: true,
      hasCountdown: false,
    }),
    false,
  );
});

test('scrubber hover preview and hot search term extraction stay bounded and deduplicated', () => {
  assert.equal(computeHoverTimeSec(0.5, 1000), 500);
  assert.equal(computeHoverTimeSec(-0.2, 1000), 0);
  assert.equal(computeHoverTimeSec(1.5, 1000), 1000);
  assert.equal(computeHoverTimeSec(0.5, 0), null);

  const terms = extractHotSearchTerms(
    [
      {
        key: 'movies',
        title: '热门电影',
        layout: 'poster',
        source: 'db',
        items: [
          { title: '沙丘 2' } as never,
          { title: '沙丘 2' } as never,
          { title: '星际穿越' } as never,
        ],
      },
    ],
    6,
  );
  assert.equal(terms.length, 6);
  assert.equal(terms[0], '沙丘 2');
  assert.equal(terms[1], '星际穿越');
  assert.equal(new Set(terms.map((t) => t.toLowerCase())).size, 6);
});

test('structural web UX invariants: no blocking Google Fonts, PWA manifest present, HomePage caches cleanly', () => {
  const webRoot = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
  assert.equal(html.includes('fonts.googleapis.com'), false);
  assert.equal(html.includes('manifest.webmanifest'), true);
  assert.equal(fs.existsSync(path.join(webRoot, 'public/manifest.webmanifest')), true);

  const homeSrc = fs.readFileSync(path.join(webRoot, 'src/pages/HomePage.tsx'), 'utf8');
  assert.equal(homeSrc.includes('staleTime: 0'), false);
});

test('Rules of Hooks invariant: no React hook is called conditionally or after an early return across src/', () => {
  const webRoot = path.resolve(import.meta.dirname, '..');
  const srcRoot = path.join(webRoot, 'src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.ts') || full.endsWith('.tsx')) files.push(full);
    }
  };
  walk(srcRoot);

  const HOOK_RE = /^use[A-Z]/;
  const violations: string[] = [];

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const rel = path.relative(webRoot, file);

    const checkBlock = (block: ts.Block, fnName: string) => {
      let sawReturn = false;
      let returnLine = 0;

      for (const stmt of block.statements) {
        const line = sf.getLineAndCharacterOfPosition(stmt.getStart()).line + 1;
        const findHooks = (node: ts.Node, inCond: boolean) => {
          if (ts.isFunctionLike(node)) return;
          if (ts.isCallExpression(node)) {
            const expr = node.expression;
            let name = '';
            if (ts.isIdentifier(expr)) name = expr.text;
            else if (ts.isPropertyAccessExpression(expr)) name = expr.name.text;
            if (HOOK_RE.test(name)) {
              const hl = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
              if (sawReturn) {
                violations.push(`${rel}:${hl} ${fnName} calls ${name}() after return at L${returnLine}`);
              }
              if (inCond) {
                violations.push(`${rel}:${hl} ${fnName} calls ${name}() conditionally`);
              }
            }
          }
          const nextCond =
            inCond ||
            ts.isIfStatement(node) ||
            ts.isConditionalExpression(node) ||
            ts.isForStatement(node) ||
            ts.isForOfStatement(node) ||
            ts.isForInStatement(node) ||
            ts.isWhileStatement(node) ||
            ts.isDoStatement(node) ||
            ts.isSwitchStatement(node) ||
            (ts.isBinaryExpression(node) &&
              (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken));
          ts.forEachChild(node, (child) => findHooks(child, nextCond));
        };
        findHooks(stmt, false);

        const hasReturn = (node: ts.Node): boolean => {
          if (ts.isFunctionLike(node)) return false;
          if (ts.isReturnStatement(node)) return true;
          return ts.forEachChild(node, hasReturn) || false;
        };
        if (!sawReturn && hasReturn(stmt)) {
          sawReturn = true;
          returnLine = line;
        }
      }
    };

    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        checkBlock(node.body, node.name.text);
      } else if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isBlock(node.body)) {
        let name = '(anon)';
        if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
          name = node.parent.name.text;
        }
        checkBlock(node.body, name);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  assert.deepEqual(violations, []);
});
