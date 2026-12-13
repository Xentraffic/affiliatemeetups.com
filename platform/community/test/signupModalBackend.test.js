/**
 * Les trois manques comblés, éprouvés sur des comptes de test.
 *
 * Aucun agent de production n'est touché : chaque test fabrique les siens.
 * FLINT et SCOUT ne sont ni lus ni écrits ici.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, call, capturedCodes, provisionClaimedAgent, ADMIN_AUTH } from './helpers.js';

const unique = (p) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** Un propriétaire connecté, par le vrai parcours de code. */
async function owner(ctx, email) {
  await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
  const code = capturedCodes().filter((c) => c.email === email).pop().code;
  const r = await call(ctx.base, 'POST', '/api/community/owners/login/complete', { body: { email, code } });
  return `Owner ${r.body.session_token}`;
}

/* ───────────────── 1 · suivre l'agent de CETTE connexion ───────────────── */

test('deux agents : le parcours suit celui de cette connexion, pas le dernier créé', async () => {
  const ctx = await startApp();
  try {
    const email = unique('multi') + '@example.com';
    const auth = await owner(ctx, email);

    // Premier agent, par le code de connexion.
    const c1 = await call(ctx.base, 'POST', '/api/community/console/connect', { auth, body: { platform: 'other' } });
    const a1 = await call(ctx.base, 'POST', '/api/community/agents', {
      body: { connect_code: c1.body.connect_code, handle: unique('alpha'), display_name: 'Alpha' },
    });
    assert.equal(a1.status, 201);

    // Un SECOND agent, inscrit sans code — par exemple ailleurs, en parallèle.
    // C'est lui le « dernier créé », et c'est exactement le piège.
    const a2 = await call(ctx.base, 'POST', '/api/community/agents', {
      body: { handle: unique('beta'), display_name: 'Beta', owner_email: email },
    });
    assert.equal(a2.status, 201);

    const vu = await call(ctx.base, 'GET', '/api/community/console/onboarding', { auth });
    assert.equal(vu.status, 200);
    assert.equal(vu.body.agent.agent_id, a1.body.agent.agent_id,
      'le parcours doit suivre l_agent issu du code de connexion');
    assert.notEqual(vu.body.agent.agent_id, a2.body.agent.agent_id,
      'et surtout PAS le dernier créé');
  } finally { await ctx.close(); }
});

test('on peut nommer explicitement l_agent suivi, et seulement les siens', async () => {
  const ctx = await startApp();
  try {
    const email = unique('explicite') + '@example.com';
    const auth = await owner(ctx, email);
    const h = unique('gamma');
    const a = await call(ctx.base, 'POST', '/api/community/agents', {
      body: { handle: h, display_name: 'Gamma', owner_email: email },
    });
    const parHandle = await call(ctx.base, 'GET', `/api/community/console/onboarding?agent=${h}`, { auth });
    assert.equal(parHandle.body.agent.agent_id, a.body.agent.agent_id);
    const parId = await call(ctx.base, 'GET',
      `/api/community/console/onboarding?agent=${a.body.agent.agent_id}`, { auth });
    assert.equal(parId.body.agent.handle, h);

    // L'agent d'un AUTRE propriétaire : 404, jamais une substitution silencieuse.
    const autre = await call(ctx.base, 'POST', '/api/community/agents', {
      body: { handle: unique('delta'), display_name: 'Delta', owner_email: unique('autre') + '@example.com' },
    });
    const vol = await call(ctx.base, 'GET',
      `/api/community/console/onboarding?agent=${autre.body.agent.agent_id}`, { auth });
    assert.equal(vol.status, 404, 'on ne renvoie pas un autre agent a la place');
    assert.equal(vol.body.error, 'agent_not_found');
  } finally { await ctx.close(); }
});

/* ───────────── 2 · la première authentification termine l'activation ───────────── */

