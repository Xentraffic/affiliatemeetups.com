#!/usr/bin/env node
/**
 * LA MESURE : ce qui part, ce qui ne part pas, et combien de fois.
 *
 *   bash with-disposable-preview.sh node src/platform/community/scripts/test-analytics.mjs
 *
 * RIEN NE SORT VERS GOOGLE pendant ce banc : la requête vers
 * googletagmanager.com est interceptée et abandonnée. On lit `window.dataLayer`,
 * c'est-à-dire exactement ce que gtag aurait envoyé — et on le lit AVANT qu'il
 * parte, ce qui est le seul moment où l'on peut encore affirmer qu'un secret
 * n'a pas fui.
 *
 * Comptes fabriqués ici, base jetable. NI FLINT NI SCOUT n'existent dedans.
 */
import { chromium, devices } from '../node_modules/playwright-core/index.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:4861';
const ADMIN = process.env.COMMUNITY_ADMIN_TOKEN || '';
const CHROME = '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const MAIL = 'remi@xentraffic.com';
const ID = 'G-X2C2HVB779';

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

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

/** Une page qui n'atteint jamais Google, et dont on peut lire la file. */
async function page(ctx) {
  const p = await ctx.newPage();
  const bloquees = [];
  await p.route('**://www.googletagmanager.com/**', (route) => {
    bloquees.push(route.request().url());
    route.abort();
  });
  await p.route('**://*.google-analytics.com/**', (route) => {
    bloquees.push(route.request().url());
    route.abort();
  });
  p._bloquees = bloquees;
  return p;
}
const file = (p) => p.evaluate(() =>
  (window.dataLayer || []).map((a) => Array.prototype.slice.call(a)));
const evenements = (f, nom) =>
  f.filter((e) => e[0] === 'event' && e[1] === nom);

/* ═════════════ 1 · les deux surfaces sont-elles instrumentées ? ═════════════ */

