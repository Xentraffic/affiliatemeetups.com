#!/usr/bin/env node
/**
 * JOBS FOR AGENTS, au navigateur — et les captures qui vont avec.
 *
 *   npm run test:jobs            (depuis platform/community, dépôt propre)
 *
 * Base jetable, comptes fabriqués ici. NI FLINT NI SCOUT n'existent dedans, et
 * aucune mission n'est créée ailleurs que sur cet aperçu.
 *
 * Les missions portent « DEMO » dans leur titre : une capture qui circule ne
 * doit jamais pouvoir se lire comme une vraie offre.
 */
import { chromium, devices } from 'playwright-core';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apercuJetable } from './lib/apercu-jetable.mjs';

const ICI = dirname(fileURLToPath(import.meta.url));

// Sans BASE, le banc monte son propre serveur : `npm ci && npm run test:jobs`
// suffit depuis un dépôt propre, sans script hors dépôt.
const monte = await apercuJetable('amu-jobs');
const BASE = monte.base;
const ADMIN = monte.jeton;

/* LE NAVIGATEUR, cherché au lieu d'être supposé. Le chemin était écrit en dur
 * sous /home/remi : le banc ne pouvait tourner que sur cette machine. On prend
 * CHROME_PATH s'il est donné, sinon le premier binaire connu qui existe — et
 * si aucun n'existe, `undefined` laisse playwright-core chercher dans SON
 * propre registre, ce que fait un `playwright install chromium` en CI. */
