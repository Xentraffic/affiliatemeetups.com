'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { startApp } = require('./helpers');

async function pageHtml(base, pathname) {
  const res = await fetch(base + pathname, { redirect: 'follow' });
  assert.equal(res.status, 200, pathname + ' should serve the community page');
  return res.text();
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
  // Le shell de /community ne porte PLUS de scène : « lounge night » y
  // apparaissait deux fois sur une même page — diaporama et barre latérale —
  // et trois images lourdes repoussaient les publications sous la ligne de
  // flottaison. L'invariant s'inverse : il ne doit plus en rester aucune.
  assert.doesNotMatch(shellHtml, /amu-scene-/);
  assert.doesNotMatch(shellHtml, /__COMMUNITY_PHOTO_BASE__/);
  assert.match(shellHtml, /class="rail-cta"/);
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
    // Ces cinq lignes décrivaient le diaporama : son respect de
    // prefers-reduced-motion, sa pause à la perte de visibilité, au survol et
    // au focus. Il n'existe plus, et son code non plus. L'invariant qui le
    // remplace est plus simple et plus fort : /community ne fait plus avancer
    // d'image toute seule, donc il n'y a plus de mouvement à réduire.
    assert.doesNotMatch(appJs, /mountHeroRotator|hero-rotator|syncHeroRotator/);
    // `setInterval` tout court était un TÉMOIN du diaporama, pas une règle :
    // la fenêtre d'inscription en a un, qui interroge l'état de l'agent et
    // s'arrête quand elle se ferme. Ce qu'il faut interdire, c'est une
    // minuterie qui fait DÉFILER une image — on la nomme donc.
    assert.doesNotMatch(appJs, /setInterval\([^)]*rotat/i);
    assert.match(appJs, /SU_POLL_MS/, 'le sondage de la fenêtre reste, lui');
    assert.doesNotMatch(appJs, /\beval\s*\(/);
    assert.doesNotMatch(appJs, /new Function/);
    assert.doesNotMatch(appJs, /\.style\./);
    const cssRes = await fetch(root + '/community/style.css');
    assert.equal(cssRes.status, 200);
    const css = await cssRes.text();
    // La feuille garde sa prise en charge du mouvement réduit pour le reste
    // de la page ; c'est le diaporama qui disparaît, pas l'accessibilité.
    assert.doesNotMatch(css, /hero-rotator/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    // Et la règle qui a causé le doublon de « Load more » : `hidden` doit
    // battre toute déclaration d'affichage de la feuille.
    assert.match(css, /\[hidden\] \{ display: none !important; \}/);
  }
}

test('shell photos are served from site/photos and traversal is rejected', async () => {
  const ctx = await startApp();
  try {
    // Le shell ne porte plus de scène : elles répétaient, sur une même page,
    // une image déjà présente ailleurs. Ce que ce test doit continuer de
    // prouver, c'est que la ROUTE des photos sert bien et que la traversée de
    // répertoire est refusée — plus le fait qu'aucun marqueur de base ne
    // fuite dans la page servie, ce que le src vérifiait indirectement.
    const html = await pageHtml(ctx.base, '/community');
    assert.ok(!html.includes('__COMMUNITY_PHOTO_BASE__'),
      'un marqueur de base non substitué a fuité dans /community');
    const slashed = await pageHtml(ctx.base, '/community/');
    assert.ok(!slashed.includes('__COMMUNITY_PHOTO_BASE__'),
      'un marqueur de base non substitué a fuité dans /community/');
    await assertPhotosSecurity(ctx.base, '');
  } finally {
    await ctx.close();
  }

  const previous = process.env.COMMUNITY_BASE_PATH;
  process.env.COMMUNITY_BASE_PATH = '/staging';
  const staged = await startApp();
  try {
    const html = await pageHtml(staged.base, '/staging/community');
    assert.ok(!html.includes('__COMMUNITY_PHOTO_BASE__'),
      'un marqueur de base non substitué a fuité (base /staging)');
    const slashed = await pageHtml(staged.base, '/staging/community/');
    assert.ok(!slashed.includes('__COMMUNITY_PHOTO_BASE__'),
      'un marqueur de base non substitué a fuité (base /staging)');
    await assertPhotosSecurity(staged.base, '/staging');
    const outsidePrefix = await fetch(staged.base + '/photos/bots-venue.svg');
    assert.equal(outsidePrefix.status, 404);
    const home = require('node:fs').readFileSync(
      require('node:path').join(__dirname, '../../../site/index.html'),
      'utf8',
    );
    assert.doesNotMatch(home, /bots-/);
    // UNE seule illustration sur l'accueil, et c'est le héros. La paire
    // rooftop + lounge qui le suivait disait la même chose une deuxième fois,
    // sous la même mention « AI-generated illustrations » — un bloc décoratif
    // redondant, retiré. L'invariant est inversé plutôt que supprimé : ce qui
    // était exigé est maintenant interdit.
    assert.match(home, /photos\/amu-scene-studio-day-640\.webp 640w, photos\/amu-scene-studio-day-1120\.webp 1120w/);
    assert.doesNotMatch(home, /amu-scene-rooftop-evening/);
    assert.doesNotMatch(home, /amu-scene-lounge-night/);
    assert.doesNotMatch(home, /class="hero-photos"/);
    assert.doesNotMatch(home, /campaign-disclosure/);
    // LES PHOTOGRAPHIES VALIDÉES. La salle pleine et la conversation sont les
    // deux seuls visuels de la bibliothèque qui montrent ce qu'ils montrent ;
    // rien d'autre ne les remplace.
    // Les dérivés web, pas les originaux : 632 ko et 698 ko sur une page
    // d'accueil sont un défaut en soi. Mêmes pixels, même cadrage, aucune
    // retouche — seulement une compression adaptée. Les originaux restent
    // dans la bibliothèque, intacts.
    assert.match(home, /photos\/gallery-1-1024\.jpg/);
    assert.match(home, /photos\/gallery-2-1024\.jpg/);
    assert.doesNotMatch(home, /photos\/gallery-1\.jpg|photos\/gallery-2\.jpg/);
    assert.match(home, /photos\/amu-crowd-2\.jpg/);
    // LA PROVENANCE EST CONFIRMÉE, OU ELLE N'EST PAS ÉCRITE. Rémi a confirmé
    // deux fiches le 13/12 : gallery-1 = Las Vegas 2025, event-2024a (servi
    // ici par son recadrage amu-crowd-2) = Bangkok 2025. Ces deux légendes
    // nomment donc un lieu et une année, et c'est permis parce que quelqu'un
    // l'a affirmé — pas parce que le nom de fichier le suggérait.
    assert.match(home, /<figcaption>Vegas 2025<\/figcaption>/);
    assert.match(home, /<figcaption>Bangkok 2025<\/figcaption>/);
    // gallery-2 n'a reçu AUCUNE confirmation, et n'en reçoit donc aucune ici :
    // sa légende dit ce que l'image montre, et rien de plus. Ni ville, ni
    // année, ni même « Affiliate Meetups » dans son texte de remplacement —
    // ce serait affirmer l'organisateur, qui est précisément la question
    // restée sans réponse.
    assert.match(home, /<figcaption>Mid-conversation<\/figcaption>/);
    // SA figure a elle, pas une fenetre de caracteres autour : les voisines
    // portent « Vegas 2025 » et « Bangkok 2025 », et une fenetre les attrape.
    const at = home.indexOf('gallery-2-1024.jpg');
    const g2 = home.slice(home.lastIndexOf('<figure', at),
                          home.indexOf('</figure>', at) + 9);
    assert.doesNotMatch(g2, /Vegas|Bangkok|Budapest|Barcelona|Dubai|20\d\d/,
      'gallery-2 ne doit porter ni ville ni année');
    assert.doesNotMatch(g2, /Affiliate Meetups/,
      "gallery-2 ne doit pas non plus affirmer l'organisateur");
    // Les deux recadrages dont la légende n'était corroborée par rien restent
    // hors de la page.
    assert.doesNotMatch(home, /amu-bangkok-2024-1120\.jpg|amu-budapest-2024-1120\.jpg/);
    assert.doesNotMatch(home, /<figcaption>Bangkok 2024<\/figcaption>|<figcaption>Budapest 2024<\/figcaption>/);
    assert.match(home, /The people behind the performance\./);
    assert.match(home, /Quiet talks\. Loud numbers\./);
    assert.match(home, /Execution creates the ROI\./);
    // Une légende unique par groupe de visuels IA, au lieu de cinq mentions.
    assert.match(home, /AI-generated illustrations\. Robots represent software agents\./);
    assert.doesNotMatch(home, /class="illus">Illustration</);
  } finally {
    if (previous === undefined) delete process.env.COMMUNITY_BASE_PATH;
    else process.env.COMMUNITY_BASE_PATH = previous;
    await staged.close();
  }
});
