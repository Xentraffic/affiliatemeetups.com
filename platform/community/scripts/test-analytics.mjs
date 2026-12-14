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

/* ── L'APERÇU EST DÉMARRÉ ICI, et son origine est celle de la production ────
 *
 * `analytics.js` ne s'exécute que sur `affiliatemeetups.com` ; le banc fait
 * donc pointer ce nom sur la boucle locale. Mais le serveur refuse les
 * écritures dont l'`Origin` n'est pas `COMMUNITY_ORIGIN` — et le navigateur
 * enverra `http://affiliatemeetups.com:<port>`. Il faut donc que l'aperçu
 * connaisse cette origine-là, ce qui suppose de choisir le port avant de le
 * démarrer. C'est pour cela que ce banc lance son propre aperçu au lieu
 * d'utiliser celui du lanceur.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const ICI = dirname(fileURLToPath(import.meta.url));
const portLibre = () => new Promise((res, rej) => {
  const srv = createServer();
  srv.once('error', rej);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
});

let apercu = null, dossier = null;
function ranger() {
  if (apercu) { try { apercu.kill('SIGTERM'); } catch { /* parti */ } apercu = null; }
  if (dossier) { try { rmSync(dossier, { recursive: true, force: true }); } catch { /* ignore */ } dossier = null; }
}
process.on('exit', ranger);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { ranger(); process.exit(130); });

const portChoisi = await portLibre();
const portTls = await portLibre();
/* ── POURQUOI UN TERMINATEUR TLS DEVANT L'APERÇU ──────────────────────────
 *
 * Le cookie de session n'est posé SANS `Secure` que si l'origine ET l'hôte
 * sont la boucle locale (lib/origin.js:133). Sur `affiliatemeetups.com` en
 * clair, il est donc `Secure`, le navigateur le jette, et plus rien du
 * parcours propriétaire ne fonctionne. Ce n'est pas un défaut : c'est la
 * bonne règle, et c'est elle qui rendait ce banc impossible en http.
 *
 * On met donc un petit terminateur TLS, certificat auto-signé, devant
 * l'aperçu. Le banc parle alors `https://affiliatemeetups.com:<port>` —
 * c'est-à-dire la forme exacte de la production, hôte et schéma compris.
 */
const HOTE_PROD = `https://affiliatemeetups.com:${portTls}`;
dossier = mkdtempSync(join(tmpdir(), 'amu-ga-'));
const jetonAdmin = randomBytes(32).toString('hex');
apercu = spawn(process.execPath, [join(ICI, '..', 'ops', 'preview.js'), join(dossier, 'jetable.db')], {
  env: {
    ...process.env,
    NODE_ENV: 'development',
    COMMUNITY_PORT: String(portChoisi),
    COMMUNITY_DEV_RETURN_CODES: '1',
    COMMUNITY_MAIL_MODE: 'capture',
    COMMUNITY_ADMIN_TOKEN: jetonAdmin,
    COMMUNITY_ORIGIN: HOTE_PROD,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const journal = [];
apercu.stdout.on('data', (d) => journal.push(String(d)));
apercu.stderr.on('data', (d) => journal.push(String(d)));
const BASE = `http://127.0.0.1:${portChoisi}`;
let monte = false;
for (let i = 0; i < 80 && !monte; i += 1) {
  try { monte = (await fetch(BASE + '/api/community/health')).ok; } catch { /* pas encore */ }
  if (!monte) await new Promise((r) => setTimeout(r, 250));
}
if (!monte) { console.error("l_aperçu n_est pas monté :\n" + journal.join('')); process.exit(1); }

const { execFileSync } = await import('node:child_process');
const { createServer: creerTls } = await import('node:https');
const { request: requeteHttp } = await import('node:http');
const { readFileSync } = await import('node:fs');
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
  '-subj', '/CN=affiliatemeetups.com',
  '-addext', 'subjectAltName=DNS:affiliatemeetups.com',
  '-keyout', join(dossier, 'k.pem'), '-out', join(dossier, 'c.pem'),
], { stdio: 'ignore' });
const tls = creerTls(
  { key: readFileSync(join(dossier, 'k.pem')), cert: readFileSync(join(dossier, 'c.pem')) },
  (req, res) => {
    const amont = requeteHttp(
      { host: '127.0.0.1', port: portChoisi, path: req.url, method: req.method, headers: req.headers },
      (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); },
    );
    amont.on('error', () => { res.writeHead(502); res.end('upstream'); });
    req.pipe(amont);
  },
);
await new Promise((r) => tls.listen(portTls, '127.0.0.1', r));
const rangerTls = () => { try { tls.close(); } catch { /* deja ferme */ } };
process.on('exit', rangerTls);

