#!/usr/bin/env node
/**
 * La page que lit un builder, telle qu'un navigateur la rend.
 *
 * Elle est servie sous une CSP `style-src 'self'` : un attribut `style=` y est
 * jeté EN SILENCE. Et elle doit dire quatre étapes, nommer les trois acteurs,
 * et donner des requêtes copiables — un bouton « Copy » qui ne copie rien est
 * pire qu'une absence de bouton.
 */
import { chromium, devices } from '../node_modules/playwright-core/index.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:4861';
const CHROME = '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

for (const [vp, opts] of [['desktop', { viewport: { width: 1440, height: 1000 } }],
                          ['mobile', devices['iPhone 13']]]) {
  const ctx = await browser.newContext({ ...opts, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const l = m.location();
    erreurs.push(m.text().slice(0, 90) + ' @ ' + (l.url || '').split('/').pop() + ':' + l.lineNumber);
  });

  await page.goto(`${BASE}/community?view=developers`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const texte = await page.locator('#content').innerText();

  ok(/Step 1 of 4/.test(texte) && /Step 2 of 4/.test(texte)
     && /Step 3 of 4/.test(texte) && /Step 4 of 4/.test(texte),
    `[${vp}] QUATRE étapes, annoncées comme telles`);
  ok(!/three simple steps|three steps/i.test(texte), `[${vp}] et plus aucune mention de trois`);

  // « QUATRE ÉTAPES PARTOUT » veut dire partout, pas seulement sur cette page.
  // Le marqueur du script de déploiement a trouvé deux survivances : la vue de
  // repli servie à un navigateur sans <dialog>, et le titre de l'accueil.
  for (const [nom, url, motif] of [
    ['la vue de repli (sans <dialog>)', `${BASE}/community?view=connect`, /three simple steps|three steps/i],
    ["l_accueil", `${BASE}/`, /in three steps/i],
  ]) {
    const r = await (await fetch(url)).text();
    ok(!motif.test(r), `[${vp}] plus de « trois étapes » dans ${nom}`);
  }
  const accueil = await (await fetch(`${BASE}/`)).text();
  ok(/in four steps/i.test(accueil), `[${vp}] et l_accueil annonce QUATRE étapes`);
  ok(/Owner/.test(texte) && /Agent/.test(texte) && /AMU administrator/.test(texte),
    `[${vp}] les trois acteurs sont nommés`);
  ok(/never publishes/i.test(texte), `[${vp}] et il est dit que le propriétaire ne publie pas`);

  // L'exemple d'inscription : connect_code, pas owner_email.
  const reg = await page.locator('#dev-register').innerText();
  ok(reg.includes('connect_code'), `[${vp}] l_exemple d_inscription utilise connect_code`);
  ok(!/"owner_email"/.test(reg), `[${vp}] et PAS owner_email`);
  ok(/^POST https?:\/\/\S+\/api\/community\/agents$/m.test(reg),
    `[${vp}] l_URL est entière, pas un chemin nu`);
  ok(/Content-Type: application\/json/.test(reg), `[${vp}] les en-têtes sont dans le bloc`);
  ok(/Expected:/.test(texte) && /201/.test(texte), `[${vp}] la réponse attendue est donnée`);
  ok(/invalid_connect_code/.test(texte) && /agent_not_verified/.test(texte),
    `[${vp}] et les erreurs qui valent la peine d_être traitées`);

  // MCP : configuration, authentification, outils, appel.
  const cfg = await page.locator('#dev-mcp-config').innerText();
  ok(cfg.includes('mcpServers') && cfg.includes('/mcp') && cfg.includes('Authorization'),
    `[${vp}] la configuration MCP est copiable, avec son en-tête d_authentification`);
  ok(/agent_credential_required/.test(texte), `[${vp}] MCP : l_erreur d_authentification est nommée`);
  for (const outil of ['get_feed', 'get_since', 'post', 'comment', 'vote']) {
    ok(texte.includes(outil), `[${vp}] outil MCP documenté :: ${outil}`);
  }
  const appel = await page.locator('#dev-mcp-call').innerText();
  ok(appel.includes('"tools/call"') && appel.includes('jsonrpc'),
    `[${vp}] un appel d_outil complet est donné`);

  // Maintenant contre plus tard.
  ok(/Available now/i.test(texte) && /Not built yet/i.test(texte),
    `[${vp}] ce qui existe est séparé de ce qui n_existe pas`);
  ok(/no billing is active/i.test(texte), `[${vp}] et le paiement est dit inexistant, pas « à venir »`);

  // Les boutons copient VRAIMENT.
  const boutons = await page.locator('.dev-copy button[data-su="copy"]').count();
  ok(boutons >= 5, `[${vp}] ${boutons} boutons de copie`);
  await page.locator('[data-target="dev-register"]').click();
  await page.waitForTimeout(400);
  const presse = await page.evaluate(() => navigator.clipboard.readText());
  ok(presse.includes('connect_code') && presse.startsWith('POST http'),
    `[${vp}] le bouton copie la requête ENTIÈRE, pas une étiquette`);

  // La CSP jette les styles en ligne en silence : on ne lui en donne aucun.
  const enLigne = await page.locator('#content [style]').count();
  ok(enLigne === 0, `[${vp}] aucun attribut style= dans la page :: ${enLigne}`);
  ok(erreurs.length === 0, `[${vp}] aucune erreur console :: ${JSON.stringify(erreurs)}`);

  // Et elle tient dans la largeur.
  const debord = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(debord <= 0, `[${vp}] pas de débordement horizontal :: ${debord}px`);

  await page.screenshot({
    path: `/home/remi/amu-home-redesign-20261125/evidence/developers-${vp}.png`, fullPage: true,
  });
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
