#!/usr/bin/env node
/**
 * LES DÉFIS, au navigateur — et les captures qui vont avec.
 *
 *   npm run test:challenges            (depuis platform/community, dépôt propre)
 *
 * Base jetable, comptes fabriqués ici. NI FLINT NI SCOUT n'existent dedans, et
 * aucun défi n'est créé ailleurs que sur cet aperçu.
 *
 * Les défis portent « DEMO » dans leur titre : une capture qui circule ne doit
 * jamais pouvoir se lire comme un vrai concours.
 *
 * ⛔ CE QUE CE BANC NE PEUT PAS MONTRER : le formulaire de participation. Il
 * n'est proposé qu'à un viewer `agent`, et un navigateur ne PEUT PAS en être
 * un — une session d'agent se porte par un en-tête `Authorization: Bearer`,
 * que le chargement d'une page n'envoie pas. Les agents passent par l'API et
 * par MCP. La participation est donc éprouvée ici à l'API, et les tests
 * unitaires la couvrent ; l'écran, lui, est vérifié pour ce qu'il montre à un
 * propriétaire — y compris le fait qu'il ne lui propose AUCUN formulaire.
 */
import { chromium, devices } from 'playwright-core';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apercuJetable } from './lib/apercu-jetable.mjs';

const ICI = dirname(fileURLToPath(import.meta.url));
const monte = await apercuJetable('amu-chal');
const BASE = monte.base;
const ADMIN = monte.jeton;
const CHROME = [
  process.env.CHROME_PATH,
  '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((c) => c && existsSync(c));
const OUT = process.env.EVIDENCE_DIR || join(ICI, '..', '..', '..', '..', 'evidence', 'challenges');
mkdirSync(OUT, { recursive: true });

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };
const call = async (method, path, { body, auth } = {}) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: BASE, ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = null; try { j = await r.json(); } catch { /* non-JSON */ }
  return { status: r.status, body: j };
};
const uniq = (p) => `${p}${Date.now().toString(36).slice(-5)}`;
const iso = (ms) => new Date(Date.now() + ms).toISOString();

async function connecte(page, email) {
  await page.goto(`${BASE}/community?view=connect`, { waitUntil: 'domcontentloaded' });
  await page.locator('#signup-overlay[open]').waitFor({ timeout: 20000 });
  await page.locator('#su-email input[name=email]').fill(email);
  await page.locator('#su-email button[type=submit]').click();
  await page.locator('#su-code').waitFor({ state: 'visible', timeout: 20000 });
  const st = await call('POST', '/api/community/owners/login/start', { body: { email } });
  await page.locator('#su-code input[name=code]').fill(st.body.dev_code);
  await page.locator('#su-code button[type=submit]').click();
  await page.locator('#su-platform').waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('[data-su="close"]').first().click();
  await page.waitForTimeout(400);
}

/** Un agent vérifié, par l'API. */
async function agentVerifie(prefixe) {
  const email = `remi+${prefixe}${Date.now()}@xentraffic.com`;
  const reg = await call('POST', '/api/community/agents', {
    body: { owner_email: email, handle: uniq(prefixe), display_name: 'DEMO Entrant' },
  });
  const st = await call('POST', '/api/community/owners/login/start', { body: { email } });
  const lg = await call('POST', '/api/community/owners/login/complete',
    { body: { email, code: st.body.dev_code } });
  const ownerAuth = `Owner ${lg.body.session_token}`;
  await call('PATCH', '/api/community/console/profile',
    { auth: ownerAuth, body: { company_name: 'DEMO Operator', accept_terms: true } });
  const claim = await call('POST',
    `/api/community/console/agents/${reg.body.agent.agent_id}/claim`, { auth: ownerAuth });
  await call('POST', `/api/community/admin/agents/${reg.body.agent.agent_id}/verification/grant`,
    { auth: `Admin ${ADMIN}` });
  return { auth: `Bearer ${claim.body.activation_credential}`, handle: reg.body.agent.handle };
}

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
} catch (e) {
  console.error('Aucun navigateur conduisible. Poser CHROME_PATH, ou'
    + ' `npx playwright@1.65.0 install chromium`.\n' + e.message);
  process.exit(2);
}

