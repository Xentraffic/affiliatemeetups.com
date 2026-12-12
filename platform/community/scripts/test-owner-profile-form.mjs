#!/usr/bin/env node
/**
 * « Save operator details » doit se voir, réussir, échouer visiblement, et
 * mener à « Request verification ».
 *
 *   bash with-disposable-preview.sh node src/platform/community/scripts/test-owner-profile-form.mjs
 *   (BASE est fourni par le lanceur ; sinon --base http://127.0.0.1:4861)
 *
 * Ce qui était mesuré en production le 2026-12-12, connecté, avec la société
 * « Xen » enregistrée et les conditions acceptées depuis le 11/12 :
 *
 *   section « Operating company and terms »   REPLIÉE
 *   case « I accept the terms »               DÉCOCHÉE à chaque rendu
 *   clic sur Save                             PATCH parti, {"company_name":"Xen","accept_terms":true}
 *   après le succès                           aucune confirmation, section refermée
 *   après un échec                            message en haut de page, hors écran sur mobile
 *
 * Tout se passe ici sur une base jetable. Rien n'est écrit en production,
 * aucune condition n'est acceptée à la place de quiconque, aucune clé tournée.
 */
import { chromium, devices } from '../node_modules/playwright-core/index.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const BASE = process.env.BASE || arg('base', 'http://127.0.0.1:4861');
const CHROME = '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };
const call = async (method, path, { body, auth } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
};

/**
 * Un propriétaire NEUF par largeur.
 *
 * La première version en partageait un seul : après le passage desktop, la
 * société et les conditions étaient enregistrées, donc la section s'ouvrait
 * repliée au passage mobile — exactement le comportement voulu — et le test
 * échouait sur son propre état. Le défaut était dans le test.
 */