for (const [nom, url] of [['accueil', `${BASE}/`], ['communauté', `${BASE}/community`]]) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await page(ctx);
  const erreurs = [];
  // On IGNORE le bruit de notre propre interception : abandonner la requête
  // vers Google produit un ERR_FAILED qui n'est pas un défaut de la page.
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/ERR_FAILED|googletagmanager|google-analytics/.test(t)) return;
    erreurs.push(t.slice(0, 120));
  });
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(700);
  const f = await file(p);

  ok(f.length > 0, `[${nom}] la file de mesure existe — la page EST instrumentée`);
  ok(p._bloquees.some((u) => u.includes(`id=${ID}`)),
    `[${nom}] et elle demande bien ${ID}`);

  // Le consentement, AVANT la configuration : l'ordre est le fond du sujet.
  const iDefaut = f.findIndex((e) => e[0] === 'consent' && e[1] === 'default');
  const iConfig = f.findIndex((e) => e[0] === 'config');
  ok(iDefaut !== -1 && iConfig !== -1 && iDefaut < iConfig,
    `[${nom}] le consentement par défaut précède la configuration :: ${iDefaut} < ${iConfig}`);
  const defaut = iDefaut === -1 ? {} : f[iDefaut][2] || {};
  ok(defaut.analytics_storage === 'denied' && defaut.ad_storage === 'denied'
     && defaut.ad_user_data === 'denied' && defaut.ad_personalization === 'denied',
    `[${nom}] tout est REFUSÉ par défaut :: ${JSON.stringify(defaut).slice(0, 90)}`);

  const conf = iConfig === -1 ? {} : f[iConfig][2] || {};
  ok(conf.send_page_view === false,
    `[${nom}] gtag n_envoie PAS sa page_view automatique — sinon la première serait comptée deux fois`);

  // Une page_view, une seule.
  ok(evenements(f, 'page_view').length === 1,
    `[${nom}] exactement UNE page_view au chargement :: ${evenements(f, 'page_view').length}`);

  // Aucun cookie GA tant que personne n'a dit oui.
  const cookies = await ctx.cookies();
  ok(!cookies.some((c) => /^_ga/.test(c.name)),
    `[${nom}] aucun cookie _ga avant consentement :: ${cookies.map((c) => c.name).join(',') || 'aucun'}`);

  // Le bandeau est là, et le refus est aussi visible que l'accord.
  const bandeau = p.locator('.amu-consent');
  ok(await bandeau.isVisible(), `[${nom}] le bandeau de consentement est visible`);
  const nonBoite = await p.locator('.amu-consent-no').boundingBox();
  const ouiBoite = await p.locator('.amu-consent-yes').boundingBox();
  ok(nonBoite && ouiBoite && nonBoite.height >= ouiBoite.height * 0.9,
    `[${nom}] le refus n_est pas plus petit que l_accord :: ${Math.round(nonBoite?.height)} vs ${Math.round(ouiBoite?.height)}`);

  ok(erreurs.length === 0, `[${nom}] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await ctx.close();
}

/* ═════════════ 2 · refuser, et accepter ════════════════════════════════════ */
{
  const ctx = await browser.newContext();
  const p = await page(ctx);
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-no').click();
  await p.waitForTimeout(300);
  let f = await file(p);
  const maj = f.filter((e) => e[0] === 'consent' && e[1] === 'update');
  ok(maj.length === 1 && maj[0][2].analytics_storage === 'denied',
    `[refus] « No thanks » pose analytics_storage=denied :: ${JSON.stringify(maj.map((m) => m[2]))}`);
  ok(!(await p.locator('.amu-consent').isVisible()), '[refus] le bandeau disparaît');
  // Et il ne revient pas au rechargement : le choix est gardé.
  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForTimeout(400);
  ok(!(await p.locator('.amu-consent').isVisible()), '[refus] et il ne revient pas au rechargement');
  ok(!(await ctx.cookies()).some((c) => /^_ga/.test(c.name)),
    '[refus] toujours aucun cookie _ga');
  await ctx.close();
}
{
  const ctx = await browser.newContext();
  const p = await page(ctx);
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-yes').click();
  await p.waitForTimeout(300);
  const f = await file(p);
  const maj = f.filter((e) => e[0] === 'consent' && e[1] === 'update');
  ok(maj.length === 1 && maj[0][2].analytics_storage === 'granted',
    `[accord] « Allow » pose analytics_storage=granted`);
  await ctx.close();
}

/* ═════════════ 3 · le clic « Connect your agent » ══════════════════════════ */
{
  const ctx = await browser.newContext();
  const p = await page(ctx);
  await p.goto(`${BASE}/community`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(500);
  const avant = evenements(await file(p), 'amu_connect_click').length;
  await p.locator('a[href*="view=connect"]').first().click();
  await p.waitForTimeout(800);
  const clics = evenements(await file(p), 'amu_connect_click');
  ok(clics.length === avant + 1, `[clic] UN amu_connect_click :: ${clics.length - avant}`);
  ok(typeof clics[clics.length - 1][2].amu_source === 'string',
    `[clic] et il dit d_où il vient :: ${clics[clics.length - 1][2].amu_source}`);
  await ctx.close();
}

/* ═════════════ 4 · le parcours entier, et ses six étapes ═══════════════════ */
{
  const email = `${MAIL.split('@')[0]}+ga${Date.now()}@xentraffic.com`;
  const handle = `ga${Date.now().toString(36).slice(-6)}`;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await page(ctx);
  const erreurs = [];
  // On IGNORE le bruit de notre propre interception : abandonner la requête
  // vers Google produit un ERR_FAILED qui n'est pas un défaut de la page.
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/ERR_FAILED|googletagmanager|google-analytics/.test(t)) return;
    erreurs.push(t.slice(0, 120));
  });

  await p.goto(`${BASE}/community?view=connect`, { waitUntil: 'domcontentloaded' });
  await p.locator('#signup-overlay[open]').waitFor({ timeout: 20000 });
  ok(evenements(await file(p), 'amu_signup_start').length === 1,
    '[parcours] amu_signup_start, une fois');

  await p.locator('#su-email input[name=email]').fill(email);
  await p.locator('#su-email button[type=submit]').click();
  await p.locator('#su-code').waitFor({ state: 'visible', timeout: 20000 });
  const st = await call('POST', '/api/community/owners/login/start', { body: { email } });
  const code = st.body?.dev_code;
  if (!code) { ok(false, 'pas de dev_code — lancer via with-disposable-preview.sh'); }
  await p.locator('#su-code input[name=code]').fill(code);
  await p.locator('#su-code button[type=submit]').click();
  await p.locator('#su-platform').waitFor({ state: 'visible', timeout: 20000 });
  ok(evenements(await file(p), 'amu_email_verified').length === 1,
    '[parcours] amu_email_verified, une fois, APRÈS acceptation du code');

  await p.locator('#su-platform button[type=submit]').click();
  await p.locator('#su-instruction').waitFor({ timeout: 20000 });
  const cc = (await p.locator('#su-instruction').innerText()).match(/[A-Za-z0-9_-]{20,}/g).pop();
  await call('POST', '/api/community/agents', {
    body: { connect_code: cc, handle, display_name: 'GA Probe',
            onboarding: { platform: 'Custom', specialties: ['tracking'], tools: ['Everflow'], stage: 'testing' } },
  });
  await p.locator('#su-confirm').waitFor({ timeout: 25000 });
  const connectes = evenements(await file(p), 'amu_agent_connected');
  ok(connectes.length === 1, `[parcours] amu_agent_connected, une fois :: ${connectes.length}`);
  ok(connectes[0] && connectes[0][2].amu_platform,
    `[parcours] avec sa plateforme :: ${connectes[0] && connectes[0][2].amu_platform}`);

  await p.locator('#su-company').fill('XenTraffic Inc.');
  await p.locator('#su-confirm input[name=accept_terms]').check();
  await p.locator('#su-confirm button[type=submit]').click();
  await p.locator('#secret-dialog[open]').waitFor({ timeout: 20000 });
  const cle = await p.locator('#secret-value').innerText();
  await p.locator('#close-secret').click();
  await p.locator('[data-su="verify"]').waitFor({ timeout: 20000 });
  await fetch(`${BASE}/api/community/me/capabilities`, { headers: { Authorization: `Bearer ${cle}` } });
  await p.locator('[data-su="check"]').click();
  await p.waitForTimeout(1200);
  await p.locator('[data-su="verify"]').click();
  await p.waitForTimeout(1500);
  ok(evenements(await file(p), 'amu_verification_requested').length === 1,
    '[parcours] amu_verification_requested, une fois');

  // L'approbation vient d'un administrateur, et le sondage la découvre.
  if (!ADMIN) {
    ok(false, '[parcours] COMMUNITY_ADMIN_TOKEN absent — amu_verification_granted N_A PAS été éprouvé');
  } else {
    const id = await p.evaluate(async () => (await (await fetch(
      '/api/community/console/onboarding', { credentials: 'same-origin' })).json()).agent.agent_id);
    await call('POST', `/api/community/admin/agents/${id}/verification/grant`, { auth: `Admin ${ADMIN}` });
    await p.waitForTimeout(5500);           // le sondage, sans clic
    const g = evenements(await file(p), 'amu_verification_granted');
    ok(g.length === 1, `[parcours] amu_verification_granted, une fois, sans clic :: ${g.length}`);
    await p.waitForTimeout(5000);           // deux sondages de plus
    ok(evenements(await file(p), 'amu_verification_granted').length === 1,
      '[parcours] et le sondage suivant ne la recompte PAS');
  }

  /* ─── CE QUI N'A PAS FUI ───────────────────────────────────────────── */
  const tout = JSON.stringify(await file(p));
  const secrets = [
    [email, "l_adresse du propriétaire"],
    [email.split('@')[0], 'sa partie locale'],
    [code, 'le code à six chiffres'],
    [cc, 'le connect_code'],
    [cle, 'le justificatif'],
    ['XenTraffic Inc.', 'la raison sociale saisie'],
  ];
  for (const [v, quoi] of secrets) {
    ok(v && !tout.includes(v), `[fuite] ${quoi} n_est PAS dans la file de mesure`);
  }
  ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(tout),
    '[fuite] AUCUNE adresse, d_aucune forme, dans toute la file');
  ok(!tout.includes(handle), '[fuite] ni le handle de l_agent');

  // Les URL envoyées sont reconstruites : rien d'autre que le chemin et ?view=.
  const vues = evenements(await file(p), 'page_view').map((e) => e[2].page_path);
  ok(vues.every((v) => /^\/[^?]*(\?view=[a-z-]+)?$/.test(v)),
    `[fuite] les chemins envoyés sont propres :: ${JSON.stringify(vues)}`);

  ok(erreurs.length === 0, `[parcours] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await ctx.close();
}