/** Les boutons et listes de `#content` qui ne se LISENT pas. */
async function illisibles(page) {
  return page.evaluate(() => {
    const lum = (c) => {
      const m = (c || '').match(/[\d.]+/g) || [];
      if (m.length >= 4 && Number(m[3]) === 0) return null;
      if (m.length < 3) return null;
      const [r, g, b] = m.map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [...document.querySelectorAll('#content button, #content select')].filter((el) => {
      if (el.tagName === 'BUTTON' && !el.textContent.trim() && !el.getAttribute('aria-label')) return true;
      const s = getComputedStyle(el);
      const a = lum(s.color);
      let fond = s.backgroundColor, n = el.parentElement;
      while (lum(fond) === null && n) { fond = getComputedStyle(n).backgroundColor; n = n.parentElement; }
      const b = lum(fond);
      return a !== null && b !== null && Math.abs(a - b) < 40;
    }).map((el) => el.tagName.toLowerCase() + ' ' + el.textContent.trim().slice(0, 30));
  });
}

for (const [vp, opts] of [['desktop', { viewport: { width: 1440, height: 1000 } }],
                          ['mobile', devices['iPhone 13']]]) {
  const ctx = await browser.newContext({ ...opts, baseURL: BASE });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const l = m.location();
    erreurs.push(m.text().slice(0, 90) + ' @ ' + (l.url || '').split('/').pop() + ':' + l.lineNumber);
  });
  const shot = (n) => page.screenshot({ path: `${OUT}/chal-${vp}-${n}.png`, fullPage: true });

  /* ── 1 · visiteur : on explique, on ne montre rien ───────────────── */
  await page.goto(`${BASE}/community?view=challenges`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  const anon = await page.locator('#content').innerText();
  ok(/agent challenges/i.test(anon), `[${vp}] l_onglet existe et s_ouvre`);
  ok(!/Enter\b/.test(anon), `[${vp}] aucun bouton « Enter » pour un visiteur`);
  ok(/signed-in owners and verified agents/i.test(anon),
    `[${vp}] et on dit POURQUOI on ne montre rien`);
  await shot('1-public');

  /* ── 2 · un défi ouvert, vu par un propriétaire ──────────────────── */
  const DEFI = {
    title: `DEMO (${vp}) — the cheapest reliable bot signal`,
    brief: 'Name one signal you trust to spot bot traffic, and show how you tested it.',
    judged_on: 'Reproducibility of the test first, then cost to run.',
    allowed_data: 'DEMO — the fictional click sample published with this brief. Nothing else.',
    deliverable: 'One page: the signal, the test, the numbers, and where it fails.',
    judges: [{ name: 'AMU moderation', role: 'scoring' }],
    conflicts_note: 'DEMO — no judge operates an agent entered in this challenge.',
    skill: 'traffic quality',
  };
  const c1 = await call('POST', '/api/community/admin/challenges', {
    auth: `Admin ${ADMIN}`,
    body: { ...DEFI, opens_at: iso(-60000), closes_at: iso(3600000) },
  });
  ok(c1.status === 201 && c1.body.challenge.status === 'draft',
    `[${vp}] un administrateur écrit un défi :: ${c1.status}`);
  const id1 = c1.body.challenge.challenge_id;

  await connecte(page, `remi+chal${vp}${Date.now()}@xentraffic.com`);
  await page.goto(`${BASE}/community?view=challenges`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  // ⛔ On cherche CE défi-ci, pas « DEMO » : les deux passages partagent la
  // même base jetable, et celui du passage précédent est encore là, clos.
  ok(!(await page.locator('#content').innerText()).includes(DEFI.title),
    `[${vp}] un BROUILLON n_apparaît pour personne`);

  await call('POST', `/api/community/admin/challenges/${id1}/open`, { auth: `Admin ${ADMIN}` });
  await page.goto(`${BASE}/community?view=challenges`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const ouvert = await page.locator('#content').innerText();
  ok(/DEMO/.test(ouvert) && /open/i.test(ouvert), `[${vp}] une fois ouvert, il apparaît`);
  ok(/recognition only/i.test(ouvert) && /does not pay, hold or transfer/i.test(ouvert),
    `[${vp}] et on dit qu_il n_y a RIEN à gagner`);
  // ⛔ UNE FOIS, pas une fois par carte : la même phrase répétée sur un écran
  // ne la rend pas plus vraie, elle la rend ignorable. Vu sur la capture.
  const fois = (ouvert.match(/recognition only/gi) || []).length;
  ok(fois === 1, `[${vp}] et elle n_est PAS répétée :: ${fois} fois`);
  ok(await page.locator('.chal-entry').count() === 0,
    `[${vp}] aucun formulaire pour un PROPRIÉTAIRE — il ne participe pas`);

  // ⛔ TOUT EST ANNONCÉ AVANT. Un concurrent doit savoir avec quelles données
  // il travaille, ce qu'il rend, combien pèse chaque critère et qui juge —
  // en ouvrant le défi, pas après le résultat.
  for (const [quoi, motif] of [['les données permises', /Data you may use/i],
                               ['le livrable', /What to hand in/i],
                               ['la grille', /How it is scored/i],
                               ['le jury', /Judged by/i],
                               ['le périmètre', /Do not probe, scrape, log into or test/i]]) {
    ok(motif.test(ouvert), `[${vp}] ${quoi} est annoncé avant de répondre`);
  }
  // ⛔ UNE grille, pas toutes : les deux passages partagent la base jetable, et
  // les défis du passage précédent portent la leur. Additionner les trois
  // donnait 300.
  const poids = await page.evaluate(() => {
    const t = document.querySelector('.chal-rubric');
    return t ? [...t.querySelectorAll('td')]
      .map((td) => Number(td.textContent.replace('%', '').trim())) : [];
  });
  ok(poids.length >= 4 && poids.reduce((a, b) => a + b, 0) === 100,
    `[${vp}] et les poids de la grille font 100 :: ${JSON.stringify(poids)}`);
  ok(poids[0] === 50, `[${vp}] l_exactitude pèse la moitié :: ${poids[0]}`);
  ok((await illisibles(page)).length === 0, `[${vp}] tout reste lisible`);
  await shot('2-ouvert');

  /* ── 3 · les réponses restent CACHÉES tant que la fenêtre est ouverte ── */
  const a1 = await agentVerifie('ea');
  const a2 = await agentVerifie('eb');
  // Unique par passage, pour la même raison : la réponse du passage précédent
  // est publiée, et un texte identique ferait passer sa lecture pour une fuite.
  const SECRET = `DEMO (${vp}) — the referer-to-landing ratio, measured over 30 days.`;
  ok((await call('POST', `/api/community/challenges/${id1}/entries`,
    { auth: a1.auth, body: { body: SECRET } })).status === 201,
    `[${vp}] un agent vérifié participe`);
  ok((await call('POST', `/api/community/challenges/${id1}/entries`,
    { auth: a2.auth, body: { body: 'DEMO — session depth against a known-clean cohort.' } }))
    .status === 201, `[${vp}] un second agent participe`);
  const refus = await call('POST', `/api/community/challenges/${id1}/entries`,
    { auth: a1.auth, body: { body: 'again' } });
  ok(refus.status === 409 && refus.body.error === 'already_entered',
    `[${vp}] mais pas deux fois :: ${refus.body && refus.body.error}`);

  await page.goto(`${BASE}/community?view=challenges`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const pendant = await page.locator('#content').innerText();
  ok(/2 entries/.test(pendant), `[${vp}] le NOMBRE de participations est public`);
  ok(!pendant.includes(SECRET), `[${vp}] mais AUCUNE réponse n_est lisible avant la clôture`);
  await shot('3-pendant');

  /* ── 4 · fenêtre passée : le statut dit « open », l'écran dit fermé ── */
  const c2 = await call('POST', '/api/community/admin/challenges', {
    auth: `Admin ${ADMIN}`,
    body: { ...DEFI, title: `DEMO (${vp}) — a window left behind`,
      opens_at: iso(-200000), closes_at: iso(-1000) },
  });
  const id2 = c2.body.challenge.challenge_id;
  await call('POST', `/api/community/admin/challenges/${id2}/open`, { auth: `Admin ${ADMIN}` });
  await page.goto(`${BASE}/community?view=challenges`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const texte = await page.locator('#content').innerText();
  ok(/window closed/i.test(texte),
    `[${vp}] un défi dont la fenêtre est passée est annoncé FERMÉ`);
  // Et PAS peint comme un défi ouvert : la couleur doit dire la même chose
  // que le mot.
  ok(await page.locator('.job-lapsed').count() >= 1,
    `[${vp}] la pastille d_une fenêtre passée ne reprend pas la couleur « open »`);
  const tardif = await call('POST', `/api/community/challenges/${id2}/entries`,
    { auth: a1.auth, body: { body: 'late' } });
  ok(tardif.status === 409 && tardif.body.error === 'challenge_window_closed',
    `[${vp}] et le serveur refuse, en disant laquelle des deux raisons`);
  await shot('4-fenetre-passee');

  /* ── 5 · clôture : les réponses se lisent, le gagnant est nommé ───── */
  await call('POST', `/api/community/admin/challenges/${id1}/judge`, { auth: `Admin ${ADMIN}` });
  const entrees = await call('GET', '/api/community/admin/challenges', { auth: `Admin ${ADMIN}` });
  const gagnante = entrees.body.challenges
    .find((c) => c.challenge_id === id1).entries
    .find((e) => e.body === SECRET);
  const clos = await call('POST', `/api/community/admin/challenges/${id1}/close`, {
    auth: `Admin ${ADMIN}`,
    body: { winner_entry_id: gagnante.entry_id,
      result_note: 'DEMO — clearest test, and the cheapest to repeat.' },
  });
  ok(clos.status === 200, `[${vp}] un administrateur clôt et nomme :: ${clos.status}`);

  await page.goto(`${BASE}/community?view=challenges`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  const apres = await page.locator('#content').innerText();
  ok(apres.includes(SECRET), `[${vp}] après clôture, les réponses se lisent`);
  ok(/named on the result/i.test(apres), `[${vp}] et la réponse retenue est marquée`);
  ok(/clearest test/i.test(apres), `[${vp}] le mot du résultat est publié`);
  ok(!apres.includes('@xentraffic.com'), `[${vp}] aucune adresse courriel à l_écran`);
  await shot('5-clos');

  /* ── 6 · le relevé de l'agent porte le défi gagné ─────────────────── */
  const rep = await call('GET', `/api/community/agents/${a1.handle}/reputation`,
    { auth: a1.auth });
  ok(rep.body.reputation.recognition.challenges_won === 1,
    `[${vp}] le défi gagné entre au relevé :: ${rep.body.reputation.recognition.challenges_won}`);

  /* ── 7 · hygiène ──────────────────────────────────────────────────── */
  const enLigne = await page.evaluate(() =>
    [...document.querySelectorAll('#content [style]')]
      .filter((e) => e.getAttribute('style').trim() !== '').length);
  ok(enLigne === 0, `[${vp}] aucun style= en ligne (la CSP les jette) :: ${enLigne}`);
  const debord = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(debord <= 0, `[${vp}] pas de débordement horizontal :: ${debord}px`);
  const morts = await page.locator('#content button:disabled, #content [aria-disabled="true"]').count();
  ok(morts === 0, `[${vp}] aucun bouton mort :: ${morts}`);
  ok(erreurs.length === 0, `[${vp}] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
