import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildFriendShareText,
  detectPwaPlatform,
  getInAppBrowserName,
  resolveInstallMode,
} from '../src/lib/pwaInstall.ts';

const WEB_ROOT = path.resolve(import.meta.dirname, '..');

test('detectPwaPlatform classifies WeChat and QQ in-app browsers across iOS and Android', () => {
  const iosWechat = detectPwaPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.48(0x1800302c) NetType/WIFI Language/zh_CN',
  );
  assert.equal(iosWechat.os, 'ios');
  assert.equal(iosWechat.inAppBrowser, 'wechat');
  assert.equal(iosWechat.isMobile, true);
  assert.equal(getInAppBrowserName(iosWechat.inAppBrowser), '微信');

  const androidQq = detectPwaPlatform(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/121.0.6167.178 Mobile Safari/537.36 V1_AND_SQ_9.0.15_5422_YYB_D QQ/9.0.15.14620',
  );
  assert.equal(androidQq.os, 'android');
  assert.equal(androidQq.inAppBrowser, 'qq');
  assert.equal(getInAppBrowserName(androidQq.inAppBrowser), 'QQ');
});

test('detectPwaPlatform distinguishes iPhone Safari, iPadOS desktop UA, iOS Chrome, Android Chrome, and Desktop', () => {
  const iphoneSafari = detectPwaPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  );
  assert.equal(iphoneSafari.os, 'ios');
  assert.equal(iphoneSafari.iosBrowser, 'safari');
  assert.equal(iphoneSafari.inAppBrowser, null);

  const ipadDesktopMode = detectPwaPlatform(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    5,
  );
  assert.equal(ipadDesktopMode.os, 'ios');
  assert.equal(ipadDesktopMode.iosBrowser, 'safari');
  assert.equal(ipadDesktopMode.isMobile, true);

  const iosChrome = detectPwaPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.46 Mobile/15E148 Safari/604.1',
  );
  assert.equal(iosChrome.os, 'ios');
  assert.equal(iosChrome.iosBrowser, 'chrome');

  const androidChrome = detectPwaPlatform(
    'Mozilla/5.0 (Linux; Android 14; SM-S9280) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36',
  );
  assert.equal(androidChrome.os, 'android');
  assert.equal(androidChrome.inAppBrowser, null);
  assert.equal(androidChrome.isMobile, true);

  const macDesktop = detectPwaPlatform(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    0,
  );
  assert.equal(macDesktop.os, 'desktop');
  assert.equal(macDesktop.isMobile, false);
});

test('resolveInstallMode obeys strict priority: installed > in_app_browser > native_prompt > platform manual', () => {
  const wechatIos = detectPwaPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.48',
  );
  assert.equal(resolveInstallMode(wechatIos, { isInstalled: true, hasNativePrompt: true }), 'installed');
  assert.equal(resolveInstallMode(wechatIos, { isInstalled: false, hasNativePrompt: true }), 'in_app_browser');

  const android = detectPwaPlatform(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/129.0.0.0 Mobile Safari/537.36',
  );
  assert.equal(resolveInstallMode(android, { isInstalled: false, hasNativePrompt: true }), 'native_prompt');
  assert.equal(resolveInstallMode(android, { isInstalled: false, hasNativePrompt: false }), 'android_manual');

  const iosSafari = detectPwaPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
  );
  assert.equal(resolveInstallMode(iosSafari, { isInstalled: false, hasNativePrompt: false }), 'ios_safari');

  const iosChrome = detectPwaPlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/129.0 Mobile/15E148 Safari/604.1',
  );
  assert.equal(resolveInstallMode(iosChrome, { isInstalled: false, hasNativePrompt: false }), 'ios_other_browser');

  const desktop = detectPwaPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36');
  assert.equal(resolveInstallMode(desktop, { isInstalled: false, hasNativePrompt: true }), 'native_prompt');
  assert.equal(resolveInstallMode(desktop, { isInstalled: false, hasNativePrompt: false }), 'desktop_manual');
});

test('buildFriendShareText normalizes trailing slashes and includes /install URL', () => {
  const text = buildFriendShareText('https://cinema.example.com///');
  assert.ok(text.includes('https://cinema.example.com/install'));
  assert.ok(!text.includes('https://cinema.example.com//install'));
  assert.ok(text.includes('添加到主屏幕'));
});

test('PWA manifest and Service Worker satisfy installability and streaming safety invariants', () => {
  const manifestPath = path.join(WEB_ROOT, 'public/manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(Array.isArray(manifest.icons));

  const sizes = new Set(manifest.icons.map((i: { sizes: string; type: string }) => `${i.sizes}:${i.type}`));
  assert.ok(sizes.has('192x192:image/png'), 'manifest must include 192x192 PNG icon');
  assert.ok(sizes.has('512x512:image/png'), 'manifest must include 512x512 PNG icon');
  for (const icon of manifest.icons) {
    const file = path.join(WEB_ROOT, 'public', String(icon.src).replace(/^\//, ''));
    assert.ok(fs.existsSync(file), `manifest icon missing on disk: ${icon.src}`);
  }

  const swPath = path.join(WEB_ROOT, 'public/sw.js');
  const swSource = fs.readFileSync(swPath, 'utf8');
  assert.ok(swSource.includes("request.headers.has('range')"), 'sw.js must bypass Range streaming requests');
  assert.ok(swSource.includes("'/api/v1/media/img/'"), 'sw.js must cache static poster thumbnails locally');
  assert.ok(swSource.includes("'/api/'"), 'sw.js must never intercept auth/playback /api/ requests');
  assert.ok(swSource.includes("'/downloads/'"), 'sw.js must never intercept /downloads/ requests');
});