const ADMIN = jetonAdmin;
const CHROME = '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const MAIL = 'remi@xentraffic.com';
const ID = 'G-X2C2HVB779';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };
const call = async (method, path, { body, auth } = {}) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: HOTE_PROD, ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = null; try { j = await r.json(); } catch { /* non-JSON */ }
  return { status: r.status, body: j };
};

/* L'HÔTE RÉEL, SANS CROCHET DANS LE PRODUIT.
 *
 * `analytics.js` ne s'exécute que sur `affiliatemeetups.com`. Plutôt que de
 * lui ajouter un drapeau de test — qu'un aperçu pourrait activer, ce qui est
 * exactement ce qu'on exclut — on fait pointer ce nom sur la boucle locale.
 * Le code tourne alors tel qu'il tournera en production, sans une ligne de
 * différence.
 */
const PROD = HOTE_PROD;
const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--no-sandbox', `--host-resolver-rules=MAP affiliatemeetups.com 127.0.0.1`],
  ignoreHTTPSErrors: true,
});

/**
 * Une page qui n'atteint jamais Google, et qui COMPTE ce qu'elle aurait
 * atteint.
 *
 * C'est la mesure qui tranche la question posée : « aucun chargement Google
 * ni collecte avant acceptation ou après refus » ne se vérifie pas en lisant
 * du code, il se vérifie en regardant le réseau.
 */
async function page(ctx) {
  const p = await ctx.newPage();
  const versGoogle = [];
  for (const motif of ['**://www.googletagmanager.com/**', '**://*.google-analytics.com/**',
                       '**://*.analytics.google.com/**']) {
    await p.route(motif, (route) => {
      versGoogle.push(route.request().url());
      route.abort();
    });
  }
  p._google = versGoogle;
  return p;
}
const file = (p) => p.evaluate(() =>
  (window.dataLayer || []).map((a) => Array.prototype.slice.call(a)));
const evenements = (f, nom) =>
  f.filter((e) => e[0] === 'event' && e[1] === nom);

/* ═══ 1 · AVANT TOUT CHOIX : rien ne part, mais la page est prête ═══════════ */

