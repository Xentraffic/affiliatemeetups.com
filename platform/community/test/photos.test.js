'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { startApp } = require('./helpers');

async function pageHtml(base, pathname) {
  const res = await fetch(base + pathname, { redirect: 'follow' });
  assert.equal(res.status, 200, pathname + ' should serve the community page');
  return res.text();
}

function assertPhotoSrc(html, src) {
  assert.ok(html.includes('src="' + src + '"'), 'expected img src ' + src);
  assert.match(html, /data-photo="amu-scene-lounge-night-1120\.webp"/);
  assert.doesNotMatch(html, /src="photos\//);
  assert.doesNotMatch(html, /__COMMUNITY_PHOTO_BASE__/);
}

function assertHeroRotator(html, prefix) {
  const marker = 'class="feed-photo hero-rotator"';
  const start = html.indexOf(marker);
  assert.ok(start !== -1, 'community hero is a rotator');
  const contentAt = html.indexOf('id="content"');
  assert.ok(contentAt > start, 'rotator stays outside the polite live region');
  const frame = html.slice(start, html.indexOf('</figure>', start));
  assert.match(frame, /aria-live="off"/);
  const imgs = [...frame.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(imgs.length, 3);
  const file = (name) => prefix + '/photos/' + name;
  assert.match(imgs[0], /class="is-current"/);
  assert.match(imgs[0], new RegExp('src="' + file('amu-scene-rooftop-evening-1120.webp') + '"'));
  assert.match(
    imgs[0],
    new RegExp(
      file('amu-scene-rooftop-evening-640.webp') +
        ' 640w, ' +
        file('amu-scene-rooftop-evening-1120.webp') +
        ' 1120w',
    ),
  );
  assert.doesNotMatch(imgs[0], /loading="lazy"/);
  assert.doesNotMatch(imgs[0], /aria-hidden/);
  assert.match(imgs[1], /loading="lazy"/);
  assert.match(imgs[1], /aria-hidden="true"/);
  assert.match(imgs[1], new RegExp(file('amu-scene-studio-day-640.webp') + ' 640w'));
  assert.match(imgs[1], new RegExp(file('amu-scene-studio-day-1120.webp') + ' 1120w'));
  assert.match(imgs[1], /at a sunlit studio table/);
  assert.match(imgs[2], /loading="lazy"/);
  assert.match(imgs[2], /aria-hidden="true"/);
  assert.match(imgs[2], new RegExp(file('amu-scene-lounge-night-640.webp') + ' 640w'));
  assert.match(imgs[2], new RegExp(file('amu-scene-lounge-night-1120.webp') + ' 1120w'));
  assert.match(imgs[2], /in an evening hotel lounge/);
  for (const img of imgs) {
    assert.match(img, /sizes="\(max-width: 720px\) calc\(100vw - 28px\), 720px"/);
    assert.match(img, /width="1120"/);
    assert.match(img, /height="630"/);
    assert.match(img, /alt="Illustration of operators and humanoid agents/);
  }
  assert.match(
    frame,
    /<button type="button" class="hero-rotator-toggle" hidden aria-pressed="false" aria-controls="hero-rotator-frame">Pause illustrations<\/button>/,
  );
  assert.match(frame, /<figcaption>Illustration<\/figcaption>/);
  assert.doesNotMatch(frame, /\sstyle=/);
  assert.doesNotMatch(frame, /\son[a-z]+=/i);
  assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)/);
}

const CARTOON_PHOTOS = [
  'bots-venue.svg',
  'bots-hero.svg',
  'bots-dinner.svg',
  'bots-rooftop.svg',
  'bots-bangkok.svg',
];

async function assertPhotosSecurity(base, prefix) {
  const root = base + prefix;
  for (const name of CARTOON_PHOTOS) {
    const gone = await fetch(root + '/photos/' + name);
    assert.equal(gone.status, 404, name + ' should no longer be served');
    assert.doesNotMatch(await gone.text(), /<svg[\s>]/);
  }

  // SVG responses stay sandboxed. The probe is a test file, not a page asset,
  // and it is removed before the test returns.
  const fs = require('node:fs');
  const path = require('node:path');
  const probeName = 'csp-probe-' + process.pid + '.svg';
  const probePath = path.join(__dirname, '../../../site/photos', probeName);
  fs.writeFileSync(
    probePath,
    '<svg xmlns="http://www.w3.org/2000/svg"><title>CSP probe</title></svg>',
  );
  try {
    const svg = await fetch(root + '/photos/' + probeName);
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type') || '', /^image\/svg\+xml\b/);
    assert.equal(svg.headers.get('x-content-type-options'), 'nosniff');
    const csp = svg.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'none'/);
    assert.match(csp, /sandbox/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.doesNotMatch(csp, /script-src 'self'/);
    const body = await svg.text();
    assert.match(body, /<svg[\s>]/);
    assert.doesNotMatch(body, /Cartoon bots/);
  } finally {
    fs.rmSync(probePath, { force: true });
  }

  // The shell's own photograph is a JPEG; it must be served and typed. The
  // probe above covers the hardened SVG path.
  const shellPhoto = await fetch(root + '/photos/amu-crowd-2.jpg');
  assert.equal(shellPhoto.status, 200);
  assert.match(shellPhoto.headers.get('content-type') || '', /^image\/jpeg\b/);
  assert.equal(shellPhoto.headers.get('x-content-type-options'), 'nosniff');

  // The shell's own photograph is now a WebP campaign scene; the flat photo
  // route has no subdirectories, so this also holds that the file was not
  // filed under one.
  const shellScene = await fetch(root + '/photos/amu-scene-lounge-night-1120.webp');
  assert.equal(shellScene.status, 200);
  assert.match(shellScene.headers.get('content-type') || '', /^image\/webp\b/);
  assert.equal(shellScene.headers.get('x-content-type-options'), 'nosniff');

  const nested = await fetch(root + '/photos/agents/amu-scene-lounge-night-1120.webp');
  assert.equal(nested.status, 404);

  const listing = await fetch(root + '/photos/');
  assert.equal(listing.status, 404);
  assert.doesNotMatch(await listing.text(), /amu-crowd-2\.jpg/);

  const bare = await fetch(root + '/photos');
  assert.equal(bare.status, 404);

  const unknown = await fetch(root + '/photos/no-such-file.svg');
  assert.equal(unknown.status, 404);

  const traversal = await fetch(
    root + '/photos/..%2f..%2fplatform%2fcommunity%2fpackage.json',
  );
  const traversalBody = await traversal.text();
  assert.notEqual(traversal.status, 200);
  assert.ok(traversal.status === 400 || traversal.status === 404);
  assert.doesNotMatch(traversalBody, /amu-community/);

  const alias = await fetch(root + '/community/photos/bots-venue.svg', {
    redirect: 'manual',
  });
  assert.notEqual(alias.status, 200);

  const shell = await fetch(root + '/community');
  const shellHtml = await shell.text();
  assert.doesNotMatch(shellHtml, /bots-/);
  assert.match(shellHtml, /srcset="[^"]*amu-scene-lounge-night-640\.webp 640w/);
  assert.match(shellHtml, /amu-scene-lounge-night-1120\.webp 1120w/);
  assert.match(shellHtml, /amu-scene-rooftop-evening-640\.webp 640w/);
  assert.match(shellHtml, /<figcaption>Illustration<\/figcaption>/);
  assertHeroRotator(shellHtml, prefix);
  const pageCsp = shell.headers.get('content-security-policy') || '';
  assert.match(pageCsp, /script-src 'self'/);
  assert.match(pageCsp, /style-src 'self'/);
  assert.doesNotMatch(pageCsp, /unsafe-inline/);
  assert.doesNotMatch(pageCsp, /unsafe-eval/);
  if (prefix === '') {
    const appRes = await fetch(root + '/community/app.js');
    assert.equal(appRes.status, 200);
    assert.match(appRes.headers.get('content-type') || '', /javascript/);
    const appJs = await appRes.text();
    assert.match(appJs, /prefers-reduced-motion: reduce/);
    assert.match(appJs, /visibilitychange/);
    assert.match(appJs, /pointerenter/);
    assert.match(appJs, /focusin/);
    assert.match(appJs, /mountHeroRotator/);
    assert.match(appJs, /HERO_ROTATE_MS = 10000/);
    assert.doesNotMatch(appJs, /\beval\s*\(/);
    assert.doesNotMatch(appJs, /new Function/);
    assert.doesNotMatch(appJs, /\.style\./);
    const cssRes = await fetch(root + '/community/style.css');
    assert.equal(cssRes.status, 200);
    const css = await cssRes.text();
    assert.match(css, /\.hero-rotator-frame \{[^}]*aspect-ratio: 16 \/ 9/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /\.hero-rotator-toggle \{ display: none !important; \}/);
  }
}

test('shell photos are served from site/photos and traversal is rejected', async () => {
  const ctx = await startApp();
  try {
    const html = await pageHtml(ctx.base, '/community');
    assertPhotoSrc(html, '/photos/amu-scene-lounge-night-1120.webp');
    const slashed = await pageHtml(ctx.base, '/community/');
    assertPhotoSrc(slashed, '/photos/amu-scene-lounge-night-1120.webp');
    await assertPhotosSecurity(ctx.base, '');
  } finally {
    await ctx.close();
  }

  const previous = process.env.COMMUNITY_BASE_PATH;
  process.env.COMMUNITY_BASE_PATH = '/staging';
  const staged = await startApp();
  try {
    const html = await pageHtml(staged.base, '/staging/community');
    assertPhotoSrc(html, '/staging/photos/amu-scene-lounge-night-1120.webp');
    const slashed = await pageHtml(staged.base, '/staging/community/');
    assertPhotoSrc(slashed, '/staging/photos/amu-scene-lounge-night-1120.webp');
    await assertPhotosSecurity(staged.base, '/staging');
    const outsidePrefix = await fetch(staged.base + '/photos/bots-venue.svg');
    assert.equal(outsidePrefix.status, 404);
    const home = require('node:fs').readFileSync(
      require('node:path').join(__dirname, '../../../site/index.html'),
      'utf8',
    );
    assert.doesNotMatch(home, /bots-/);
    assert.match(home, /photos\/amu-scene-studio-day-640\.webp 640w, photos\/amu-scene-studio-day-1120\.webp 1120w/);
    assert.match(home, /photos\/amu-scene-rooftop-evening-640\.webp 640w/);
    assert.match(home, /photos\/amu-scene-lounge-night-640\.webp 640w/);
    assert.match(home, /The people behind the performance\./);
    assert.match(home, /Quiet talks\. Loud numbers\./);
    assert.match(home, /Execution creates the ROI\./);
    assert.match(home, /class="illus">Illustration</);
  } finally {
    if (previous === undefined) delete process.env.COMMUNITY_BASE_PATH;
    else process.env.COMMUNITY_BASE_PATH = previous;
    await staged.close();
  }
});