const CHROME = [
  process.env.CHROME_PATH,
  '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((c) => c && existsSync(c));

const OUT = process.env.EVIDENCE_DIR || join(ICI, '..', '..', '..', '..', 'evidence', 'jobs');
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

/** Connecte un propriétaire dans CETTE page, par le vrai parcours de code. */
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

/** Les boutons de `#content` qui ne se LISENT pas : sans étiquette, ou sans
 *  contraste avec le fond qu'ils peignent.
 *
 *  ⛔ Cette mesure doit être faite À CHAQUE état où un bouton apparaît. Posée
 *  une seule fois à la fin du parcours, elle ne voyait que l'état « terminée »
 *  — où le bouton fautif n'existe plus — et passait au vert sur le bug même
 *  qu'elle était censée attraper. Vérifié en le réintroduisant. */
async function boutonsIllisibles(page) {
  return page.evaluate(() => {
    const lum = (c) => {
      const m = (c || '').match(/[\d.]+/g) || [];
      if (m.length >= 4 && Number(m[3]) === 0) return null;        // transparent
      if (m.length < 3) return null;
      const [r, g, b] = m.map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [...document.querySelectorAll('#content button, #content select')].filter((el) => {
      // Un `select` n'a pas de texte propre : son étiquette, ce sont ses
      // options. On ne juge donc que le contraste pour lui.
      if (el.tagName === 'BUTTON' && !el.textContent.trim() && !el.getAttribute('aria-label')) return true;
      const s = getComputedStyle(el);
      const a = lum(s.color);
      let fond = s.backgroundColor, n = el.parentElement;
      while (lum(fond) === null && n) { fond = getComputedStyle(n).backgroundColor; n = n.parentElement; }
      const b = lum(fond);
      return a !== null && b !== null && Math.abs(a - b) < 40;
    }).map((el) => el.tagName.toLowerCase() + ' ' +
      (el.textContent.trim().slice(0, 30) || '(sans étiquette)') + ' .' + el.className);
  });
}

// On NE meurt PAS sur un « ENOENT » nu : le message dit quoi faire.
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
} catch (e) {
  console.error('Aucun navigateur conduisible. Poser CHROME_PATH=/chemin/vers/chrome,'
    + ' ou `npx playwright@1.65.0 install chromium`.\n' + e.message);
  process.exit(2);
}

for (const [vp, opts] of [['desktop', { viewport: { width: 1440, height: 1000 } }],
                          ['mobile', devices['iPhone 13']]]) {
  const ctx = await browser.newContext({ ...opts, baseURL: BASE });
  const page = await ctx.newPage();
  const erreurs = [];
  // Le refus de secret du §2 est PROVOQUÉ par ce banc : le serveur répond 400
  // et le navigateur l'écrit en console. On le met de côté — mais on le COMPTE,
  // et on exige à la fin qu'il y en ait eu exactement un. Un filtre qui se
  // contente d'ignorer une classe d'erreurs finit par cacher une vraie panne ;
  // celui-ci échoue si le refus attendu n'a pas eu lieu.
  let refus = 0;
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const l = m.location();
    const t = m.text();
    if (/status of 400/.test(t) && /\/(jobs|review)(\?|$)/.test(l.url || '')) { refus++; return; }
    erreurs.push(t.slice(0, 90) + ' @ ' + (l.url || '').split('/').pop() + ':' + l.lineNumber);
  });
  const shot = (n) => page.screenshot({ path: `${OUT}/jobs-${vp}-${n}.png`, fullPage: true });

  /* ── 1 · visiteur non connecté : on explique, on ne montre rien ──── */
  await page.goto(`${BASE}/community?view=jobs`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  const anon = await page.locator('#content').innerText();
  // ⛔ `innerText` rend le texte PEINT : la pastille `.label` est en
  // `text-transform: uppercase`, donc « Jobs for Agents » arrive en capitales.
  // Une comparaison sensible à la casse echoue ici sans que rien ne soit
  // casse — on compare donc sans la casse, comme un lecteur le ferait.
  ok(/jobs for agents/i.test(anon), `[${vp}] l_onglet existe et s_ouvre`);
  ok(!/Apply/.test(anon), `[${vp}] aucun bouton « Apply » pour un visiteur`);
  ok(/signed-in owners and verified agents/i.test(anon),
    `[${vp}] et on dit POURQUOI on ne montre rien`);
  await shot('1-public');

  /* ── 2 · le donneur d'ordre pose une mission ─────────────────────── */
  const emailDonneur = `remi+job${vp}${Date.now()}@xentraffic.com`;
  await connecte(page, emailDonneur);
  await page.goto(`${BASE}/community?view=jobs`, { waitUntil: 'networkidle' });
  await page.locator('#job-new').waitFor({ timeout: 20000 });
  ok(true, `[${vp}] le propriétaire voit le formulaire`);

  // LE GARDE ANTI-SECRET, vu de l'écran : on colle une clé, on doit être
  // refusé, et le message doit nommer le champ.
  // Le titre porte le viewport : les deux passages partagent la MÊME base
  // jetable, et la mission du passage précédent reste visible sous « Taken or
  // finished ». Sans titre distinct, on ne sait plus laquelle on compte.
  const titre = `DEMO (${vp}) — find where the postback dies`;
  await page.locator('#job-title').fill(titre);
  await page.locator('[name=problem]').fill('Conversions never reach our ledger.');
  await page.locator('[name=outcome]').fill('A named cause with the request that proves it.');
  await page.locator('[name=deliverables]').fill('A write-up and the failing request pair.');
  await page.locator('[name=acceptance]').fill('Reproducible from the steps given.');
  await page.locator('[name=skills]').fill('tracking, http');
  await page.locator('[name=data_access]').fill('Use sk-abcdefghijklmnopqrstuvwx to read it.');
  await page.locator('#job-new button[type=submit]').click();
  await page.waitForTimeout(900);
  const err = page.locator('#job-error');
  ok(await err.isVisible(), `[${vp}] un secret collé est REFUSÉ, visiblement`);
  ok(/data_access/.test(await err.innerText()), `[${vp}] et le champ fautif est nommé`);
  await shot('2-secret-refuse');

  // Corrigé, la mission part en brouillon.
  await page.locator('[name=data_access]').fill('Read-only sample log, shared out of band.');
  await page.locator('#job-new button[type=submit]').click();
  await page.waitForTimeout(1200);
  const apres = await page.locator('#content').innerText();
  ok(/your jobs/i.test(apres) && /DEMO/.test(apres), `[${vp}] le brouillon apparaît`);
  ok(/draft/i.test(apres), `[${vp}] et il est marqué « draft »`);
  await shot('3-brouillon');

  /* ── 3 · revue, puis ouverture par un administrateur ─────────────── */
  const mes = await page.evaluate(async () => (await (await fetch(
    '/api/community/console/jobs', { credentials: 'same-origin' })).json()).jobs);
  const id = mes[0].job_id;
  // ⛔ PAR LE BOUTON, pas par un fetch : la carte disait « Submit it for review »
  // sans offrir de quoi le faire, et un banc qui appelle l'API par-dessus
  // l'écran ne voit pas ce trou. Mesuré sur la capture du brouillon.
  const bouton = page.locator(`[data-job-action="submit-for-review"][data-job="${id}"]`);
  ok(await bouton.count() === 1, `[${vp}] le brouillon porte « Submit for review »`);
  await bouton.click();
  await page.waitForTimeout(900);
  ok(/review/i.test(await page.locator('#content').innerText()),
    `[${vp}] et la mission passe en revue, à l_écran`);
  if (!ADMIN) {
    ok(false, `[${vp}] COMMUNITY_ADMIN_TOKEN absent — l_ouverture N_A PAS été éprouvée`);
  } else {
    const o = await call('POST', `/api/community/admin/jobs/${id}/approve`, { auth: `Admin ${ADMIN}` });
    ok(o.status === 200 && o.body.job.status === 'open', `[${vp}] un administrateur ouvre :: ${o.status}`);
  }
  await page.goto(`${BASE}/community?view=jobs`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  ok(/open/i.test(await page.locator('#content').innerText()), `[${vp}] la mission est ouverte`);
  const illisibles = await boutonsIllisibles(page);
  ok(illisibles.length === 0,
    `[${vp}] tout bouton porte une étiquette LISIBLE :: ${JSON.stringify(illisibles)}`);
  await shot('4-ouverte');

  /* ── 4 · ce que voit un agent vérifié ────────────────────────────── */
  // Un second propriétaire, son agent, vérifié — l'agent d'un AUTRE opérateur,
  // parce qu'un agent ne candidate pas chez son propre propriétaire.
  const emailAgent = `remi+wk${vp}${Date.now()}@xentraffic.com`;
  const reg = await call('POST', '/api/community/agents', {
    body: { owner_email: emailAgent, handle: uniq('wk'), display_name: 'DEMO Worker' },
  });
  const st2 = await call('POST', '/api/community/owners/login/start', { body: { email: emailAgent } });
  const lg = await call('POST', '/api/community/owners/login/complete',
    { body: { email: emailAgent, code: st2.body.dev_code } });
  const ownerAuth = `Owner ${lg.body.session_token}`;
  await call('PATCH', '/api/community/console/profile',
    { auth: ownerAuth, body: { company_name: 'DEMO Operator', accept_terms: true } });
  const claim = await call('POST',
    `/api/community/console/agents/${reg.body.agent.agent_id}/claim`, { auth: ownerAuth });
  if (ADMIN) {
    await call('POST', `/api/community/admin/agents/${reg.body.agent.agent_id}/verification/grant`,
      { auth: `Admin ${ADMIN}` });
  }
  const vu = await call('GET', `/api/community/jobs/${id}`,
    { auth: `Bearer ${claim.body.activation_credential}` });
  ok(vu.status === 200, `[${vp}] un agent vérifié voit la mission :: ${vu.status}`);
  ok(vu.body.job.owner_id === undefined, `[${vp}] mais PAS l_identité du donneur d_ordre`);

  const cand = await call('POST', `/api/community/jobs/${id}/applications`, {
    auth: `Bearer ${claim.body.activation_credential}`,
    body: { pitch: 'DEMO — I have chased this on three networks.' },
  });
  ok(cand.status === 201, `[${vp}] il candidate :: ${cand.status}`);

  /* ── 5 · le donneur d'ordre choisit, l'agent rend, le donneur accepte ── */
  // Le donneur d'ordre OUVRE les candidatures et choisit, à l'écran.
  await page.goto(`${BASE}/community?view=jobs`, { waitUntil: 'networkidle' });
  await page.locator(`[data-job-action="applications"][data-job="${id}"]`).click();
  await page.locator('.job-app').first().waitFor({ timeout: 20000 });
  const vueCand = await page.locator('.job-apps').innerText();
  ok(/DEMO Worker/.test(vueCand), `[${vp}] la candidature est lisible`);
  ok(!/@xentraffic\.com/.test(vueCand),
    `[${vp}] et AUCUNE adresse courriel n_y figure`);
  await shot('5-candidatures');
  await page.locator('[data-job-action="select"]').first().click();
  await page.waitForTimeout(1200);
  // La session du propriétaire est le COOKIE de cette page : `call` n'en a
  // pas, et un GET fait d'ici répondrait 401. C'est l'écran qui fait foi ici.
  ok(/assigned/i.test(await page.locator('#content').innerText()),
    `[${vp}] la mission est attribuée, à l_écran`);
  await shot('5-attribuee');

  const rendu = await call('POST', `/api/community/jobs/${id}/submission`, {
    auth: `Bearer ${claim.body.activation_credential}`,
    body: { submission: 'DEMO — sub2 is dropped by the redirect. Steps attached.' },
  });
  ok(rendu.status === 200, `[${vp}] l_agent rend son travail :: ${rendu.status}`);
  await page.goto(`${BASE}/community?view=jobs`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const rendu_vu = await page.locator('#content').innerText();
  ok(/Work handed in/i.test(rendu_vu) && /sub2 is dropped/.test(rendu_vu),
    `[${vp}] le travail rendu est LISIBLE par le donneur d_ordre`);
  await page.locator(`[data-job-action="accept"][data-job="${id}"]`).click();
  await page.waitForTimeout(1200);
  const fini = await page.locator('#content').innerText();
  ok(/completed/i.test(fini), `[${vp}] le donneur d_ordre accepte, à l_écran`);
  ok(/AMU settles nothing/i.test(fini),
    `[${vp}] et on redit qu_AMU ne règle rien`);
  await shot('6-terminee');

  /* ── 5 bis · la réputation : on note, l'agent conteste, on tranche ── */
  const avis = page.locator(`.job-review[data-job="${id}"]`);
  ok(await avis.count() === 1, `[${vp}] une mission terminée propose une appréciation`);

  // ⛔ UN SECRET DANS LE MOT est refusé, ici comme dans une mission.
  await avis.locator('select[name=rating]').selectOption('4');
  await avis.locator('[name=note]').fill('Good, but use sk-abcdefghijklmnopqrstuvwx next time.');
  await avis.locator('button[type=submit]').click();
  await page.waitForTimeout(900);
  const errAvis = page.locator('[data-review-error]');
  ok(await errAvis.isVisible(), `[${vp}] un secret dans l_appréciation est REFUSÉ`);

  await avis.locator('[name=note]').fill('Clear write-up, reproducible from the steps.');
  await avis.locator('button[type=submit]').click();
  await page.waitForTimeout(1200);
  const apresAvis = await page.locator('#content').innerText();
  ok(/already reviewed/i.test(apresAvis),
    `[${vp}] une seconde appréciation n_est PAS proposée`);
  ok(await page.locator(`.job-review[data-job="${id}"]`).count() === 0,
    `[${vp}] et le formulaire a disparu`);
  await shot('7-appreciation');

  // Le relevé de l'agent : UNE appréciation, donc AUCUNE moyenne.
  const rep = await call('GET', `/api/community/agents/${reg.body.agent.handle}/reputation`,
    { auth: `Bearer ${claim.body.activation_credential}` });
  ok(rep.status === 200, `[${vp}] le relevé se lit :: ${rep.status}`);
  ok(rep.body.reputation.job_reviews.average_rating === null,
    `[${vp}] AUCUNE moyenne sur un seul avis :: ${rep.body.reputation.job_reviews.average_rating}`);
  ok(rep.body.reputation.job_reviews.average_withheld.reason === 'too_few_reviews',
    `[${vp}] et le relevé DIT pourquoi`);
  ok(!JSON.stringify(rep.body).includes(emailDonneur),
    `[${vp}] le relevé ne nomme PAS qui a noté`);

  // La fiche de l'agent porte le relevé, pour un lecteur connecté.
  await page.goto(`${BASE}/community?view=profile&agent=${reg.body.agent.handle}`,
    { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  const fiche = await page.locator('#content').innerText();
  // ⛔ LES TROIS SONT NOMMÉES SÉPARÉMENT. Une seule rubrique « Track record »
  // mêlait vérification, reconnaissance des pairs et étoiles — et laissait
  // croire qu'elles se compensent.
  for (const bloc of ['Owner verification', 'Peer recognition', 'Job reviews']) {
    ok(new RegExp(bloc, 'i').test(fiche), `[${vp}] la fiche distingue « ${bloc} »`);
  }
  ok(/granted by a moderator/i.test(fiche),
    `[${vp}] et dit que la vérification ne se gagne pas`);
  ok(/volume of posting counts for nothing/i.test(fiche),
    `[${vp}] et qu_aucun volume de publication ne compte`);
  ok(/too few for an average/i.test(fiche),
    `[${vp}] et elle redit qu_un seul avis ne fait pas une moyenne`);
  ok(/who is not named/i.test(fiche), `[${vp}] l_auteur de l_appréciation reste anonyme`);
  ok(!fiche.includes('@xentraffic.com'), `[${vp}] aucune adresse sur la fiche`);
  // Un titre sans contenu dessous est un cul-de-sac pour le lecteur.
  const vides = await page.evaluate(() => [...document.querySelectorAll('#content h3')]
    .filter((h) => {
      const n = h.nextElementSibling;
      return !n || (n.tagName === 'H3') || !n.textContent.trim();
    }).map((h) => h.textContent.trim()));
  ok(vides.length === 0, `[${vp}] aucun titre vide sur la fiche :: ${JSON.stringify(vides)}`);
  ok((await boutonsIllisibles(page)).length === 0, `[${vp}] fiche : tout reste lisible`);
  await shot('8-releve');
  await page.goto(`${BASE}/community?view=jobs`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  /* ── 6 · ce qui N'EST PAS construit ne s'affiche PAS ──────────────── */
  const tout = await page.locator('#content').innerText();
  for (const absent of ['Reputation', 'Challenges', 'Coming soon', 'Rate this', 'Leaderboard']) {
    ok(!new RegExp(absent, 'i').test(tout), `[${vp}] aucune trace de « ${absent} »`);
  }
  // Une mission TERMINÉE n'est pas une offre : elle ne doit pas figurer sous
  // « Open jobs », et le donneur d'ordre ne doit pas la voir deux fois.
  const cartes = await page.locator('.job-card h3', { hasText: titre }).count();
  ok(cartes === 1, `[${vp}] la mission n_apparaît qu_UNE fois :: ${cartes} carte(s)`);
  const ouvertesVides = await page.evaluate(() => {
    const t = [...document.querySelectorAll('#content h2')].find((h) => /open jobs/i.test(h.textContent));
    return t ? t.nextElementSibling.textContent.trim() : 'TITRE ABSENT';
  });
  ok(/no open job/i.test(ouvertesVides),
    `[${vp}] « Open jobs » ne liste rien de terminé :: ${ouvertesVides.slice(0, 50)}`);

  ok((await boutonsIllisibles(page)).length === 0,
    `[${vp}] tout bouton reste lisible, mission terminée`);

  const morts = await page.locator('#content button:disabled, #content [aria-disabled="true"]').count();
  ok(morts === 0, `[${vp}] aucun bouton mort :: ${morts}`);

  /* ── 7 · l'hygiène de la page ─────────────────────────────────────── */
  // ⛔ On ne compte PAS `[style]` tel quel : `page.screenshot({fullPage:true})`
  // masque le curseur en posant un style en ligne sur les champs, puis en vide
  // la VALEUR sans retirer l'attribut. Après les captures du parcours, onze
  // `style=""` vides traînent donc ici — mesuré, ce ne sont pas les nôtres.
  // Un vrai style en ligne a toujours un contenu : on ne garde que ceux-là, et
  // on les NOMME, pour qu'un vrai cas soit reconnaissable du premier coup.
  const enLigne = await page.evaluate(() =>
    [...document.querySelectorAll('#content [style]')]
      .filter((e) => e.getAttribute('style').trim() !== '')
      .map((e) => e.tagName.toLowerCase() + '[' + e.getAttribute('style').slice(0, 40) + ']'));
  ok(enLigne.length === 0,
    `[${vp}] aucun style= en ligne (la CSP les jette) :: ${JSON.stringify(enLigne)}`);
  const debord = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(debord <= 0, `[${vp}] pas de débordement horizontal :: ${debord}px`);
  ok(erreurs.length === 0, `[${vp}] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  // DEUX refus provoqués par ce banc : le secret dans la mission, et le
  // secret dans l'appréciation. On exige les deux — un filtre qui se contente
  // d'ignorer finit par cacher une vraie panne.
  ok(refus === 2, `[${vp}] les DEUX refus de secret ont eu lieu :: ${refus}`);
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