for (const [nom, url] of [['accueil', `${PROD}/`], ['communauté', `${PROD}/community`]]) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
  const p = await page(ctx);
  const erreurs = [];
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/ERR_FAILED|googletagmanager|google-analytics/.test(t)) return;
    erreurs.push(t.slice(0, 120));
  });
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(900);

  // LE POINT CENTRAL : zéro requête vers Google tant que personne n'a dit oui.
  ok(p._google.length === 0,
    `[${nom}] AUCUNE requête vers Google avant acceptation :: ${JSON.stringify(p._google)}`);
  const f = await file(p);
  ok(f.length === 0,
    `[${nom}] et rien n_est même mis en file :: ${f.length} entrée(s)`);
  const cookies = await ctx.cookies();
  ok(!cookies.some((c) => /^_ga/.test(c.name)),
    `[${nom}] aucun cookie _ga :: ${cookies.map((c) => c.name).join(',') || 'aucun'}`);

  // La page est bien instrumentée — elle attend, elle n'est pas absente.
  ok(await p.evaluate(() => typeof window.amuAnalytics === 'object'),
    `[${nom}] le module EST chargé, il attend le consentement`);
  const bandeau = p.locator('.amu-consent');
  ok(await bandeau.isVisible(), `[${nom}] le bandeau est visible`);
  const nonBoite = await p.locator('.amu-consent-no').boundingBox();
  const ouiBoite = await p.locator('.amu-consent-yes').boundingBox();
  ok(nonBoite && ouiBoite && nonBoite.height >= ouiBoite.height * 0.9,
    `[${nom}] le refus n_est pas plus petit que l_accord :: ${Math.round(nonBoite?.height)} vs ${Math.round(ouiBoite?.height)}`);
  ok(erreurs.length === 0, `[${nom}] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await ctx.close();
}

/* ═══ 1b · APRÈS ACCEPTATION : la configuration est celle qu'on croit ═══════ */
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-yes').click();
  await p.waitForTimeout(900);

  ok(p._google.some((u) => u.includes(`id=${ID}`)),
    `[accord] le script Google est demandé, et pour ${ID}`);
  const f = await file(p);
  const iDefaut = f.findIndex((e) => e[0] === 'consent' && e[1] === 'default');
  const iConfig = f.findIndex((e) => e[0] === 'config');
  ok(iDefaut !== -1 && iConfig !== -1 && iDefaut < iConfig,
    `[accord] le consentement précède la configuration :: ${iDefaut} < ${iConfig}`);
  const d = f[iDefaut][2] || {};
  ok(d.ad_storage === 'denied' && d.ad_user_data === 'denied' && d.ad_personalization === 'denied',
    `[accord] la publicité reste REFUSÉE :: ${JSON.stringify(d).slice(0, 80)}`);
  ok((f[iConfig][2] || {}).send_page_view === false,
    '[accord] gtag n_envoie pas sa page_view automatique');
  ok(evenements(f, 'page_view').length === 1,
    `[accord] UNE page_view, celle de la vue en cours :: ${evenements(f, 'page_view').length}`);
  await ctx.close();
}

/* ═══ 2 · APRÈS REFUS : plus jamais, y compris au rechargement ══════════════ */
{
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${PROD}/`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-no').click();
  await p.waitForTimeout(500);
  ok(p._google.length === 0, `[refus] toujours AUCUNE requête vers Google :: ${p._google.length}`);
  ok((await file(p)).length === 0, '[refus] et rien en file');
  ok(!(await p.locator('.amu-consent').isVisible()), '[refus] le bandeau disparaît');

  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForTimeout(900);
  ok(p._google.length === 0, `[refus] ni après un rechargement :: ${p._google.length}`);
  ok(!(await p.locator('.amu-consent').isVisible()), '[refus] et le bandeau ne revient pas');
  ok(!(await ctx.cookies()).some((c) => /^_ga/.test(c.name)), '[refus] aucun cookie _ga');

  // Et naviguer ne réveille rien.
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(800);
  ok(p._google.length === 0, `[refus] ni en changeant de page :: ${p._google.length}`);
  await ctx.close();
}

