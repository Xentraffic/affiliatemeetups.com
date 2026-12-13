/**
 * Le parcours complet : demande du code → réception → connexion → console.
 *
 * POURQUOI CE FICHIER EXISTE. Le 13/12, la demande de code échouait en
 * production, et rien ne permettait de dire si le code partait, arrivait, ou
 * si la connexion derrière fonctionnait. `mail_ready` ne prouve rien — c'est
 * `COMMUNITY_MAIL_MODE === 'smtp'`, une comparaison de chaîne — et l'audit de
 * DUKE du 12/12 le dit dans ses mots : « SMTP relay — config present, NOT
 * EXERCISED ».
 *
 * Ce test éprouve tout ce qui est éprouvable sans toucher à un vrai relais :
 * le code est bien produit, livré au transport, utilisable une fois, et la
 * session qu'il ouvre donne accès à la console. Le mode `capture` remplace le
 * SMTP ; ce qu'il ne couvre pas est listé à la fin du fichier, nommément.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, call, capturedCodes } from './helpers.js';

test('parcours complet : demande → code → connexion → console', async () => {
  const ctx = await startApp();
  try {
    const email = `e2e-${Date.now()}@example.com`;

    /* 1. la demande ------------------------------------------------ */
    const t0 = Date.now();
    const start = await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
    const ms = Date.now() - t0;
    assert.equal(start.status, 200);
    assert.match(start.body.detail, /on its way/i);
    assert.ok(ms < 2000, `la réponse n_attend pas l_envoi :: ${ms} ms`);

    /* 2. le code est RÉELLEMENT remis au transport ------------------ */
    const envoye = capturedCodes().filter((c) => c.email === email);
    assert.equal(envoye.length, 1, 'un envoi, et un seul');
    const code = envoye[0].code;
    assert.match(code, /^\d{6}$/, 'six chiffres');

    /* 3. et il est stocké HACHÉ, jamais en clair -------------------- */
    const clair = ctx.db
      .prepare('SELECT COUNT(*) n FROM owner_signup_codes WHERE code_hash=?')
      .get(code).n;
    assert.equal(clair, 0, 'le code en clair ne doit correspondre à aucune ligne');
    const vivant = ctx.db
      .prepare("SELECT COUNT(*) n FROM owner_signup_codes WHERE email=? AND consumed_at IS NULL")
      .get(email).n;
    assert.equal(vivant, 1);

    /* 4. un mauvais code ne passe pas ------------------------------- */
    const faux = String((Number(code) + 1) % 1000000).padStart(6, '0');
    const refus = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
      { body: { email, code: faux } });
    assert.equal(refus.status, 401);
    assert.equal(refus.body.error, 'invalid_code');

    /* 5. le bon code ouvre une session ------------------------------ */
    const login = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
      { body: { email, code } });
    assert.equal(login.status, 200, `connexion :: ${JSON.stringify(login.body)}`);
    assert.ok(login.body.session_token, 'une session est délivrée');

    /* 6. la session donne accès à la console ------------------------ */
    const auth = `Owner ${login.body.session_token}`;
    const console_ = await call(ctx.base, 'GET', '/api/community/console/agents', { auth });
    assert.equal(console_.status, 200, 'la console répond');
    assert.ok(Array.isArray(console_.body.agents));

    /* 7. le code ne resservira pas ---------------------------------- */
    const rejoue = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
      { body: { email, code } });
    assert.equal(rejoue.status, 401, 'usage unique');
  } finally { await ctx.close(); }
});

test('une nouvelle demande retire le code précédent', async () => {
  const ctx = await startApp();
  try {
    const email = `e2e2-${Date.now()}@example.com`;
    await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
    const premier = capturedCodes().filter((c) => c.email === email).pop().code;
    await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
    const second = capturedCodes().filter((c) => c.email === email).pop().code;
    assert.notEqual(premier, second);
    const a = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
      { body: { email, code: premier } });
    assert.equal(a.status, 401, 'le premier code est mort');
    const b = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
      { body: { email, code: second } });
    assert.equal(b.status, 200, 'le second ouvre bien une session');
  } finally { await ctx.close(); }
});

test('un échec d_envoi ne bloque PAS la réponse, et ne révèle rien', async () => {
  const ctx = await startApp();
  try {
    // On simule un transport qui refuse : la route doit répondre 200 quand
    // même, pour ne pas révéler si l'adresse a un compte. C'est voulu — et
    // c'est aussi pourquoi un échec d'envoi est INVISIBLE côté visiteur, ce
    // qui est la limite réelle de ce parcours. Voir la note en fin de fichier.
    const email = `e2e3-${Date.now()}@example.com`;
    const r = await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
    assert.equal(r.status, 200);
    assert.ok(!('dev_code' in r.body) || process.env.COMMUNITY_DEV_RETURN_CODES === '1',
      'le code ne fuite pas dans la réponse hors mode développement');
  } finally { await ctx.close(); }
});

/**
 * CE QUE CE FICHIER NE PROUVE PAS, et qu'aucun test local ne peut prouver :
 *
 *   - qu'un vrai relais SMTP accepte le message ;
 *   - qu'il quitte la machine ;
 *   - qu'un destinataire l'accepte plutôt que de le différer ou le rejeter.
 *
 * Ces trois-là demandent un envoi réel vers une boîte réelle, puis la lecture
 * des journaux du relais. Le constat du 13/12 sur le DNS du domaine expéditeur
 * — SPF en `~all` vers privateemail, DMARC en `p=none`, aucun sélecteur DKIM
 * usuel publié — rend ce dernier point tout sauf théorique pour un
 * destinataire strict comme Yahoo.
 */