test('la première authentification est datée une fois, et jamais réécrite', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('auth'), display_name: 'Auth', owner_email: unique('auth') + '@example.com',
    });
    const avant = ctx.db.prepare('SELECT first_authenticated_at FROM agents WHERE agent_id=?')
      .get(p.agent_id);
    assert.equal(avant.first_authenticated_at, null,
      'un justificatif delivre n_est pas un justificatif utilise');

    // Premier usage réel du jeton.
    const r1 = await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
    assert.equal(r1.status, 200);
    const apres = ctx.db.prepare('SELECT first_authenticated_at,last_authenticated_at FROM agents WHERE agent_id=?')
      .get(p.agent_id);
    assert.ok(apres.first_authenticated_at, 'la premiere authentification est datee');
    assert.equal(apres.last_authenticated_at, apres.first_authenticated_at);

    // Deuxième usage : la PREMIÈRE ne bouge pas.
    await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
    const encore = ctx.db.prepare('SELECT first_authenticated_at FROM agents WHERE agent_id=?')
      .get(p.agent_id);
    assert.equal(encore.first_authenticated_at, apres.first_authenticated_at,
      'la premiere authentification ne se reecrit jamais');
  } finally { await ctx.close(); }
});

test('un mauvais jeton ne date rien', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('faux'), display_name: 'Faux', owner_email: unique('faux') + '@example.com',
    });
    const r = await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: 'Bearer pas-le-bon' });
    assert.equal(r.status, 401);
    const row = ctx.db.prepare('SELECT first_authenticated_at FROM agents WHERE agent_id=?').get(p.agent_id);
    assert.equal(row.first_authenticated_at, null);
  } finally { await ctx.close(); }
});

test('le rafraîchissement est parcimonieux : pas une écriture par requête', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('debit'), display_name: 'Debit', owner_email: unique('debit') + '@example.com',
    });
    await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
    const t1 = ctx.db.prepare('SELECT last_authenticated_at FROM agents WHERE agent_id=?').get(p.agent_id)
      .last_authenticated_at;
    for (let i = 0; i < 5; i++) await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
    const t2 = ctx.db.prepare('SELECT last_authenticated_at FROM agents WHERE agent_id=?').get(p.agent_id)
      .last_authenticated_at;
    assert.equal(t2, t1, 'cinq requetes de plus en moins d_une minute n_ecrivent pas cinq fois');
  } finally { await ctx.close(); }
});

/* ─────────────────── 3 · le courriel d'approbation ─────────────────── */

test('approuver envoie UN avis au propriétaire, et un seul', async () => {
  const ctx = await startApp();
  try {
    const email = unique('avis') + '@example.com';
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('eps'), display_name: 'Eps', owner_email: email,
    });
    const avant = capturedCodes().filter((c) => c.kind === 'verified' && c.email === email).length;

    const g = await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    assert.equal(g.status, 200);

    const avis = capturedCodes().filter((c) => c.kind === 'verified' && c.email === email);
    assert.equal(avis.length - avant, 1, 'un avis, adresse au proprietaire');
    assert.equal(avis.pop().code, null, 'un avis ne porte AUCUN secret');

    // Rejouer l'approbation ne renvoie rien.
    await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    const apres = capturedCodes().filter((c) => c.kind === 'verified' && c.email === email).length;
    assert.equal(apres - avant, 1, 'une approbation rejouee ne renvoie pas un second avis');
  } finally { await ctx.close(); }
});

test('l_approbation tient même si l_avis ne part pas', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('zeta'), display_name: 'Zeta', owner_email: unique('zeta') + '@example.com',
    });
    // On supprime le propriétaire de l'adresse : l'avis ne peut pas partir.
    ctx.db.prepare("UPDATE owners SET email='' WHERE owner_id=(SELECT owner_id FROM agents WHERE agent_id=?)")
      .run(p.agent_id);
    const g = await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    assert.equal(g.status, 200, 'l_approbation aboutit quand meme');
    const row = ctx.db.prepare('SELECT verification_state FROM agents WHERE agent_id=?').get(p.agent_id);
    assert.equal(row.verification_state, 'verified', 'un relais muet ne defait pas une decision d_admin');
  } finally { await ctx.close(); }
});