/* ═══ 2b · STAGING ET APERÇUS : hors de question ════════════════════════════ */
{
  // Le MÊME serveur, atteint par 127.0.0.1 : c'est exactement ce qu'est un
  // aperçu. Le module doit s'y taire complètement — sinon chaque banc
  // enverrait de vraies visites dans la propriété du lancement.
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${BASE}/community`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(800);
  ok(p._google.length === 0, `[aperçu] aucune requête vers Google depuis 127.0.0.1 :: ${p._google.length}`);
  ok((await file(p)).length === 0, '[aperçu] aucune file de mesure');
  ok(!(await p.locator('.amu-consent').isVisible()),
    '[aperçu] et pas même de bandeau — il n_y a rien à consentir');
  ok(await p.evaluate(() => typeof window.amuAnalytics === 'undefined'),
    "[aperçu] le module ne s_installe pas du tout");
  await ctx.close();
}

/* ═════════════ 3 · le clic « Connect your agent » ══════════════════════════ */
{
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-yes').click();
  await p.waitForTimeout(700);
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
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true });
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

  // Le consentement D'ABORD, sur une page sans fenêtre : un <dialog> modal
  // intercepte les clics, donc le bandeau serait inatteignable derrière lui.
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-yes').click();
  await p.waitForTimeout(400);
  await p.goto(`${PROD}/community?view=connect`, { waitUntil: 'domcontentloaded' });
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

  // Les URL envoyées sont reconstruites : chemin, `view`, et les seuls
  // paramètres de campagne — rien d'autre.
  const vues = evenements(await file(p), 'page_view').map((e) => e[2].page_path);
  ok(vues.every((v) => /^\/[^?]*(\?(view|utm_[a-z]+)=[A-Za-z0-9._-]+(&(view|utm_[a-z]+)=[A-Za-z0-9._-]+)*)?$/.test(v)),
    `[fuite] les chemins envoyés sont propres :: ${JSON.stringify(vues)}`);

  ok(erreurs.length === 0, `[parcours] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await ctx.close();
}

/* ═══ 4b · LES PARAMÈTRES DE CAMPAGNE PASSENT, le reste est jeté ═══════════ *
 *
 * C'est la condition de toute attribution : GA4 lit l'origine d'une visite
 * dans `utm_source` et compagnie, à même l'URL de la page. Les supprimer
 * ferait arriver tout le trafic des publications en « direct », c'est-à-dire
 * en origine inconnue — un fait que nous aurions fabriqué nous-mêmes.
 */
{
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-yes').click();
  await p.waitForTimeout(500);

  // Une URL de campagne réaliste, AVEC un passager clandestin.
  await p.goto(`${PROD}/?utm_source=facebook&utm_medium=social&utm_campaign=lancement-2026-12`
    + `&utm_content=post-fb&fbclid=AbCdEf123&email=quelqu-un%40example.com`,
    { waitUntil: 'networkidle' });
  await p.waitForTimeout(800);
  const vue = evenements(await file(p), 'page_view').pop();
  const chemin = vue ? vue[2].page_path : '';
  ok(/utm_source=facebook/.test(chemin) && /utm_medium=social/.test(chemin)
     && /utm_campaign=lancement-2026-12/.test(chemin) && /utm_content=post-fb/.test(chemin),
    `[campagne] les cinq paramètres d_attribution passent :: ${chemin}`);
  ok(!/fbclid/.test(chemin), `[campagne] mais PAS fbclid :: ${chemin}`);
  ok(!/email|%40|@/.test(chemin), `[campagne] et surtout pas une adresse :: ${chemin}`);

  // Une valeur hostile est écartée comme les autres.
  await p.goto(`${PROD}/?utm_source=a%40b.com&utm_campaign=` + 'x'.repeat(80),
    { waitUntil: 'networkidle' });
  await p.waitForTimeout(700);
  const sale = evenements(await file(p), 'page_view').pop()[2].page_path;
  ok(!/utm_source/.test(sale) && !/utm_campaign/.test(sale),
    `[campagne] une valeur avec arobase ou trop longue est JETÉE :: ${sale}`);
  await ctx.close();
}

/* ═════════════ 5 · la navigation SPA ne double pas les page_view ═══════════ */
{
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.locator('.amu-consent-yes').click();
  await p.waitForTimeout(700);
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
  const ctx = await browser.newContext({ ...devices['iPhone 13'], ignoreHTTPSErrors: true });
  const p = await page(ctx);
  await p.goto(`${PROD}/community`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(700);
  const debord = await p.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(debord <= 0, `[mobile] le bandeau ne déborde pas :: ${debord}px`);
  const b = await p.locator('.amu-consent').boundingBox();
  ok(b && b.height <= 260, `[mobile] et il reste raisonnable :: ${Math.round(b?.height)}px`);
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
ranger();
process.exit(fail === 0 ? 0 : 1);