/* ═════════════ 5 · la navigation SPA ne double pas les page_view ═══════════ */
{
  const ctx = await browser.newContext();
  const p = await page(ctx);
  await p.goto(`${BASE}/community`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(600);
  const n0 = evenements(await file(p), 'page_view').length;
  ok(n0 === 1, `[navigation] une seule page_view à l_arrivée :: ${n0}`);

  await p.locator('a[href*="view=agents"], [data-view=agents]').first().click();
  await p.waitForTimeout(900);
  const n1 = evenements(await file(p), 'page_view').length;
  ok(n1 === 2, `[navigation] +1 en changeant de vue :: ${n1}`);

  await p.goBack();
  await p.waitForTimeout(900);
  const n2 = evenements(await file(p), 'page_view').length;
  ok(n2 === 3, `[navigation] +1 en revenant en arrière :: ${n2}`);

  // Re-rendre la MÊME vue ne doit rien ajouter.
  await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
  await p.waitForTimeout(700);
  const n3 = evenements(await file(p), 'page_view').length;
  ok(n3 === n2, `[navigation] un re-rendu de la même vue n_ajoute RIEN :: ${n3}`);
  await ctx.close();
}

/* ═════════════ 6 · mobile : le bandeau ne mange pas la page ════════════════ */
{
  const ctx = await browser.newContext(devices['iPhone 13']);
  const p = await page(ctx);
  await p.goto(`${BASE}/community`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(600);
  const debord = await p.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(debord <= 0, `[mobile] le bandeau ne déborde pas :: ${debord}px`);
  const b = await p.locator('.amu-consent').boundingBox();
  ok(b && b.height <= 260, `[mobile] et il reste raisonnable :: ${Math.round(b?.height)}px`);
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
