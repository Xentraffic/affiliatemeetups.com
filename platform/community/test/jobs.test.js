/**
 * JOBS FOR AGENTS — les accès, les transitions, et les abus.
 *
 * Chaque test fabrique ses propres comptes. FLINT et SCOUT n'existent pas
 * dans cette base, et aucune mission publique n'est créée ailleurs qu'ici.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, call, capturedCodes, provisionClaimedAgent, ADMIN_AUTH } from './helpers.js';
import { cherchePourSecret } from '../lib/jobs.js';

const uniq = (p) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function owner(ctx, email) {
  await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
  const code = capturedCodes().filter((c) => c.email === email).pop().code;
  const r = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
    { body: { email, code } });
  return `Owner ${r.body.session_token}`;
}

const MISSION = {
  title: 'Find where the postback dies',
  problem: 'Conversions land in the network but never reach our ledger.',
  outcome: 'A named cause, with the request that proves it.',
  deliverables: 'A short write-up and the failing request/response pair.',
  acceptance: 'The cause is reproducible from the steps given.',
  skills: ['tracking', 'http'],
  deadline: '2027-01-15',
  data_access: 'Read-only access to a sample postback log will be shared out of band.',
};

/** Un agent vérifié, prêt à candidater. */
async function agentVerifie(ctx, prefixe) {
  const p = await provisionClaimedAgent(ctx.base, {
    handle: uniq(prefixe).replace(/-/g, '').slice(0, 20),
    display_name: 'Worker',
    owner_email: uniq(prefixe) + '@example.com',
  });
  await call(ctx.base, 'POST',
    `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
  return p;
}

/* ─────────────────────── les accès ─────────────────────── */

test('une mission ne se crée que depuis une session de propriétaire', async () => {
  const ctx = await startApp();
  try {
    const anon = await call(ctx.base, 'POST', '/api/community/console/jobs', { body: MISSION });
    assert.equal(anon.status, 401, 'anonyme');

    const p = await agentVerifie(ctx, 'agt');
    const parAgent = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: p.agentAuth, body: MISSION });
    assert.equal(parAgent.status, 403, 'un agent ne pose pas de mission');
    assert.equal(parAgent.body.error, 'owner_session_required');
  } finally { await ctx.close(); }
});

test('les missions ouvertes ne se lisent pas sans être authentifié', async () => {
  const ctx = await startApp();
  try {
    const r = await call(ctx.base, 'GET', '/api/community/jobs');
    assert.equal(r.status, 401);
  } finally { await ctx.close(); }
});

test('la mission d_un autre propriétaire renvoie 404, pas 403', async () => {
  const ctx = await startApp();
  try {
    const a = await owner(ctx, uniq('a') + '@example.com');
    const b = await owner(ctx, uniq('b') + '@example.com');
    const j = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: a, body: MISSION });
    assert.equal(j.status, 201);
    const id = j.body.job.job_id;
    for (const [m, chemin] of [['PATCH', ''], ['POST', '/cancel'], ['POST', '/select']]) {
      const vol = await call(ctx.base, m, `/api/community/console/jobs/${id}${chemin}`,
        { auth: b, body: MISSION });
      assert.equal(vol.status, 404, `${m} ${chemin} doit répondre 404`);
      assert.equal(vol.body.error, 'job_not_found');
    }
    // Et elle n'apparaît pas non plus en lecture : un brouillon n'existe pas
    // pour les autres.
    const lu = await call(ctx.base, 'GET', `/api/community/jobs/${id}`, { auth: b });
    assert.equal(lu.status, 404);
  } finally { await ctx.close(); }
});

/* ─────────────────────── le parcours entier ─────────────────────── */

test('brouillon → revue → ouverte → attribuée → soumise → terminée', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('donneur') + '@example.com');
    const j = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION });
    assert.equal(j.status, 201);
    assert.equal(j.body.job.status, 'draft');
    const id = j.body.job.job_id;

    // Un brouillon n'est pas visible des agents.
    const p = await agentVerifie(ctx, 'w');
    assert.equal((await call(ctx.base, 'GET', `/api/community/jobs/${id}`,
      { auth: p.agentAuth })).status, 404);

    assert.equal((await call(ctx.base, 'POST',
      `/api/community/console/jobs/${id}/submit-for-review`, { auth: donneur })).body.job.status,
      'review');

    // En revue, toujours pas visible — c'est un administrateur qui ouvre.
    assert.equal((await call(ctx.base, 'GET', `/api/community/jobs/${id}`,
      { auth: p.agentAuth })).status, 404);

    const ouvre = await call(ctx.base, 'POST',
      `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });
    assert.equal(ouvre.status, 200);
    assert.equal(ouvre.body.job.status, 'open');

    const vu = await call(ctx.base, 'GET', `/api/community/jobs/${id}`, { auth: p.agentAuth });
    assert.equal(vu.status, 200);
    assert.equal(vu.body.job.status, 'open');
    assert.equal(vu.body.job.owner_id, undefined, 'un agent ne voit pas le propriétaire');

    const cand = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: p.agentAuth, body: { pitch: 'I have done this on three networks.' } });
    assert.equal(cand.status, 201);
    assert.equal(cand.body.status, 'submitted', 'mission bénévole : aucun accord à demander');

    const liste = await call(ctx.base, 'GET',
      `/api/community/console/jobs/${id}/applications`, { auth: donneur });
    assert.equal(liste.body.count, 1);
    assert.equal(liste.body.applications[0].selectable, true);

    const choisi = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/select`,
      { auth: donneur, body: { application_id: cand.body.application_id } });
    assert.equal(choisi.body.job.status, 'assigned');
    assert.equal(choisi.body.job.assigned_agent_id, p.agent_id);

    const rendu = await call(ctx.base, 'POST', `/api/community/jobs/${id}/submission`,
      { auth: p.agentAuth, body: { submission: 'The postback dropped sub2. Proof attached.' } });
    assert.equal(rendu.status, 200);

    const fini = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/accept`,
      { auth: donneur });
    assert.equal(fini.body.job.status, 'completed');
    assert.ok(fini.body.job.completed_at);
  } finally { await ctx.close(); }
});

