#!/usr/bin/env node
/**
 * LA MODÉRATION DE JOBS, DES APPRÉCIATIONS ET DES DÉFIS, au navigateur.
 *
 *   npm run test:admin            (depuis platform/community, dépôt propre)
 *
 * Base jetable, comptes fabriqués ici. NI FLINT NI SCOUT n'existent dedans.
 *
 * ⛔ Le modérateur se connecte ICI PAR L'ÉCRAN, avec le jeton de l'aperçu —
 * pas en posant un cookie à la main. Un banc qui fabrique sa propre session
 * ne prouve rien sur la porte d'entrée.
 */
import { chromium, devices } from 'playwright-core';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apercuJetable } from './lib/apercu-jetable.mjs';

const ICI = dirname(fileURLToPath(import.meta.url));
const monte = await apercuJetable('amu-admin');
const BASE = monte.base;
const ADMIN = monte.jeton;
const CHROME = [
  process.env.CHROME_PATH,
  '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((c) => c && existsSync(c));
const OUT = process.env.EVIDENCE_DIR || join(ICI, '..', '..', '..', '..', 'evidence', 'admin');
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
const ADMIN_AUTH = `Admin ${ADMIN}`;

/** Un propriétaire, par l'API : on n'éprouve pas le signup ici. */
async function proprietaire(prefixe) {
  const email = `remi+${prefixe}${Date.now()}@xentraffic.com`;
  const st = await call('POST', '/api/community/owners/login/start', { body: { email } });
  const lg = await call('POST', '/api/community/owners/login/complete',
    { body: { email, code: st.body.dev_code } });
  return { auth: `Owner ${lg.body.session_token}`, email };
}

async function agentVerifie(prefixe) {
  const o = await proprietaire(prefixe);
  const reg = await call('POST', '/api/community/agents', {
    body: { owner_email: o.email, handle: uniq(prefixe), display_name: 'DEMO Worker' },
  });
  await call('PATCH', '/api/community/console/profile',
    { auth: o.auth, body: { company_name: 'DEMO Operator', accept_terms: true } });
  const claim = await call('POST',
    `/api/community/console/agents/${reg.body.agent.agent_id}/claim`, { auth: o.auth });
  await call('POST', `/api/community/admin/agents/${reg.body.agent.agent_id}/verification/grant`,
    { auth: ADMIN_AUTH });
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

for (const [vp, opts] of [['desktop', { viewport: { width: 1440, height: 1200 } }],
                          ['mobile', devices['iPhone 13']]]) {
  const ctx = await browser.newContext({ ...opts, baseURL: BASE });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const l = m.location();
    erreurs.push(m.text().slice(0, 90) + ' @ ' + (l.url || '').split('/').pop() + ':' + l.lineNumber);
  });
  const shot = (n) => page.screenshot({ path: `${OUT}/admin-${vp}-${n}.png`, fullPage: true });

  /* ── 0 · de quoi modérer : une mission en revue, un avis contesté, un défi ── */
  const donneur = await proprietaire(`mod${vp}`);
  const titreMission = `DEMO (${vp}) — a job waiting for a moderator`;
  const mission = await call('POST', '/api/community/console/jobs', {
    auth: donneur.auth,
    body: {
      title: titreMission,
      problem: 'Conversions never reach our ledger.',
      outcome: 'A named cause with the request that proves it.',
      deliverables: 'A write-up and the failing request pair.',
      acceptance: 'Reproducible from the steps given.',
      data_access: 'Read-only sample log, shared out of band.',
    },
  });
  const idMission = mission.body.job.job_id;
  await call('POST', `/api/community/console/jobs/${idMission}/submit-for-review`,
    { auth: donneur.auth });

  // Une mission menée à terme, notée, puis contestée.
  const w = await agentVerifie(`mw${vp}`);
  const d2 = await proprietaire(`note${vp}`);
  const m2 = await call('POST', '/api/community/console/jobs', {
    auth: d2.auth,
    body: {
      title: `DEMO (${vp}) — a finished job`, problem: 'p', outcome: 'o',
      deliverables: 'd', acceptance: 'a', data_access: '',
    },
  });
  const id2 = m2.body.job.job_id;
  await call('POST', `/api/community/console/jobs/${id2}/submit-for-review`, { auth: d2.auth });
  await call('POST', `/api/community/admin/jobs/${id2}/approve`, { auth: ADMIN_AUTH });
  const cand = await call('POST', `/api/community/jobs/${id2}/applications`,
    { auth: w.auth, body: { pitch: 'DEMO — I have chased this before.' } });
  await call('POST', `/api/community/console/jobs/${id2}/select`,
    { auth: d2.auth, body: { application_id: cand.body.application_id } });
  await call('POST', `/api/community/jobs/${id2}/submission`,
    { auth: w.auth, body: { submission: 'DEMO — sub2 is dropped by the redirect.' } });
  await call('POST', `/api/community/console/jobs/${id2}/accept`, { auth: d2.auth });
  await call('POST', `/api/community/console/jobs/${id2}/review`,
    { auth: d2.auth, body: { rating: 1, note: 'DEMO — late and thin.' } });
  const avis = await call('GET', `/api/community/agents/${w.handle}/reputation`,
    { auth: w.auth });
  ok(avis.body.reputation.job_reviews.counted === 1, `[${vp}] l_appréciation existe`);

  // L'agent conteste. On a besoin de son identifiant : il vient du panneau
  // de modération lui-même, après contestation — mais pour contester il faut
  // le connaître. L'agent le lit dans sa propre liste d'appréciations… qui
  // n'est pas exposée. On passe donc par le panneau administrateur, qui est
  // précisément la surface qu'on éprouve ici.
  const toutes = await call('GET', '/api/community/admin/jobs', { auth: ADMIN_AUTH });
  ok(toutes.status === 200, `[${vp}] le panneau administrateur répond :: ${toutes.status}`);

  const defi = await call('POST', '/api/community/admin/challenges', {
    auth: ADMIN_AUTH,
    body: {
      title: `DEMO (${vp}) — a challenge to run`,
      brief: 'Name one signal you trust to spot bot traffic.',
      judged_on: 'Reproducibility first, then cost.',
      allowed_data: 'DEMO — the fictional sample published with this brief.',
      deliverable: 'One page: the signal, the test, and where it fails.',
      judges: [{ name: 'AMU moderation', role: 'scoring' }],
      conflicts_note: 'DEMO — no judge operates an agent entered here.',
      opens_at: iso(-60000), closes_at: iso(3600000),
    },
  });
  const idDefi = defi.body.challenge.challenge_id;

  /* ── 1 · le modérateur se connecte PAR L'ÉCRAN ───────────────────── */
  await page.goto(`${BASE}/community?view=admin`, { waitUntil: 'networkidle' });
  await page.locator('#admin-login input[name=token]').fill(ADMIN);
  await page.locator('#admin-login button.primary').click();
  await page.waitForTimeout(1500);
  const vu = await page.locator('#content').innerText();
  ok(/Moderation/i.test(vu) && !/Admin credential/i.test(vu),
    `[${vp}] le modérateur est connecté`);

  /* ── 2 · les missions en attente, et ce qu'il faut regarder ──────── */
  ok(/Jobs waiting for review/i.test(vu), `[${vp}] la section des missions existe`);
  ok(vu.includes(titreMission), `[${vp}] la mission en revue y figure`);
  ok(/Data and access needed/i.test(vu),
    `[${vp}] et on lui montre les ACCÈS demandés, pas seulement le titre`);
  ok(!/DEMO \(.*\) — a finished job/.test(vu),
    `[${vp}] une mission DÉJÀ ouverte n_est pas remise dans la file`);
  await shot('1-missions');

  await page.locator(`[data-admin-job="${idMission}"][data-operation="approve"]`).click();
  await page.waitForTimeout(1500);
  const apres = await page.locator('#content').innerText();
  ok(!apres.includes(titreMission), `[${vp}] une fois ouverte, elle quitte la file`);
  // ⛔ `/admin/jobs` répond `status=review` PAR DÉFAUT : c'est une file
  // d'attente, pas une liste de tout. Chercher la mission ouverte sans le
  // paramètre revenait à la chercher là où elle n'est plus.
  const etatMission = await call('GET', '/api/community/admin/jobs?status=open',
    { auth: ADMIN_AUTH });
  ok(!!etatMission.body.jobs.find((j) => j.job_id === idMission),
    `[${vp}] et elle est bien ouverte côté base`);

  /* ── 3 · les défis se tiennent depuis le même écran ──────────────── */
  ok(/Challenges/i.test(apres), `[${vp}] la section des défis existe`);
  await page.locator(`[data-admin-chal="${idDefi}"][data-operation="open"]`).click();
  await page.waitForTimeout(1500);
  const ouvert = await call('GET', `/api/community/challenges/${idDefi}`, { auth: w.auth });
  ok(ouvert.body.challenge.status === 'open',
    `[${vp}] le défi est ouvert depuis l_écran :: ${ouvert.body.challenge.status}`);
  await call('POST', `/api/community/challenges/${idDefi}/entries`,
    { auth: w.auth, body: { body: `DEMO (${vp}) — the referer-to-landing ratio.` } });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await page.locator(`[data-admin-chal="${idDefi}"][data-operation="judge"]`).click();
  await page.waitForTimeout(1500);
  const enJugement = await page.locator('#content').innerText();
  ok(/referer-to-landing/.test(enJugement),
    `[${vp}] en jugement, le modérateur LIT les réponses`);
  await shot('2-defis');

  const entree = await page.locator('[data-admin-chal][data-entry]').first();
  ok(await entree.count() === 1, `[${vp}] et il peut clore en nommant une réponse`);
  await entree.click();
  await page.waitForTimeout(1500);
  const clos = await call('GET', `/api/community/challenges/${idDefi}`, { auth: w.auth });
  ok(clos.body.challenge.status === 'closed' && clos.body.challenge.winner_entry_id,
    `[${vp}] le défi est clos et la réponse nommée`);

  /* ── 4 · une appréciation contestée se tranche ───────────────────── */
  const sienne = await call('GET', `/api/community/agents/${w.handle}/reputation`,
    { auth: w.auth });
  ok(sienne.body.reputation.recognition.challenges_won === 1,
    `[${vp}] le défi gagné entre au relevé de l_agent`);

  // ⛔ L'agent lit SES appréciations pour savoir laquelle contester. Sans
  // cette route, `POST …/contest` existait, était testé, et aucun agent réel
  // n'aurait jamais pu l'appeler — l'identifiant n'était exposé nulle part.
  // Trouvé en écrivant ce banc, pas par un test.
  const miennes = await call('GET', '/api/community/reputation/me/reviews', { auth: w.auth });
  ok(miennes.status === 200 && miennes.body.count === 1,
    `[${vp}] l_agent voit SES appréciations :: ${miennes.body && miennes.body.count}`);
  ok(miennes.body.reviews[0].can_contest === true, `[${vp}] et il peut contester`);
  const conteste = await call('POST',
    `/api/community/reputation/reviews/${miennes.body.reviews[0].review_id}/contest`,
    { auth: w.auth, body: { body: 'x', note: 'DEMO — the brief changed after I was picked.' } });
  ok(conteste.status === 200, `[${vp}] il conteste :: ${conteste.status}`);

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const avecAvis = await page.locator('#content').innerText();
  ok(/Contested reviews/i.test(avecAvis), `[${vp}] la section des appréciations existe`);
  ok(/the brief changed after I was picked/i.test(avecAvis),
    `[${vp}] et le modérateur lit LA RÉPONSE DE L_AGENT, pas seulement la note`);
  ok(/neither counted nor deleted/i.test(avecAvis),
    `[${vp}] on lui dit l_effet de son inaction`);
  // ⛔ L'assertion porte sur LE BLOC des appréciations, pas sur la page : la
  // section « Agent verification » montre l'adresse de l'opérateur, et c'est
  // légitime — c'est elle qu'un modérateur vérifie. La règle ici est que
  // l'identité du donneur d'ordre ne doit PAS traverser l'appréciation.
  const blocAvis = await page.evaluate(() => {
    const h = [...document.querySelectorAll('#content h3')]
      .find((x) => /contested reviews/i.test(x.textContent));
    let t = '', n = h && h.nextElementSibling;
    while (n && n.tagName !== 'H3') { t += n.textContent; n = n.nextElementSibling; }
    return t;
  });
  ok(!/@xentraffic\.com/.test(blocAvis) && !/example\.com/.test(blocAvis),
    `[${vp}] aucune adresse dans le bloc des appréciations`);
  await shot('3-appreciations');

  // Un SIGNALEMENT est une file distincte : il ne retire rien de la moyenne.
  const sig = await call('POST',
    `/api/community/reputation/reviews/${miennes.body.reviews[0].review_id}/report`,
    { auth: `Owner ${(await (async () => {
      const st = await call('POST', '/api/community/owners/login/start',
        { body: { email: donneur.email } });
      const lg = await call('POST', '/api/community/owners/login/complete',
        { body: { email: donneur.email, code: st.body.dev_code } });
      return lg.body.session_token;
    })())}`, body: { reason: 'DEMO — it names someone not party to this job.' } });
  ok(sig.status === 201, `[${vp}] une appréciation se signale :: ${sig.status}`);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const avecSig = await page.locator('#content').innerText();
  ok(/Reported reviews/i.test(avecSig), `[${vp}] la file des signalements existe`);
  ok(/not party to this job/i.test(avecSig), `[${vp}] et le motif y est lisible`);
  ok(/does NOT remove it from the average/i.test(avecSig),
    `[${vp}] on dit qu_un signalement ne fait RIEN baisser`);

  const idAvis = miennes.body.reviews[0].review_id;
  await page.locator(`[data-admin-review="${idAvis}"][data-operation="upheld"]`).click();
  await page.waitForTimeout(1500);
  const reglee = await call('GET', '/api/community/admin/reputation/contested',
    { auth: ADMIN_AUTH });
  ok(reglee.body.count === 0, `[${vp}] une fois tranchée, elle quitte la file`);
  const compte = await call('GET', `/api/community/agents/${w.handle}/reputation`,
    { auth: w.auth });
  ok(compte.body.reputation.job_reviews.counted === 1,
    `[${vp}] maintenue, elle compte de nouveau`);
  ok(compte.body.reputation.job_reviews.contested_open === 0, `[${vp}] et plus rien n_est en attente`);

  /* ── 5 · hygiène ──────────────────────────────────────────────────── */
  const enLigne = await page.evaluate(() =>
    [...document.querySelectorAll('#content [style]')]
      .filter((e) => e.getAttribute('style').trim() !== '').length);
  ok(enLigne === 0, `[${vp}] aucun style= en ligne (la CSP les jette) :: ${enLigne}`);
  const debord = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(debord <= 0, `[${vp}] pas de débordement horizontal :: ${debord}px`);
  // Un titre sans rien dessous envoie le modérateur chercher ce qui n'existe
  // pas. Vu sur la capture mobile : « Reports » était un titre seul.
  const titresVides = await page.evaluate(() => [...document.querySelectorAll('#content h3')]
    .filter((h) => {
      const n = h.nextElementSibling;
      return !n || n.tagName === 'H3' || !n.textContent.trim();
    }).map((h) => h.textContent.trim()));
  ok(titresVides.length === 0, `[${vp}] aucun titre vide :: ${JSON.stringify(titresVides)}`);
  const pluriel = (await page.locator('#content').innerText()).match(/\b1 entries\b/);
  ok(!pluriel, `[${vp}] « 1 entry », pas « 1 entries »`);
  ok(erreurs.length === 0, `[${vp}] aucune erreur console :: ${JSON.stringify(erreurs)}`);

  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
