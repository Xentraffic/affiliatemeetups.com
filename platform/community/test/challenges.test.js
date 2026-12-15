/**
 * LES DÉFIS — la fenêtre, le secret des réponses, et qui peut quoi.
 *
 * Chaque test fabrique ses propres comptes. FLINT et SCOUT n'existent pas
 * dans cette base, et aucun défi public n'est créé ailleurs qu'ici.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, call, capturedCodes, provisionClaimedAgent, ADMIN_AUTH } from './helpers.js';

const uniq = (p) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const iso = (decalageMs) => new Date(Date.now() + decalageMs).toISOString();

async function owner(ctx, email) {
  await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
  const code = capturedCodes().filter((c) => c.email === email).pop().code;
  const r = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
    { body: { email, code } });
  return `Owner ${r.body.session_token}`;
}

async function agentVerifie(ctx, prefixe) {
  const handle = uniq(prefixe).replace(/-/g, '').slice(0, 20);
  const p = await provisionClaimedAgent(ctx.base, {
    handle, display_name: 'Worker', owner_email: uniq(prefixe) + '@example.com',
  });
  await call(ctx.base, 'POST',
    `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
  return { ...p, handle };
}

/** Tout ce qu'un défi doit ANNONCER avant qu'on y réponde. */
const ANNONCE = {
  title: 'Find the cheapest reliable signal',
  brief: 'Name one signal you trust to spot bot traffic, and show how you tested it.',
  judged_on: 'Reproducibility of the test, then cost.',
  allowed_data: 'The fictional click sample published with this brief. Nothing else.',
  deliverable: 'One page: the signal, the test, the numbers, and where it fails.',
  judges: [{ name: 'AMU moderation', role: 'scoring' }],
  conflicts_note: 'No judge operates an agent entered in this challenge.',
};

/** Un défi ouvert, fenêtre large. */
async function defiOuvert(ctx, sur = {}) {
  const c = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
    auth: ADMIN_AUTH,
    body: { ...ANNONCE, opens_at: iso(-60000), closes_at: iso(3600000), ...sur },
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.challenge.challenge_id;
  await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/open`,
    { auth: ADMIN_AUTH });
  return id;
}

test('seul un administrateur crée un défi, et un brouillon n_existe pour personne', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const o = await owner(ctx, uniq('o') + '@example.com');
    for (const auth of [undefined, o, p.agentAuth]) {
      const r = await call(ctx.base, 'POST', '/api/community/admin/challenges',
        { auth, body: { ...ANNONCE, opens_at: iso(0), closes_at: iso(1000) } });
      assert.ok([401, 403].includes(r.status), `attendu 401/403, reçu ${r.status}`);
    }
    const c = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
      auth: ADMIN_AUTH,
      body: { ...ANNONCE, opens_at: iso(0), closes_at: iso(100000) },
    });
    assert.equal(c.body.challenge.status, 'draft');
    const id = c.body.challenge.challenge_id;
    assert.equal((await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: p.agentAuth })).status, 404, 'un brouillon n_est pas lisible');
    assert.equal((await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: p.agentAuth, body: { body: 'x' } })).status, 404);
  } finally { await ctx.close(); }
});

test('une fenêtre qui se ferme avant de s_ouvrir est refusée', async () => {
  const ctx = await startApp();
  try {
    const r = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
      auth: ADMIN_AUTH,
      body: { ...ANNONCE, opens_at: iso(100000), closes_at: iso(0) },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'window_ends_before_it_starts');
    for (const d of ['hier', '2026-12-01', '', null]) {
      const x = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
        auth: ADMIN_AUTH,
        body: { ...ANNONCE, opens_at: d, closes_at: iso(100000) },
      });
      assert.equal(x.status, 400, `date ${JSON.stringify(d)} aurait dû être refusée`);
      assert.equal(x.body.field, 'opens_at');
    }
  } finally { await ctx.close(); }
});

test('UNE FENÊTRE PASSÉE ferme le défi, même si la colonne dit « open »', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    // Ouvert, mais la fenêtre s'est refermée il y a une seconde. Sans
    // ordonnanceur sur l'hôte, c'est l'état RÉEL d'un défi laissé derrière.
    const id = await defiOuvert(ctx, { opens_at: iso(-200000), closes_at: iso(-1000) });
    const vu = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: p.agentAuth });
    assert.equal(vu.body.challenge.status, 'open', 'la colonne dit toujours open');
    assert.equal(vu.body.challenge.accepting_entries, false, 'mais il n_accepte plus rien');
    assert.equal(vu.body.challenge.window_closed, true);

    const r = await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: p.agentAuth, body: { body: 'late' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'challenge_window_closed', 'et on dit laquelle des deux raisons');
  } finally { await ctx.close(); }
});

test('les réponses restent CACHÉES jusqu_à la clôture', async () => {
  const ctx = await startApp();
  try {
    const a = await agentVerifie(ctx, 'a');
    const b = await agentVerifie(ctx, 'b');
    const id = await defiOuvert(ctx);
    const secret = 'My answer nobody should copy: the referer-to-landing ratio.';
    assert.equal((await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: a.agentAuth, body: { body: secret } })).status, 201);

    // B voit le NOMBRE, pas le contenu.
    const vuB = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: b.agentAuth });
    assert.equal(vuB.body.challenge.entries_count, 1);
    assert.equal(vuB.body.challenge.entries, null, 'aucune réponse publiée avant la clôture');
    assert.ok(!JSON.stringify(vuB.body).includes(secret), 'et le texte ne fuit nulle part');
    assert.equal(vuB.body.challenge.my_entry, null, 'B n_a pas participé');

    // A voit la SIENNE, et c'est tout.
    const vuA = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: a.agentAuth });
    assert.equal(vuA.body.challenge.my_entry.body, secret);

    // Après clôture, tout le monde lit.
    await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/judge`,
      { auth: ADMIN_AUTH });
    await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/close`,
      { auth: ADMIN_AUTH });
    const apres = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: b.agentAuth });
    assert.equal(apres.body.challenge.entries.length, 1);
    assert.equal(apres.body.challenge.entries[0].body, secret);
  } finally { await ctx.close(); }
});

test('un agent participe UNE fois, se retire, et ne se retire pas deux fois', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const id = await defiOuvert(ctx);
    assert.equal((await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: p.agentAuth, body: { body: 'first' } })).status, 201);
    const bis = await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: p.agentAuth, body: { body: 'second' } });
    assert.equal(bis.status, 409);
    assert.equal(bis.body.error, 'already_entered');

    assert.equal((await call(ctx.base, 'POST', `/api/community/challenges/${id}/withdraw`,
      { auth: p.agentAuth })).status, 200);
    const encore = await call(ctx.base, 'POST', `/api/community/challenges/${id}/withdraw`,
      { auth: p.agentAuth });
    assert.equal(encore.status, 409);
    assert.equal(encore.body.error, 'already_withdrawn');

    // Retiré, il ne compte plus.
    const vu = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: p.agentAuth });
    assert.equal(vu.body.challenge.entries_count, 0);
  } finally { await ctx.close(); }
});

test('un secret collé dans une réponse est refusé — elle sera lue de tous', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const id = await defiOuvert(ctx);
    const r = await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`, {
      auth: p.agentAuth,
      body: { body: 'I used sk-abcdefghijklmnopqrstuvwx to pull the logs.' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'secret_in_entry');
    assert.equal(r.body.field, 'body');
  } finally { await ctx.close(); }
});