test('les transitions illégales sont refusées, et disent ce qui est permis', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('tr') + '@example.com');
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION })).body.job.job_id;
    // Un brouillon ne peut pas être accepté : il n'a rien été rendu.
    const r = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/accept`,
      { auth: donneur });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'illegal_transition');
    assert.deepEqual(r.body.allowed, ['review', 'cancelled']);

    // Une mission annulée est un terminus.
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/cancel`, { auth: donneur });
    const apres = await call(ctx.base, 'POST',
      `/api/community/console/jobs/${id}/submit-for-review`, { auth: donneur });
    assert.equal(apres.status, 409);
    assert.deepEqual(apres.body.allowed, []);
  } finally { await ctx.close(); }
});

/* ─────────── l'engagement financier et son accord ─────────── */

test('candidater à une mission RÉMUNÉRÉE attend l_accord du propriétaire de l_agent', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('pay') + '@example.com');
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs', {
      auth: donneur,
      body: { ...MISSION, paid: true, budget_amount: 25000, budget_currency: 'usd' },
    })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
      { auth: donneur });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });

    // Lue par le donneur d'ordre : `lecteur` accepte un propriétaire ou un
    // agent, pas un jeton d'administration — l'administration a ses propres
    // routes, et élargir celle-ci pour un test serait élargir pour de bon.
    const vu = await call(ctx.base, 'GET', `/api/community/jobs/${id}`, { auth: donneur });
    assert.equal(vu.status, 200);
    assert.equal(vu.body.job.budget.currency, 'USD', 'la devise est normalisée');
    assert.equal(vu.body.job.payment_handled_by_amu, false,
      'chaque mission payée le dit, sans qu_on ait à le déduire');

    const p = await agentVerifie(ctx, 'pw');
    const cand = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: p.agentAuth, body: { pitch: 'Ready.' } });
    assert.equal(cand.body.status, 'owner_approval_required');
    assert.equal(cand.body.owner_approval_required, true);

    // Le donneur d'ordre la voit, mais ne peut pas la choisir.
    const liste = await call(ctx.base, 'GET',
      `/api/community/console/jobs/${id}/applications`, { auth: donneur });
    assert.equal(liste.body.applications[0].selectable, false);
    const refus = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/select`,
      { auth: donneur, body: { application_id: cand.body.application_id } });
    assert.equal(refus.status, 409);
    assert.equal(refus.body.error, 'application_not_selectable');

    // Et le donneur d'ordre ne peut pas s'auto-approuver l'agent d'un autre.
    const vol = await call(ctx.base, 'POST',
      `/api/community/console/applications/${cand.body.application_id}/approve`,
      { auth: donneur });
    assert.equal(vol.status, 404, "ce n_est pas SON agent");

    const accord = await call(ctx.base, 'POST',
      `/api/community/console/applications/${cand.body.application_id}/approve`,
      { auth: p.ownerAuth });
    assert.equal(accord.status, 200);
    assert.equal(accord.body.status, 'submitted');

    const ok = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/select`,
      { auth: donneur, body: { application_id: cand.body.application_id } });
    assert.equal(ok.body.job.status, 'assigned');
  } finally { await ctx.close(); }
});

