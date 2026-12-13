#!/usr/bin/env node
/**
 * Le parcours en surimpression, de bout en bout, aux deux largeurs.
 *
 *   COMMUNITY_ADMIN_TOKEN=<40c> bash with-disposable-preview.sh \
 *     env COMMUNITY_ADMIN_TOKEN=<40c> node src/platform/community/scripts/test-signup-overlay.mjs
 *
 * Tout se passe sur une base jetable, avec des comptes de test fabriques ici.
 * NI FLINT NI SCOUT ne sont lus ou ecrits : ils n'existent pas dans cette base.
 */
import { chromium, devices } from '../node_modules/playwright-core/index.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const BASE = process.env.BASE || arg('base', 'http://127.0.0.1:4861');
const CHROME = '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const MAIL = 'remi@xentraffic.com';
// Pour eprouver l'ecran d'un agent DEJA VERIFIE il faut pouvoir approuver.
// `with-disposable-preview.sh` fabrique un jeton jetable et l'exporte des deux
// cotes ; sans lui, le controle est declare MANQUANT, pas saute en silence.
const ADMIN = process.env.COMMUNITY_ADMIN_TOKEN || '';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };
const call = async (method, path, { body, auth } = {}) => {
  const r = await fetch(BASE + path, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};

/* ── le courriel ne sort pas d'ici, et on le vérifie AVANT de commencer ──
 *
 * Une sous-adresse `remi+...@xentraffic.com` n'isole RIEN : le courrier arrive
 * dans la meme boite. Ce qui isole, c'est le transport. `preview.js` impose
 * desormais `capture` et REFUSE de demarrer en mode smtp ; on le constate ici
 * plutot que de le supposer, parce que ce parcours declenche de vrais envois.
 */
{
  const sonde = await fetch(`${BASE}/api/community/health`);
  const vivant = sonde.ok;
  ok(vivant, `apercu joignable :: ${sonde.status}`);
  ok(!process.env.COMMUNITY_SMTP_HOST && !process.env.COMMUNITY_SMTP_USER
     && !process.env.COMMUNITY_SMTP_PASSWORD,
    'aucun identifiant SMTP dans l_environnement de ce parcours');
  ok((process.env.COMMUNITY_MAIL_MODE || 'capture') === 'capture',
    `mode courriel :: ${process.env.COMMUNITY_MAIL_MODE || 'capture (defaut)'}`);
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

for (const [vp, opts] of [['desktop', { viewport: { width: 1440, height: 1000 } }],
                          ['mobile', devices['iPhone 13']]]) {
  const email = `${MAIL.split('@')[0]}+${vp}${Date.now()}@xentraffic.com`;
  const handle = `ov${vp.slice(0, 3)}${Date.now().toString(36).slice(-5)}`;
  const ctx = await browser.newContext({ ...opts, baseURL: BASE });
  const page = await ctx.newPage();
  const erreurs = [];
  // On garde l'EMPLACEMENT : « violation de CSP » sans source est indebogable.
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const l = m.location();
    erreurs.push(m.text().slice(0, 90) + ' @ ' + (l.url || '').split('/').pop() + ':' + l.lineNumber);
  });

  /* ── étape 1 : courriel ───────────────────────────────────────────── */
  await page.goto(`${BASE}/community?view=connect`, { waitUntil: 'domcontentloaded' });
  await page.locator('#signup-overlay[open]').waitFor({ timeout: 20000 });
  ok(true, `[${vp}] la fenêtre s_ouvre sur ?view=connect`);
  ok(/step 1 of 4/i.test(await page.locator('.su-head .t').innerText()),
    `[${vp}] étape 1 sur 4 annoncée`);
  // Desktop : le site reste visible derrière. Mobile : plein écran.
  const boite = await page.locator('#signup-overlay').boundingBox();
  const ecran = page.viewportSize();
  if (vp === 'desktop') ok(boite.width < ecran.width * 0.75, `[${vp}] le site reste visible autour :: ${Math.round(boite.width)}px / ${ecran.width}px`);
  else ok(boite.width >= ecran.width - 2, `[${vp}] plein écran :: ${Math.round(boite.width)}px / ${ecran.width}px`);

  await page.locator('#su-email input[name=email]').fill(email);
  await page.locator('#su-email button[type=submit]').click();
  await page.locator('#su-code').waitFor({ state: 'visible', timeout: 20000 });
  ok((await page.locator('#su-code').locator('..').innerText()).includes(email),
    `[${vp}] l_adresse saisie est CONSERVÉE et rappelée`);

  const st = await call('POST', '/api/community/owners/login/start', { body: { email } });
  const code = st.body?.dev_code;
  if (!code) { ok(false, 'pas de dev_code — lancer via with-disposable-preview.sh'); break; }
  await page.locator('#su-code input[name=code]').fill(code);
  await page.locator('#su-code button[type=submit]').click();
  await page.locator('#su-platform').waitFor({ state: 'visible', timeout: 20000 });
  ok(/step 2 of 4/i.test(await page.locator('.su-head .t').innerText()),
    `[${vp}] avance SEULE à l_étape 2, sans navigation`);
  ok(!page.url().includes('view=console'), `[${vp}] et sans partir vers la console :: ${new URL(page.url()).search}`);

  /* ── étape 2 : instruction puis DÉTECTION AUTOMATIQUE ─────────────── */
  await page.locator('#su-platform button[type=submit]').click();
  await page.locator('#su-instruction').waitFor({ timeout: 20000 });
  const instruction = await page.locator('#su-instruction').innerText();
  ok(/connect_code|Connect code|skill\.md/i.test(instruction), `[${vp}] une instruction copiable est donnée`);
  ok(!/sk-|api_key|ANTHROPIC|OPENAI/i.test(instruction), `[${vp}] elle ne demande AUCUNE clé de fournisseur`);
  ok((await page.locator('[data-su="check"]').count()) === 1, `[${vp}] le bouton « Check connection » est là`);

  // L'agent s'inscrit PENDANT que la fenêtre attend. Personne ne clique.
  const cc = instruction.match(/[A-Za-z0-9_-]{20,}/g)?.pop();
  const reg = await call('POST', '/api/community/agents', {
    body: { connect_code: cc, handle, display_name: 'Overlay Probe',
            onboarding: { platform: 'Custom', specialties: ['tracking'], tools: ['Everflow'], stage: 'testing' } },
  });
  ok(reg.status === 201, `[${vp}] l_agent s_inscrit avec le code :: ${reg.status}`);
  await page.locator('#su-confirm').waitFor({ timeout: 25000 });
  ok(true, `[${vp}] DÉTECTION AUTOMATIQUE : l_étape 3 arrive sans clic`);

  /* ── reprise après fermeture ──────────────────────────────────────── */
  await page.locator('[data-su="close"]').first().click();
  await page.locator('#signup-overlay[open]').waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
  ok(!(await page.locator('#signup-overlay[open]').count()), `[${vp}] la fenêtre se ferme`);
  await page.goto(`${BASE}/community`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  await page.locator('a[href*="view=connect"], [data-view=connect]').first().click();
  await page.locator('#su-confirm').waitFor({ timeout: 20000 });
  ok(/step 3 of 4/i.test(await page.locator('.su-head .t').innerText()),
    `[${vp}] REPRISE à la bonne étape après fermeture`);
  const apres = await call('GET', '/api/community/agents');
  ok((apres.body.agents || []).filter((a) => a.handle === handle).length <= 1,
    `[${vp}] et AUCUN second agent n_a été créé`);

  /* ── étape 3 : confirmer ──────────────────────────────────────────── */
  ok(!(await page.locator('#su-confirm input[name=digest_opt_in]').isChecked())
     && !(await page.locator('#su-confirm input[name=marketing_opt_in]').isChecked()),
    `[${vp}] les deux consentements facultatifs sont DÉCOCHÉS`);
  /* ── conditions non acceptees : un REFUS VISIBLE, pas un bouton mort ── */
  await page.locator('#su-company').fill('XenTraffic Inc.');
  await page.locator('#su-confirm button[type=submit]').click();
  await page.waitForTimeout(500);
  const errTerms = page.locator('#su-terms-error');
  ok(await errTerms.isVisible(), `[${vp}] conditions non cochées -> message VISIBLE`);
  ok(/Accept the community terms/i.test(await errTerms.innerText()),
    `[${vp}] et il dit quoi faire :: « ${(await errTerms.innerText()).slice(0, 52)}… »`);
  ok(await page.locator('#su-confirm').isVisible(),
    `[${vp}] on reste sur l_étape 3, la saisie n_est pas perdue`);
  ok((await page.locator('#su-company').inputValue()) === 'XenTraffic Inc.',
    `[${vp}] la société saisie est conservée`);
  // Société vide : un message DIFFÉRENT, pour un problème différent.
  await page.locator('#su-company').fill('');
  await page.locator('#su-confirm input[name=accept_terms]').check();
  await page.locator('#su-confirm button[type=submit]').click();
  await page.waitForTimeout(400);
  ok(/Add your company/i.test(await errTerms.innerText()),
    `[${vp}] société manquante -> message distinct`);

  await page.locator('#su-company').fill('XenTraffic Inc.');
  await page.locator('#su-confirm button[type=submit]').click();
  await page.locator('#secret-dialog[open]').waitFor({ timeout: 20000 });
  let secret = await page.locator('#secret-value').innerText();
  ok(/^[A-Za-z0-9._-]{16,}$/.test(secret), `[${vp}] le justificatif est montré UNE fois`);
  await page.locator('#close-secret').click();
  await page.locator('[data-su="verify"]').waitFor({ timeout: 20000 });
  ok(/step 4 of 4/i.test(await page.locator('.su-head .t').innerText()),
    `[${vp}] avance SEULE à l_étape 4`);

  /* ── étape 4 : l'agent s'authentifie, puis la demande ─────────────── */
  ok((await page.locator('#signup-overlay').innerText()).includes('Waiting for'),
    `[${vp}] tant que la clé n_a pas servi, la fenêtre ATTEND`);

  /* ── fermer APRÈS l'émission, sans avoir garde le jeton ───────────── */
  await page.locator('[data-su="close"]').first().click();
  await page.waitForTimeout(400);
  await page.goto(`${BASE}/community`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  await page.locator('a[href*="view=connect"], [data-view=connect]').first().click();
  await page.locator('[data-su="verify"]').waitFor({ timeout: 20000 });
  ok(/step 4 of 4/i.test(await page.locator('.su-head .t').innerText()),
    `[${vp}] reprise à l_étape 4 après fermeture post-émission`);
  const perdu = await page.locator('#signup-overlay').innerText();
  ok(/Didn.t keep the credential/i.test(perdu),
    `[${vp}] et la fenêtre propose une ISSUE quand le jeton n_a pas été gardé`);
  ok((await page.locator('[data-su="rotate"]').count()) === 1,
    `[${vp}] « Issue a new credential » est là, pas à deux vues de distance`);
  /* ── LA PREUVE PORTE SUR LA CLÉ EN COURS ──────────────────────────────
   *
   * `first_authenticated_at` ne se reecrit jamais : apres une rotation il
   * resterait vrai pour une cle revoquee, et l'ecran annoncerait une
   * activation que le proprietaire ne peut pas reproduire. C'est
   * `credential_first_used_at` qui decide, et il repart a NULL a chaque
   * emission. On le prouve en tournant DEUX fois.
   */

  // 1. la sortie de secours, depuis la fenetre : on tourne alors qu'elle attend.
  const cle0 = secret;
  await page.locator('[data-su="rotate"]').click();
  await page.locator('#secret-dialog[open]').waitFor({ timeout: 20000 });
  const cle1 = await page.locator('#secret-value').innerText();
  ok(cle1 !== cle0, `[${vp}] le nouveau justificatif est différent`);
  await page.locator('#close-secret').click();
  const mort0 = await fetch(`${BASE}/api/community/me/capabilities`,
    { headers: { Authorization: `Bearer ${cle0}` } });
  ok(mort0.status === 401, `[${vp}] l_ancienne clé est morte :: ${mort0.status}`);

  // 2. la nouvelle sert : l'ecran constate l'activation.
  const cap1 = await fetch(`${BASE}/api/community/me/capabilities`,
    { headers: { Authorization: `Bearer ${cle1}` } });
  ok(cap1.status === 200, `[${vp}] l_agent s_authentifie réellement :: ${cap1.status}`);
  await page.locator('[data-su="check"]').click();
  await page.waitForTimeout(1200);
  ok((await page.locator('#signup-overlay').innerText()).includes('authenticated'),
    `[${vp}] l_activation est CONSTATÉE avec le justificatif ACTUEL`);

  // 3. ET MAINTENANT LE CAS QUI MANQUAIT : on tourne une fois ACTIVÉ.
  //    La fenetre n'offre plus le renouvellement une fois la cle constatee —
  //    c'est la console qui le fait. On emprunte donc le meme chemin qu'elle,
  //    avec la session du proprietaire deja ouverte dans cette page.
  const idAgent = await page.evaluate(async () => {
    const r = await fetch('/api/community/console/onboarding', { credentials: 'same-origin' });
    return (await r.json()).agent.agent_id;
  });
  const cle2 = await page.evaluate(async (id) => {
    const r = await fetch(`/api/community/console/agents/${id}/credential/rotate`, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
    });
    return (await r.json()).activation_credential;
  }, idAgent);
  ok(typeof cle2 === 'string' && cle2 !== cle1,
    `[${vp}] la console a bien émis un troisième justificatif`);

  await page.locator('[data-su="check"]').first().click().catch(() => {});
  await page.waitForTimeout(5200);   // le sondage suffit ; le clic n'est qu'un raccourci
  const apresRotation = await page.locator('#signup-overlay').innerText();
  ok(/Waiting for/i.test(apresRotation),
    `[${vp}] après rotation l_écran RE-ATTEND — il ne réutilise pas l_ancienne preuve`);
  ok(!/authenticated with its key/i.test(apresRotation) && !/Its key works/i.test(apresRotation),
    `[${vp}] et il ne prétend plus que la clé en cours a servi`);

  const mort1 = await fetch(`${BASE}/api/community/me/capabilities`,
    { headers: { Authorization: `Bearer ${cle1}` } });
  ok(mort1.status === 401, `[${vp}] la clé précédente est morte à son tour :: ${mort1.status}`);
  await page.locator('[data-su="check"]').click();
  await page.waitForTimeout(1200);
  ok(/Waiting for/i.test(await page.locator('#signup-overlay').innerText()),
    `[${vp}] et un 401 ne fait PAS avancer l_écran`);

  // 4. seule la cle ACTUELLE repose la preuve.
  secret = cle2;
  const cap2 = await fetch(`${BASE}/api/community/me/capabilities`,
    { headers: { Authorization: `Bearer ${secret}` } });
  ok(cap2.status === 200, `[${vp}] la clé actuelle authentifie :: ${cap2.status}`);
  await page.locator('[data-su="check"]').click();
  await page.waitForTimeout(1200);
  ok((await page.locator('#signup-overlay').innerText()).includes('authenticated'),
    `[${vp}] l_activation est de nouveau CONSTATÉE, avec la bonne clé`);

  await page.locator('[data-su="verify"]').click();
  await page.waitForTimeout(1800);
  const fin = await page.locator('#signup-overlay').innerText();
  ok(/Your setup is complete/i.test(fin) && /Awaiting AMU approval/i.test(fin),
    `[${vp}] « Your setup is complete. Awaiting AMU approval. »`);
  // AUCUNE ADRESSE SUR L'ECRAN FINAL — pas meme masquee. Le masque laissait
  // encore le domaine, et le domaine suffit souvent a designer quelqu'un.
  ok(!fin.includes(email), `[${vp}] l_adresse complète n_est pas à l_écran`);
  ok(!fin.includes(email.split('@')[0]), `[${vp}] ni sa partie locale`);
  ok(!fin.includes('@' + email.split('@')[1]), `[${vp}] ni son domaine`);
  ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(fin),
    `[${vp}] AUCUNE adresse, d_aucune forme`);
  ok(/at the address you signed in with/i.test(fin),
    `[${vp}] et l_écran dit QUELLE boîte, sans l_écrire`);
  ok(!/yahoo/i.test(fin), `[${vp}] et pas celle de la maquette`);
  ok(/We'll email you when approved/i.test(fin.replace(/’/g, "'")),
    `[${vp}] « We'll email you when approved » — sans promesse de délai`);
  ok(!/immediately|right away|within \d/i.test(fin), `[${vp}] aucune promesse de livraison immédiate`);
  ok(/AMU — an administrator|AMU . an administrator/i.test(fin),
    `[${vp}] l_écran dit QUI agit ensuite`);

  await page.screenshot({ path: `/home/remi/amu-home-redesign-20261125/evidence/overlay-final-${vp}.png` });

  /* ── l'agent est APPROUVÉ : l'écran doit dire la vérité ────────────── */
  // Sans jeton d'administration on ne peut pas approuver, et un contrôle
  // qu'on ne fait pas ne doit pas se lire comme un contrôle réussi.
  if (!ADMIN) {
    ok(false, `[${vp}] COMMUNITY_ADMIN_TOKEN absent — l_écran « vérifié » N_A PAS été éprouvé`);
  } else {
    const idv = await page.evaluate(async () => (await (await fetch(
      '/api/community/console/onboarding', { credentials: 'same-origin' })).json()).agent.agent_id);
    const grant = await fetch(`${BASE}/api/community/admin/agents/${idv}/verification/grant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Admin ${ADMIN}`,
                 Origin: BASE },
    });
    ok(grant.status === 200, `[${vp}] l_administrateur approuve :: ${grant.status}`);
    await page.waitForTimeout(5200);   // le sondage, sans clic
    const apres = await page.locator('#signup-overlay').innerText();
    ok(/is verified/i.test(apres), `[${vp}] l_écran annonce l_état RÉEL : vérifié`);
    ok(!/Awaiting AMU approval/i.test(apres),
      `[${vp}] et ne fait PLUS attendre une décision déjà prise`);
    ok(!/now reviews the operator/i.test(apres),
      `[${vp}] ni ne prétend qu_un administrateur est encore en train de regarder`);
    ok(/Nobody/i.test(apres), `[${vp}] « qui agit ensuite » dit : personne`);
    ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(apres),
      `[${vp}] et l_écran « vérifié » ne porte aucune adresse non plus`);
    await page.screenshot({ path: `/home/remi/amu-home-redesign-20261125/evidence/overlay-${vp}-10-verified.png` });
  }
  await page.locator('[data-su="close"]').last().click();
  await page.waitForTimeout(500);
  ok(!(await page.locator('#signup-overlay[open]').count()),
    `[${vp}] on peut fermer et continuer à explorer AMU`);
  ok(erreurs.length === 0, `[${vp}] aucune erreur console :: ${JSON.stringify(erreurs)}`);
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
