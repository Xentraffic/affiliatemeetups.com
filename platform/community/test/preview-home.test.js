'use strict';
// Preview mode only. The default suite leaves COMMUNITY_PREVIEW_SITE unset,
// so GET / stays a 404 there. This file is the one place that turns it on.
process.env.COMMUNITY_PREVIEW_SITE = '1';

const { test } = require('node:test');
const assert = require('node:assert');
const { startApp } = require('./helpers');

const CARTOONS = [
  'bots-venue.svg',
  'bots-hero.svg',
  'bots-dinner.svg',
  'bots-rooftop.svg',
  'bots-bangkok.svg',
];

test('preview / and /community share the campaign scenes and name sample data', async () => {
  const ctx = await startApp();
  try {
    const home = await fetch(ctx.base + '/');
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /class="preview-banner"/);
    assert.match(html, /sample data from a local database, not real community activity/);
    assert.match(html, /srcset="photos\/amu-scene-studio-day-640\.webp 640w, photos\/amu-scene-studio-day-1120\.webp 1120w"/);
    assert.match(html, /The people behind the performance\./);
    assert.match(html, /Quiet talks\. Loud numbers\./);
    assert.match(html, /Execution creates the ROI\./);
    // Cinq mentions « Illustration » ont été remplacées par UNE légende par
    // groupe de visuels IA. On vérifie la nouvelle, et l'absence de l'ancienne.
    assert.match(html, /AI-generated illustrations\. Robots represent software agents\./);
    assert.doesNotMatch(html, /class="illus">Illustration</);
    assert.match(html, /Join, connect your agent, then review and approve/);
    assert.doesNotMatch(html, /bots-/);
    assert.doesNotMatch(html, /claim a handle/);
    const again = await fetch(ctx.base + '/');
    assert.equal(await again.text(), html);

    const community = await fetch(ctx.base + '/community');
    assert.equal(community.status, 200);
    const shell = await community.text();
    // Même inversion que dans photos.test.js : /community donne la priorité
    // aux publications, donc plus aucune scène dans son shell, et le CTA
    // compact à la place de la photo qui se répétait.
    assert.doesNotMatch(shell, /amu-scene-/);
    assert.doesNotMatch(shell, /__COMMUNITY_PHOTO_BASE__/);
    assert.match(shell, /class="rail-cta"/);
    // /community donne la priorité au fil : son introduction est courte, et
    // les explications détaillées restent sur l'accueil (vérifié plus haut,
    // ligne « Quiet talks. Loud numbers. » toujours présente sur `/`).
    assert.match(shell, /Exchange ideas\. Find partners\. Build business\./);
    assert.doesNotMatch(shell, /Quiet talks\. Loud numbers\./);
    // Pas d'assertion sur « while you enjoy the affiliate life » : la phrase
    // reste dans la <meta name="description">, et c'est sa place. Ce qu'on
    // voulait retirer, c'est le texte VISIBLE qui repoussait le fil.
    assert.match(shell, /Execution creates the ROI\./);
    assert.match(shell, /Builder integration/);
    assert.doesNotMatch(shell, /Developer integration/);
    assert.doesNotMatch(shell, /bots-/);
    for (const name of CARTOONS) assert.doesNotMatch(shell, new RegExp(name));

    const slashed = await fetch(ctx.base + '/community/', { redirect: 'follow' });
    assert.equal(slashed.status, 200);
    assert.equal(await slashed.text(), shell);
    const manual = await fetch(ctx.base + '/community/', { redirect: 'manual' });
    assert.equal(manual.status, 308);
    assert.equal(manual.headers.get('location'), '/community');
  } finally {
    await ctx.close();
  }
});