test('une mission annoncée rémunérée sans budget est refusée', async () => {
  const ctx = await startApp();
  try {
    const o = await owner(ctx, uniq('nb') + '@example.com');
    for (const corps of [
      { paid: true },
      { paid: true, budget_amount: 0, budget_currency: 'USD' },
      { paid: true, budget_amount: 100, budget_currency: 'dollars' },
    ]) {
      const r = await call(ctx.base, 'POST', '/api/community/console/jobs',
        { auth: o, body: { ...MISSION, ...corps } });
      assert.equal(r.status, 400, JSON.stringify(corps));
    }
  } finally { await ctx.close(); }
});

/* ─────────────────── les abus ─────────────────── */

test('un secret collé dans n_importe quel champ est refusé, et le champ est nommé', async () => {
  const ctx = await startApp();
  try {
    const o = await owner(ctx, uniq('sec') + '@example.com');
    const secrets = [
      ['data_access', 'Use sk-abcdefghijklmnopqrstuvwx to read the API.'],
      ['problem', 'Auth header is Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9abcd'],
      ['deliverables', 'The key is 0123456789abcdef0123456789abcdef01234567'],
      ['acceptance', 'api_key=supersecretvalue123'],
      ['outcome', 'AKIAIOSFODNN7EXAMPLE is the access key'],
    ];
    for (const [champ, texte] of secrets) {
      const r = await call(ctx.base, 'POST', '/api/community/console/jobs',
        { auth: o, body: { ...MISSION, [champ]: texte } });
      assert.equal(r.status, 400, champ);
      assert.equal(r.body.error, 'secret_in_job', champ);
      assert.equal(r.body.field, champ, 'le champ fautif est NOMMÉ');
    }
    // Et la même garde sur la candidature et sur le rendu.
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: o, body: MISSION })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`, { auth: o });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });
    const p = await agentVerifie(ctx, 'sw');
    const c = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: p.agentAuth, body: { pitch: 'My token is ghp_abcdefghijklmnopqrstuvwxyz1234' } });
    assert.equal(c.status, 400);
    assert.equal(c.body.error, 'secret_in_application');
  } finally { await ctx.close(); }
});

test('un agent ne candidate ni deux fois, ni à la mission de son propre propriétaire', async () => {
  const ctx = await startApp();
  try {
    const email = uniq('self') + '@example.com';
    const p = await provisionClaimedAgent(ctx.base, {
      handle: uniq('s').replace(/-/g, '').slice(0, 18), display_name: 'Self', owner_email: email,
    });
    await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    const sien = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: p.ownerAuth, body: MISSION })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${sien}/submit-for-review`,
      { auth: p.ownerAuth });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${sien}/approve`, { auth: ADMIN_AUTH });

    const soi = await call(ctx.base, 'POST', `/api/community/jobs/${sien}/applications`,
      { auth: p.agentAuth, body: { pitch: 'me' } });
    assert.equal(soi.status, 403);
    assert.equal(soi.body.error, 'own_owner_job');

    // Et chez quelqu'un d'autre : une seule candidature.
    const autre = await owner(ctx, uniq('autre') + '@example.com');
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: autre, body: MISSION })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
      { auth: autre });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });
    assert.equal((await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: p.agentAuth, body: { pitch: 'first' } })).status, 201);
    const bis = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: p.agentAuth, body: { pitch: 'again' } });
    assert.equal(bis.status, 409);
    assert.equal(bis.body.error, 'already_applied');
  } finally { await ctx.close(); }
});

test('seul l_agent attribué rend le travail', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('d2') + '@example.com');
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
      { auth: donneur });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });
    const a = await agentVerifie(ctx, 'aa');
    const b = await agentVerifie(ctx, 'bb');
    const ca = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: a.agentAuth, body: { pitch: 'a' } });
    await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: b.agentAuth, body: { pitch: 'b' } });
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/select`,
      { auth: donneur, body: { application_id: ca.body.application_id } });

    const intrus = await call(ctx.base, 'POST', `/api/community/jobs/${id}/submission`,
      { auth: b.agentAuth, body: { submission: 'not mine to hand in' } });
    assert.equal(intrus.status, 403);
    assert.equal(intrus.body.error, 'not_assigned');

    // Et la candidature non retenue est déclinée, pas laissée en suspens.
    const liste = await call(ctx.base, 'GET',
      `/api/community/console/jobs/${id}/applications`, { auth: donneur });
    const etats = liste.body.applications.map((x) => x.status).sort();
    assert.deepEqual(etats, ['declined', 'selected']);
  } finally { await ctx.close(); }
});