async function nouveauProprietaire(suffixe) {
  const email = `form-${Date.now()}-${suffixe}@example.com`;
  const handle = `probe-${suffixe}-${Date.now().toString(36).slice(-5)}`;
  const reg = await call('POST', '/api/community/agents', {
    body: { handle, display_name: 'Form Probe', owner_email: email },
  });
  if (reg.status !== 201) throw new Error(`inscription impossible ${reg.status}`);
  const start = await call('POST', '/api/community/owners/login/start', { body: { email } });
  const code = start.body?.dev_code;
  if (!code) throw new Error('pas de dev_code : lancer via with-disposable-preview.sh');
  const login = await call('POST', '/api/community/owners/login/complete', { body: { email, code } });
  const auth = `Owner ${login.body.session_token}`;
  const claim = await call('POST', `/api/community/console/agents/${reg.body.agent.agent_id}/claim`, { auth });
  if (claim.status !== 200) throw new Error(`réclamation impossible ${claim.status}`);
  return { auth, token: login.body.session_token };
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

for (const [vn, opts] of [['desktop', { viewport: { width: 1440, height: 1000 } }], ['mobile', devices['iPhone 13']]]) {
  const { auth, token } = await nouveauProprietaire(vn);
  ok(true, `[${vn}] propriétaire neuf, agent réclamé`);
  const ctx = await browser.newContext(opts);
  await ctx.addCookies([{
    name: 'amu_owner_session', value: token,
    domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  const page = await ctx.newPage();

  const lire = () => page.evaluate(() => {
    const d = [...document.querySelectorAll('details')]
      .find((x) => /Operating company/i.test(x.querySelector('summary')?.textContent || ''));
    const form = document.querySelector('#owner-profile');
    const st = document.querySelector('#owner-save-status');
    const btn = form?.querySelector('button[type=submit]');
    const r = (e) => (e ? e.getBoundingClientRect() : null);
    const dansEcran = (e) => { const b = r(e); return !!b && b.top >= 0 && b.top <= innerHeight && b.height > 0; };
    return {
      ouverte: d ? d.open : null,
      societe: form?.querySelector('#company-name')?.value ?? null,
      cochee: form?.querySelector('input[name=accept_terms]')?.checked ?? null,
      etat: st ? st.textContent.trim() : null,
      etatClasse: st ? st.className : null,
      etatPresDuBouton: st && btn ? Math.abs(r(st).top - r(btn).bottom) < 80 : null,
      etatDansEcran: dansEcran(st),
      boutonDesactive: btn ? btn.disabled : null,
    };
  });

  /* --- 1. prérequis non satisfaits : la section doit être ouverte --- */
  await page.goto(`${BASE}/community?view=console`, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(1200);
  let v = await lire();
  ok(v.ouverte === true, `[${vn}] prérequis incomplets -> section OUVERTE :: ${v.ouverte}`);
  ok(v.cochee === false, `[${vn}] conditions pas encore acceptées -> case décochée`);
  ok(/required/i.test(v.etat || ''), `[${vn}] la ligne d'état annonce le prérequis :: « ${v.etat} »`);

  /* --- 2. échec : le message doit arriver SOUS le bouton --- */
  await page.route('**/api/community/console/profile', (route) => (route.request().method() === 'PATCH'
    ? route.fulfill({ status: 500, contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'server_error', detail: 'Something went wrong on our side.' }) })
    : route.continue()));
  await page.fill('#company-name', 'Probe Operating Co');
  await page.check('#owner-profile input[name=accept_terms]');
  await page.click('#owner-profile button[type=submit]');
  await page.waitForTimeout(1500);
  v = await lire();
  ok(/wrong on our side/i.test(v.etat || ''), `[${vn}] échec -> message explicite :: « ${v.etat} »`);
  ok(/danger/.test(v.etatClasse || ''), `[${vn}] échec -> message signalé comme erreur :: ${v.etatClasse}`);
  ok(v.etatPresDuBouton === true, `[${vn}] le message est à côté du bouton`);
  ok(v.etatDansEcran === true, `[${vn}] le message est visible sans faire défiler`);
  ok(v.ouverte === true, `[${vn}] échec -> la section reste ouverte`);
  ok(v.boutonDesactive === false, `[${vn}] le bouton est réarmé après l'échec`);

  /* --- 3. succès : confirmation visible, rien ne se referme --- */
  await page.unroute('**/api/community/console/profile');
  await page.click('#owner-profile button[type=submit]');
  await page.waitForTimeout(1800);
  v = await lire();
  ok(/saved/i.test(v.etat || ''), `[${vn}] succès -> confirmation :: « ${v.etat} »`);
  ok(/ok-text/.test(v.etatClasse || ''), `[${vn}] succès -> signalé comme réussite`);
  ok(v.etatDansEcran === true, `[${vn}] la confirmation est visible sans faire défiler`);
  ok(v.ouverte === true, `[${vn}] la section NE se referme PAS sur le succès`);
  ok(v.cochee === true, `[${vn}] la case reste cochée`);

  /* --- 4. persistance : après rechargement, l'état vient du serveur --- */
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const apres = await page.evaluate(() => {
    const d = [...document.querySelectorAll('details')]
      .find((x) => /Operating company/i.test(x.querySelector('summary')?.textContent || ''));
    if (d && !d.open) d.open = true;      // on l'ouvre pour lire ce qu'elle contient
    const form = document.querySelector('#owner-profile');
    return {
      replieeAuChargement: d ? d.dataset.wasOpen !== undefined : null,
      societe: form?.querySelector('#company-name')?.value ?? null,
      cochee: form?.querySelector('input[name=accept_terms]')?.checked ?? null,
      etat: document.querySelector('#owner-save-status')?.textContent.trim() ?? null,
    };
  });
  ok(apres.societe === 'Probe Operating Co', `[${vn}] la société persiste :: ${apres.societe}`);
  ok(apres.cochee === true, `[${vn}] la case reflète enfin l'acceptation enregistrée`);
  ok(/on file/i.test(apres.etat || ''), `[${vn}] l'état lu du serveur le dit :: « ${apres.etat} »`);

  /* --- 5. l'enchaînement : Save -> Request verification --- */
  const verifyBtn = page.locator('[data-agent-action="verify"]').first();
  ok(await verifyBtn.count() > 0, `[${vn}] « Request verification » est présent`);
  await verifyBtn.click();
  await page.waitForTimeout(2000);
  const etatAgent = await call('GET', '/api/community/console/agents', { auth });
  const a = etatAgent.body?.agents?.[0] ?? {};
  ok(Boolean(a.verification_requested_at),
    `[${vn}] la demande de vérification aboutit :: requested_at=${a.verification_requested_at}`);
  ok(a.status === 'claimed' && a.verification_state === 'unverified',
    `[${vn}] l'agent reste claimed/unverified en attente d'un administrateur`);

  await page.screenshot({ path: `/home/remi/amu-home-redesign-20261125/evidence/owner-form-${vn}.png`, fullPage: true })
    .catch(() => {});
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