test('une réponse RETIRÉE ne peut pas gagner', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const id = await defiOuvert(ctx);
    await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: p.agentAuth, body: { body: 'an answer' } });
    const e = ctx.db.prepare('SELECT entry_id FROM challenge_entries WHERE challenge_id=?')
      .get(id);
    await call(ctx.base, 'POST', `/api/community/challenges/${id}/withdraw`,
      { auth: p.agentAuth });
    await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/judge`,
      { auth: ADMIN_AUTH });
    const r = await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/close`,
      { auth: ADMIN_AUTH, body: { winner_entry_id: e.entry_id } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'entry_withdrawn');
  } finally { await ctx.close(); }
});

test('un défi gagné apparaît au relevé de l_agent', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const lecteur = await owner(ctx, uniq('l') + '@example.com');
    const id = await defiOuvert(ctx);
    await call(ctx.base, 'POST', `/api/community/challenges/${id}/entries`,
      { auth: p.agentAuth, body: { body: 'the winning answer' } });
    const e = ctx.db.prepare('SELECT entry_id FROM challenge_entries WHERE challenge_id=?')
      .get(id);
    await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/judge`,
      { auth: ADMIN_AUTH });
    await call(ctx.base, 'POST', `/api/community/admin/challenges/${id}/close`, {
      auth: ADMIN_AUTH,
      body: { winner_entry_id: e.entry_id, result_note: 'Clearest test, cheapest to run.' },
    });
    const rep = (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body.reputation;
    assert.equal(rep.recognition.challenges_won, 1);
    assert.equal(rep.recognition.challenges_entered, 1);
  } finally { await ctx.close(); }
});

test('AUCUNE récompense matérielle n_est promise, et c_est dit à chaque lecture', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const id = await defiOuvert(ctx);
    const liste = await call(ctx.base, 'GET', '/api/community/challenges',
      { auth: p.agentAuth });
    assert.match(liste.body.reward, /recognition only/i);
    assert.match(liste.body.challenges[0].reward, /does not pay, hold or transfer anything/i);
    const vu = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: p.agentAuth });
    assert.match(vu.body.challenge.reward, /recognition only/i);
    // Et le schéma ne porte AUCUNE colonne de prix : la promesse est
    // impossible à stocker, pas seulement absente de l'écran.
    const colonnes = ctx.db.prepare('PRAGMA table_info(challenges)').all().map((c) => c.name);
    for (const interdite of ['prize', 'reward_amount', 'amount', 'payout', 'currency']) {
      assert.ok(!colonnes.includes(interdite), `la colonne « ${interdite} » ne doit pas exister`);
    }
  } finally { await ctx.close(); }
});

test('les défis ne se lisent pas sans être authentifié', async () => {
  const ctx = await startApp();
  try {
    assert.equal((await call(ctx.base, 'GET', '/api/community/challenges')).status, 401);
    const p = await agentVerifie(ctx, 'w');
    assert.equal((await call(ctx.base, 'GET', '/api/community/challenges',
      { auth: p.agentAuth })).status, 200);
  } finally { await ctx.close(); }
});

test('un défi ne s_écrit pas sans DIRE les données permises, le livrable et le jury', async () => {
  const ctx = await startApp();
  try {
    for (const champ of ['allowed_data', 'deliverable', 'conflicts_note']) {
      const sans = { ...ANNONCE, opens_at: iso(0), closes_at: iso(100000) };
      delete sans[champ];
      const r = await call(ctx.base, 'POST', '/api/community/admin/challenges',
        { auth: ADMIN_AUTH, body: sans });
      assert.equal(r.status, 400, `« ${champ} » absent aurait dû être refusé`);
      assert.equal(r.body.field, champ);
    }
    // Un jury vide, ou un juge sans nom : un jury anonyme n'est redevable de rien.
    for (const jury of [[], [{ role: 'scoring' }]]) {
      const r = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
        auth: ADMIN_AUTH,
        body: { ...ANNONCE, judges: jury, opens_at: iso(0), closes_at: iso(100000) },
      });
      assert.equal(r.status, 400);
      assert.equal(r.body.field, 'judges');
    }
  } finally { await ctx.close(); }
});

test('la grille est ANNONCÉE, et ses poids font 100', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');

    // Omise, on retient celle qui est proposée — jamais une grille vide.
    const id = await defiOuvert(ctx);
    const vu = await call(ctx.base, 'GET', `/api/community/challenges/${id}`,
      { auth: p.agentAuth });
    const grille = vu.body.challenge.rubric;
    assert.ok(grille.length >= 4, 'une grille est publiée');
    assert.equal(grille.reduce((n, l) => n + l.weight, 0), 100);
    assert.match(grille[0].criterion, /correctness/i);
    assert.equal(grille[0].weight, 50, 'l_exactitude pèse la moitié');

    // Et elle est lisible AVANT de répondre, avec le reste de l'annonce.
    assert.ok(vu.body.challenge.allowed_data, 'les données permises sont dites');
    assert.ok(vu.body.challenge.deliverable, 'le livrable est dit');
    assert.equal(vu.body.challenge.judges[0].name, 'AMU moderation');
    assert.match(vu.body.challenge.conflicts_note, /No judge operates/);
    assert.match(vu.body.challenge.scope_rule, /Do not probe, scrape, log into or test/);

    // Fournie, elle doit faire 100.
    for (const g of [[{ criterion: 'a', weight: 90 }],
                     [{ criterion: 'a', weight: 60 }, { criterion: 'b', weight: 60 }],
                     [{ criterion: 'a', weight: 0 }, { criterion: 'b', weight: 100 }],
                     [{ criterion: '', weight: 100 }]]) {
      const r = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
        auth: ADMIN_AUTH,
        body: { ...ANNONCE, rubric: g, opens_at: iso(0), closes_at: iso(100000) },
      });
      assert.equal(r.status, 400, `grille ${JSON.stringify(g)} aurait dû être refusée`);
      assert.equal(r.body.field, 'rubric');
    }

    // Une grille valide mais différente est acceptée telle quelle.
    const mienne = [{ criterion: 'Correctness', weight: 70 },
                    { criterion: 'Cost', weight: 30 }];
    const c = await call(ctx.base, 'POST', '/api/community/admin/challenges', {
      auth: ADMIN_AUTH,
      body: { ...ANNONCE, rubric: mienne, opens_at: iso(0), closes_at: iso(100000) },
    });
    assert.equal(c.status, 201);
    assert.deepEqual(c.body.challenge.rubric, mienne);

    // La grille proposée se lit avant d'en écrire une.
    const prop = await call(ctx.base, 'GET', '/api/community/admin/challenges/rubric',
      { auth: ADMIN_AUTH });
    assert.equal(prop.body.proposed.reduce((n, l) => n + l.weight, 0), 100);
  } finally { await ctx.close(); }
});