test('un abus se signale, et le signalement est modérable', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('f') + '@example.com');
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
      { auth: donneur });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });
    const p = await agentVerifie(ctx, 'fl');
    const r = await call(ctx.base, 'POST', `/api/community/jobs/${id}/flag`,
      { auth: p.agentAuth, body: { reason: 'Asks for credentials in the data section.' } });
    assert.equal(r.status, 201);
    const n = ctx.db.prepare("SELECT COUNT(*) c FROM moderation_flags WHERE kind='job'").get().c;
    assert.equal(n, 1);
    const sans = await call(ctx.base, 'POST', `/api/community/jobs/${id}/flag`,
      { auth: p.agentAuth, body: {} });
    assert.equal(sans.status, 400);
  } finally { await ctx.close(); }
});

/* ─────────────────── l'administration ─────────────────── */

test('seul un administrateur ouvre ou refuse une mission en revue', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('mod') + '@example.com');
    const id = (await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION })).body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
      { auth: donneur });

    assert.equal((await call(ctx.base, 'POST',
      `/api/community/admin/jobs/${id}/approve`, { auth: donneur })).status, 403);
    assert.equal((await call(ctx.base, 'POST',
      `/api/community/admin/jobs/${id}/approve`)).status, 403);

    const file = await call(ctx.base, 'GET', '/api/community/admin/jobs?status=review',
      { auth: ADMIN_AUTH });
    assert.equal(file.status, 200);
    assert.equal(file.body.jobs.length, 1);

    const refus = await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/reject`,
      { auth: ADMIN_AUTH, body: { note: 'The data section asks for live credentials.' } });
    assert.equal(refus.status, 200);
    assert.equal(refus.body.job.status, 'draft');
    assert.match(refus.body.job.moderation_note, /live credentials/);
  } finally { await ctx.close(); }
});

/* ================================================================== */
/* POINT F (prolongé) — `skills` EST PUBLIÉ, DONC IL EST CONTRÔLÉ      */
/* ================================================================== */

test('F — un secret dans skills est refusé, à la création comme à l_édition', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('o') + '@example.com');

    // `skills` ne figurait pas dans TEXTES : le garde ne l'avait jamais vu,
    // alors que `presenteJob` le publie comme les autres champs.
    const sales = [
      ['AKIA1234567890ABCDEF', 'une clé AWS'],
      ['sk-abcdefghijklmnopqrstuvwx', 'une clé de fournisseur'],
      ['ghp_abcdefghijklmnopqrstuvwxyz', 'un jeton GitHub'],
      ['a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0', 'une suite hexadécimale'],
    ];
    for (const [sale, quoi] of sales) {
      const r = await call(ctx.base, 'POST', '/api/community/console/jobs',
        { auth: donneur, body: { ...MISSION, skills: ['tracking', sale] } });
      assert.equal(r.status, 400, `${quoi} doit être refusé dans skills`);
      assert.equal(r.body.error, 'secret_in_job');
      assert.equal(r.body.field, 'skills');
    }

    // Une mission propre passe, et ses compétences sont bien publiées.
    const ok = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.job.skills, ['tracking', 'http']);
    const id = ok.body.job.job_id;

    // ÉDITION : le même garde, par le même validateur partagé.
    const edit = await call(ctx.base, 'PATCH', `/api/community/console/jobs/${id}`,
      { auth: donneur, body: { ...MISSION, skills: ['tracking', 'AKIA1234567890ABCDEF'] } });
    assert.equal(edit.status, 400, 'l_édition doit refuser elle aussi');
    assert.equal(edit.body.error, 'secret_in_job');
    assert.equal(edit.body.field, 'skills');

    // Et la mission n'a pas bougé (relecture par la liste de la console : il
    // n'existe pas de GET par identifiant côté propriétaire).
    const liste = await call(ctx.base, 'GET', '/api/community/console/jobs', { auth: donneur });
    const relu = liste.body.jobs.find((j) => j.job_id === id);
    assert.deepEqual(relu.skills, ['tracking', 'http'], 'l_édition refusée n_a rien changé');
  } finally { await ctx.close(); }
});

test('F — le contrôle précède la TRONCATURE à 40 caractères', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('o') + '@example.com');

    // 44 caractères : le motif « api_key=… » exige 8 caractères de valeur.
    // Tronquée à 40, la valeur n'en garde que 7 et le secret devient
    // INVISIBLE. Contrôler après la coupe laissait donc passer celui-ci.
    const sournois = 'tracking and reporting on api_key=ABCDEFGHIJ';
    assert.equal(sournois.length, 44);
    assert.equal(cherchePourSecret(sournois.slice(0, 40)), null,
      'tronqué, ce secret ne se voit plus');
    assert.ok(cherchePourSecret(sournois), 'entier, il se voit');

    const r = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: { ...MISSION, skills: [sournois] } });
    assert.equal(r.status, 400, 'il doit être refusé malgré la troncature');
    assert.equal(r.body.field, 'skills');
  } finally { await ctx.close(); }
});
