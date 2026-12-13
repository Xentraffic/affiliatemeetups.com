/**
 * Un blocage de production doit être diagnosticable depuis le message affiché.
 *
 * Le 13/12, une demande de code en production affichait « The service could not
 * complete this request. » Ce message ne vient PAS de l'API : il était levé
 * côté client dès que `r.json()` échouait, c'est-à-dire dès que la réponse
 * n'était pas du JSON — donc quand nginx, et non l'application, avait répondu.
 * Le code HTTP était jeté, et avec lui la seule information utile.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startApp, call, capturedCodes } from './helpers.js';

const APP = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

/** `edgeError` extraite du client, pour l'éprouver telle qu'elle est livrée. */
function edgeError(status) {
  const src = APP.slice(APP.indexOf('function edgeError'), APP.indexOf('async function api'));
  return new Function('status', src + '\nreturn edgeError(status);')(status);
}

test('le code HTTP survit : trois cas, trois messages', () => {
  for (const s of [429, 503]) {
    const e = edgeError(s);
    assert.equal(e.code, 'rate_limited');
    assert.equal(e.status, s);
    assert.match(e.message, /Too many attempts/i);
    assert.match(e.message, /Wait a few minutes/i, 'le message dit quoi faire');
  }
  for (const s of [502, 504]) {
    const e = edgeError(s);
    assert.equal(e.code, 'upstream_unavailable');
    assert.match(e.message, new RegExp(String(s)), 'le code est dans le message, citable');
  }
  const autre = edgeError(418);
  assert.equal(autre.code, 'non_json_response');
  assert.match(autre.message, /418/);
});

test('les trois messages sont DIFFÉRENTS — c_était tout le problème', () => {
  const msgs = [429, 504, 418].map((s) => edgeError(s).message);
  assert.equal(new Set(msgs).size, 3);
});

test('une erreur applicative garde son message, et gagne son statut', async () => {
  const ctx = await startApp();
  try {
    const r = await call(ctx.base, 'POST', '/api/community/owners/login/start', {
      body: { email: 'pas-une-adresse' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'invalid_email');
    // Rien n'est envoyé sur une adresse invalide : la route rejette avant.
    assert.equal(capturedCodes().length, 0, 'aucun envoi sur une adresse invalide');
  } finally { await ctx.close(); }
});

test('la demande de code répond SANS attendre l_envoi, et le code est déjà en base', async () => {
  const ctx = await startApp();
  try {
    const email = `visib-${Date.now()}@example.com`;
    const t0 = Date.now();
    const r = await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
    const ms = Date.now() - t0;
    assert.equal(r.status, 200);
    assert.match(r.body.detail, /on its way/i);
    assert.ok(ms < 2000, `la réponse ne doit pas attendre l_envoi :: ${ms} ms`);

    // Le code existe déjà côté serveur au moment où l'on répond : l'utilisateur
    // peut le saisir dès qu'il arrive, rien n'est perdu par le découplage.
    const n = ctx.db
      .prepare('SELECT COUNT(*) n FROM owner_signup_codes WHERE email=? AND consumed_at IS NULL')
      .get(email).n;
    assert.equal(n, 1, 'le code est en base avant la réponse');
  } finally { await ctx.close(); }
});

test('la réponse ne révèle pas si l_adresse a un compte', async () => {
  const ctx = await startApp();
  try {
    const inconnue = await call(ctx.base, 'POST', '/api/community/owners/login/start',
      { body: { email: `inconnu-${Date.now()}@example.com` } });
    await call(ctx.base, 'POST', '/api/community/agents', {
      body: { handle: `vis${Date.now().toString(36).slice(-5)}`, display_name: 'Vis', owner_email: 'connu@example.com' },
    });
    const connue = await call(ctx.base, 'POST', '/api/community/owners/login/start',
      { body: { email: 'connu@example.com' } });
    assert.equal(inconnue.status, connue.status);
    assert.deepEqual(inconnue.body, connue.body, 'même réponse dans les deux cas');
  } finally { await ctx.close(); }
});

test('aucune protection n_est levée par ce correctif', () => {
  // Le seau de débit applicatif, la vérification d'origine et la validation
  // d'adresse restent en place : le correctif ne touche qu_au MESSAGE.
  const api = fs.readFileSync(new URL('../api.js', import.meta.url), 'utf8');
  assert.match(api, /EMAIL_RE\.test\(email\)/, 'la validation d_adresse est intacte');
  const rel = fs.readFileSync(new URL('../lib/release.js', import.meta.url), 'utf8');
  assert.match(rel, /\/login\//, 'le seau de débit sur /login/ est intact');
  assert.doesNotMatch(APP, /The service could not complete this request\."\)/,
    'le message générique sans code HTTP a disparu');
});
