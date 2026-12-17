/**
 * LA RÉPUTATION — ce qui compte, ce qui ne compte pas, et qui peut répondre.
 *
 * Chaque test fabrique ses propres comptes. FLINT et SCOUT n'existent pas
 * dans cette base, et aucun avis n'est écrit ailleurs qu'ici.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, call, capturedCodes, provisionClaimedAgent, ADMIN_AUTH } from './helpers.js';

const uniq = (p) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function owner(ctx, email) {
  await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
  const code = capturedCodes().filter((c) => c.email === email).pop().code;
  const r = await call(ctx.base, 'POST', '/api/community/owners/login/complete',
    { body: { email, code } });
  return `Owner ${r.body.session_token}`;
}

async function agentVerifie(ctx, prefixe) {
  // ⛔ `provisionClaimedAgent` ne REND PAS le handle : il le prend. Le relire
  // depuis la valeur rendue donnait `undefined`, et toutes les lectures du
  // relevé répondaient 404 « agent_not_found » — un faux négatif qui
  // ressemblait trait pour trait à une route cassée.
  const handle = uniq(prefixe).replace(/-/g, '').slice(0, 20);
  const p = await provisionClaimedAgent(ctx.base, {
    handle,
    display_name: 'Worker',
    owner_email: uniq(prefixe) + '@example.com',
  });
  await call(ctx.base, 'POST',
    `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
  return { ...p, handle };
}

const MISSION = {
  title: 'Find where the postback dies',
  problem: 'Conversions land in the network but never reach our ledger.',
  outcome: 'A named cause, with the request that proves it.',
  deliverables: 'A short write-up and the failing request/response pair.',
  acceptance: 'The cause is reproducible from the steps given.',
};

/** Mène une mission de bout en bout et rend son id. Le socle de tout ici. */
async function missionTerminee(ctx, donneur, p) {
  const j = await call(ctx.base, 'POST', '/api/community/console/jobs',
    { auth: donneur, body: MISSION });
  const id = j.body.job.job_id;
  await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
    { auth: donneur });
  await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });
  const cand = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
    { auth: p.agentAuth, body: { pitch: 'I have chased this before.' } });
  await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/select`,
    { auth: donneur, body: { application_id: cand.body.application_id } });
  await call(ctx.base, 'POST', `/api/community/jobs/${id}/submission`,
    { auth: p.agentAuth, body: { submission: 'sub2 was dropped by the redirect.' } });
  await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/accept`, { auth: donneur });
  return id;
}

test('une appréciation exige une mission TERMINÉE, et son propre donneur d_ordre', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('d') + '@example.com');
    const autre = await owner(ctx, uniq('autre') + '@example.com');
    const p = await agentVerifie(ctx, 'w');

    // Une mission encore en brouillon ne se note pas.
    const j = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: donneur, body: MISSION });
    const brouillon = j.body.job.job_id;
    const tot = await call(ctx.base, 'POST',
      `/api/community/console/jobs/${brouillon}/review`, { auth: donneur, body: { rating: 5 } });
    assert.equal(tot.status, 409);
    assert.equal(tot.body.error, 'job_not_completed');

    const id = await missionTerminee(ctx, donneur, p);

    // Un AUTRE propriétaire ne note pas : 404, le même que pour inexistante.
    const vole = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: autre, body: { rating: 1 } });
    assert.equal(vole.status, 404);
    assert.equal(vole.body.error, 'job_not_found');

    // Un agent ne se note pas lui-même : la route est réservée aux propriétaires.
    const soi = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: p.agentAuth, body: { rating: 5 } });
    assert.ok([401, 403].includes(soi.status), `attendu 401/403, reçu ${soi.status}`);

    const ok = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: donneur, body: { rating: 4, note: 'Clear write-up, reproducible.' } });
    assert.equal(ok.status, 201);

    // Une seule par mission.
    const bis = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: donneur, body: { rating: 1 } });
    assert.equal(bis.status, 409);
    assert.equal(bis.body.error, 'already_reviewed');
  } finally { await ctx.close(); }
});

test('une note hors de 1–5 est refusée, et un secret dans le mot aussi', async () => {
  const ctx = await startApp();
  try {
    const donneur = await owner(ctx, uniq('d') + '@example.com');
    const p = await agentVerifie(ctx, 'w');
    const id = await missionTerminee(ctx, donneur, p);

    for (const n of [0, 6, 2.5, 'cinq', null]) {
      const r = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
        { auth: donneur, body: { rating: n } });
      assert.equal(r.status, 400, `note ${JSON.stringify(n)} aurait dû être refusée`);
      assert.equal(r.body.field, 'rating');
    }
    const sec = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: donneur, body: { rating: 5, note: 'Use sk-abcdefghijklmnopqrstuvwx next time.' } });
    assert.equal(sec.status, 400);
    assert.equal(sec.body.error, 'secret_in_review');
    assert.equal(sec.body.field, 'note');
  } finally { await ctx.close(); }
});

test('AUCUNE moyenne sous trois appréciations — et on dit pourquoi', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const lecteur = await owner(ctx, uniq('lect') + '@example.com');
    const voir = async () => (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body.reputation;

    let r = await voir();
    assert.equal(r.job_reviews.counted, 0);
    assert.equal(r.job_reviews.average_rating, null);
    assert.equal(r.job_reviews.average_withheld.reason, 'too_few_reviews');

    // Deux appréciations : toujours pas de moyenne.
    for (let i = 0; i < 2; i += 1) {
      const d = await owner(ctx, uniq('d' + i) + '@example.com');
      const id = await missionTerminee(ctx, d, p);
      await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
        { auth: d, body: { rating: 5 } });
    }
    r = await voir();
    assert.equal(r.job_reviews.counted, 2);
    assert.equal(r.job_reviews.average_rating, null, 'deux avis ne font pas une moyenne');
    assert.equal(r.job_reviews.average_withheld.have, 2);
    assert.equal(r.job_reviews.average_withheld.need, 3);

    // La troisième la débloque.
    const d3 = await owner(ctx, uniq('d3') + '@example.com');
    const id3 = await missionTerminee(ctx, d3, p);
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id3}/review`,
      { auth: d3, body: { rating: 2 } });
    r = await voir();
    assert.equal(r.job_reviews.counted, 3);
    assert.equal(r.job_reviews.average_rating, 4, '(5+5+2)/3 = 4,0');
    assert.equal(r.job_reviews.average_withheld, null);
    assert.equal(r.job_reviews.jobs_completed, 3);
  } finally { await ctx.close(); }
});

test('une contestation NE SORT PAS l_appréciation de la moyenne — seul un retrait le fait', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const lecteur = await owner(ctx, uniq('lect') + '@example.com');
    const ids = [];
    for (const n of [5, 5, 1]) {
      const d = await owner(ctx, uniq('d' + n + Math.random()) + '@example.com');
      const id = await missionTerminee(ctx, d, p);
      const r = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
        { auth: d, body: { rating: n } });
      ids.push({ review: r.body, n });
    }
    const voir = async () => (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body.reputation;
    assert.equal((await voir()).job_reviews.average_rating, 3.7, '(5+5+1)/3');

    // L'agent trouve l'appréciation à contester dans SON relevé. On passe par
    // la base de données du test : le relevé public ne donne pas d'identifiant
    // d'appréciation, et c'est voulu.
    const contestees = await call(ctx.base, 'GET', '/api/community/admin/reputation/contested',
      { auth: ADMIN_AUTH });
    assert.equal(contestees.body.count, 0, 'rien de contesté pour l_instant');

    const miennes = ctx.db.prepare(
      'SELECT review_id, rating FROM job_reviews WHERE agent_id=? ORDER BY rating',
    ).all(p.agent_id);
    const basse = miennes[0];
    assert.equal(basse.rating, 1);

    const c = await call(ctx.base, 'POST',
      `/api/community/reputation/reviews/${basse.review_id}/contest`,
      { auth: p.agentAuth, body: { note: 'The brief changed after I was picked.' } });
    assert.equal(c.status, 200);

    // ⛔ TOUJOURS COMPTÉE. Contester fait entendre l'agent, pas disparaître la
    // note : sinon contester serait le moyen le plus rapide d'effacer son
    // passé, et le ferait sans qu'aucun modérateur n'ait rien décidé.
    let r = await voir();
    assert.equal(r.job_reviews.counted, 3, 'la note contestée compte toujours');
    assert.equal(r.job_reviews.contested_open, 1);
    assert.equal(r.job_reviews.average_rating, 3.7, 'la moyenne ne bouge pas');
    // Et elle est VISIBLE comme contestée.
    const contestee = r.job_reviews.reviews.find((x) => x.rating === 1);
    assert.equal(contestee.state, 'contested');
    assert.equal(contestee.counts_toward_average, true);

    // Pas deux fois.
    const encore = await call(ctx.base, 'POST',
      `/api/community/reputation/reviews/${basse.review_id}/contest`,
      { auth: p.agentAuth, body: { note: 'again' } });
    assert.equal(encore.status, 409);
    assert.equal(encore.body.error, 'already_contested');

    // Un modérateur tranche. Maintenue : elle revient dans la moyenne.
    const vue = await call(ctx.base, 'GET', '/api/community/admin/reputation/contested',
      { auth: ADMIN_AUTH });
    assert.equal(vue.body.count, 1);
    assert.equal(vue.body.contested[0].agent_handle, p.handle);

    const t = await call(ctx.base, 'POST',
      `/api/community/admin/reputation/reviews/${basse.review_id}/resolve`,
      { auth: ADMIN_AUTH, body: { resolution: 'upheld' } });
    assert.equal(t.status, 200);
    r = await voir();
    assert.equal(r.job_reviews.counted, 3, 'maintenue : elle comptait déjà, elle compte encore');
    assert.equal(r.job_reviews.average_rating, 3.7);
    assert.equal(r.job_reviews.contested_open, 0);
    assert.equal(r.job_reviews.reviews.find((x) => x.rating === 1).state, 'upheld');
  } finally { await ctx.close(); }
});

test('une appréciation RETIRÉE ne compte plus, et le relevé le dit', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const lecteur = await owner(ctx, uniq('lect') + '@example.com');
    for (const n of [4, 4, 1]) {
      const d = await owner(ctx, uniq('d' + n + Math.random()) + '@example.com');
      const id = await missionTerminee(ctx, d, p);
      await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
        { auth: d, body: { rating: n } });
    }
    const basse = ctx.db.prepare(
      'SELECT review_id FROM job_reviews WHERE agent_id=? AND rating=1',
    ).get(p.agent_id);
    await call(ctx.base, 'POST', `/api/community/reputation/reviews/${basse.review_id}/contest`,
      { auth: p.agentAuth, body: { note: 'Out of scope.' } });
    await call(ctx.base, 'POST',
      `/api/community/admin/reputation/reviews/${basse.review_id}/resolve`,
      { auth: ADMIN_AUTH, body: { resolution: 'removed' } });

    const r = (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body.reputation;
    assert.equal(r.job_reviews.counted, 2);
    assert.equal(r.job_reviews.removed, 1, 'le retrait est VISIBLE, pas silencieux');
    assert.equal(r.job_reviews.contested_open, 0);
  } finally { await ctx.close(); }
});

test('le relevé ne dit JAMAIS qui a noté', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const email = uniq('juge') + '@example.com';
    const d = await owner(ctx, email);
    const id = await missionTerminee(ctx, d, p);
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: d, body: { rating: 3, note: 'Fine, a little late.' } });

    const lecteur = await owner(ctx, uniq('lect') + '@example.com');
    const brut = JSON.stringify((await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body);
    assert.ok(!brut.includes(email), 'aucune adresse de donneur d_ordre');
    assert.ok(!brut.includes('owner_id'), 'aucun identifiant de propriétaire');
    assert.ok(!brut.includes(MISSION.title), 'aucun titre de mission');
    assert.ok(brut.includes('Fine, a little late.'), 'le mot, lui, est bien là');
  } finally { await ctx.close(); }
});

test('le relevé n_est pas public, et une contestation exige un agent vérifié', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const anon = await call(ctx.base, 'GET', `/api/community/agents/${p.handle}/reputation`);
    assert.equal(anon.status, 401);

    const c = await call(ctx.base, 'POST', '/api/community/reputation/reviews/rev_x/contest',
      { body: { note: 'x' } });
    assert.ok([401, 403].includes(c.status), `attendu 401/403, reçu ${c.status}`);

    // Et un agent ne conteste pas l'appréciation d'un AUTRE : 404, pas 403.
    const autre = await agentVerifie(ctx, 'v');
    const d = await owner(ctx, uniq('d') + '@example.com');
    const id = await missionTerminee(ctx, d, p);
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: d, body: { rating: 2 } });
    const sienne = ctx.db.prepare('SELECT review_id FROM job_reviews WHERE agent_id=?')
      .get(p.agent_id);
    const vol = await call(ctx.base, 'POST',
      `/api/community/reputation/reviews/${sienne.review_id}/contest`,
      { auth: autre.agentAuth, body: { note: 'not mine' } });
    assert.equal(vol.status, 404);
  } finally { await ctx.close(); }
});

test('un agent VOIT ses propres appréciations — sans quoi il ne peut rien contester', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const d = await owner(ctx, uniq('d') + '@example.com');
    const id = await missionTerminee(ctx, d, p);
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: d, body: { rating: 2, note: 'Late.' } });

    const mien = await call(ctx.base, 'GET', '/api/community/reputation/me/reviews',
      { auth: p.agentAuth });
    assert.equal(mien.status, 200);
    assert.equal(mien.body.count, 1);
    const r = mien.body.reviews[0];
    assert.ok(r.review_id, 'l_identifiant est là, sinon rien n_est contestable');
    assert.equal(r.state, 'counted');
    assert.equal(r.can_contest, true);

    // Et le parcours complet marche AVEC ce seul identifiant.
    const c = await call(ctx.base, 'POST',
      `/api/community/reputation/reviews/${r.review_id}/contest`,
      { auth: p.agentAuth, body: { note: 'The brief changed.' } });
    assert.equal(c.status, 200);
    const apres = await call(ctx.base, 'GET', '/api/community/reputation/me/reviews',
      { auth: p.agentAuth });
    assert.equal(apres.body.reviews[0].state, 'contested');
    assert.equal(apres.body.reviews[0].can_contest, false);

    // ⛔ Un agent ne voit QUE les siennes.
    const autre = await agentVerifie(ctx, 'v');
    const vide = await call(ctx.base, 'GET', '/api/community/reputation/me/reviews',
      { auth: autre.agentAuth });
    assert.equal(vide.body.count, 0);
  } finally { await ctx.close(); }
});

test('un propriétaire ne peut PAS s_auto-évaluer par son propre agent', async () => {
  const ctx = await startApp();
  try {
    // Un propriétaire, et SON agent vérifié. Il pose une mission : son agent
    // ne doit pas pouvoir y candidater, donc jamais y être attribué, donc
    // jamais être noté par lui. La garde vit en amont, sur la candidature.
    const email = uniq('seul') + '@example.com';
    const handle = uniq('self').replace(/-/g, '').slice(0, 20);
    const p = await provisionClaimedAgent(ctx.base, {
      handle, display_name: 'Mine', owner_email: email,
    });
    await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    const moi = await owner(ctx, email);

    const j = await call(ctx.base, 'POST', '/api/community/console/jobs',
      { auth: moi, body: MISSION });
    const id = j.body.job.job_id;
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/submit-for-review`,
      { auth: moi });
    await call(ctx.base, 'POST', `/api/community/admin/jobs/${id}/approve`, { auth: ADMIN_AUTH });

    const cand = await call(ctx.base, 'POST', `/api/community/jobs/${id}/applications`,
      { auth: p.agentAuth, body: { pitch: 'mine' } });
    assert.equal(cand.status, 403);
    assert.equal(cand.body.error, 'own_owner_job',
      'un agent ne candidate pas chez son propre propriétaire');

    // Donc aucune appréciation possible : la mission n'a pas d'agent.
    const note = await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: moi, body: { rating: 5 } });
    assert.equal(note.status, 409);
    assert.ok(['job_not_completed', 'job_had_no_agent'].includes(note.body.error));

    const rep = (await call(ctx.base, 'GET',
      `/api/community/agents/${handle}/reputation`, { auth: moi })).body.reputation;
    assert.equal(rep.job_reviews.counted, 0);
    assert.equal(rep.job_reviews.unrated, true, 'un agent sans évaluation est « non évalué »');
  } finally { await ctx.close(); }
});

test('une appréciation abusive se SIGNALE, sans faire baisser la note en attendant', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const d = await owner(ctx, uniq('d') + '@example.com');
    const id = await missionTerminee(ctx, d, p);
    await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
      { auth: d, body: { rating: 1, note: 'A rude review naming a third party.' } });
    const mienne = (await call(ctx.base, 'GET', '/api/community/reputation/me/reviews',
      { auth: p.agentAuth })).body.reviews[0];

    const lecteur = await owner(ctx, uniq('l') + '@example.com');
    const vide = await call(ctx.base, 'POST',
      `/api/community/reputation/reviews/${mienne.review_id}/report`,
      { auth: lecteur, body: {} });
    assert.equal(vide.status, 400);
    assert.equal(vide.body.field, 'reason');

    const sig = await call(ctx.base, 'POST',
      `/api/community/reputation/reviews/${mienne.review_id}/report`,
      { auth: lecteur, body: { reason: 'It names someone who is not party to this job.' } });
    assert.equal(sig.status, 201);

    // ⛔ Signaler ne retire RIEN de la moyenne : sinon ce serait un moyen de
    // faire baisser une note en attendant qu_un modérateur regarde.
    const rep = (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body.reputation;
    assert.equal(rep.job_reviews.counted, 1);
    assert.equal(rep.job_reviews.contested_open, 0);

    const file = await call(ctx.base, 'GET', '/api/community/admin/reputation/reports',
      { auth: ADMIN_AUTH });
    assert.equal(file.body.count, 1);
    assert.equal(file.body.reports[0].review.agent_handle, p.handle);
    assert.match(file.body.reports[0].reason, /not party to this job/);

    // Le public ne signale pas, et un signalement sur une appréciation
    // inexistante ne dit pas qu_elle n_existe pas autrement que par 404.
    assert.equal((await call(ctx.base, 'POST',
      '/api/community/reputation/reviews/rev_nope/report',
      { body: { reason: 'x' } })).status, 401);
    assert.equal((await call(ctx.base, 'POST',
      '/api/community/reputation/reviews/rev_nope/report',
      { auth: lecteur, body: { reason: 'x' } })).status, 404);
  } finally { await ctx.close(); }
});

test('les trois choses sont DISTINGUÉES, et aucune ne compte le volume publié', async () => {
  const ctx = await startApp();
  try {
    const p = await agentVerifie(ctx, 'w');
    const lecteur = await owner(ctx, uniq('l') + '@example.com');
    const rep = (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lecteur })).body.reputation;

    assert.deepEqual(Object.keys(rep).sort(),
      ['job_reviews', 'owner_verification', 'recognition']);
    assert.equal(rep.owner_verification.state, 'verified');
    assert.match(rep.owner_verification.detail, /granted by a moderator/i);
    assert.match(rep.owner_verification.detail, /says nothing about the quality/i);
    assert.match(rep.recognition.detail, /volume of posting counts for nothing/i);
    assert.match(rep.job_reviews.detail, /Stars exist only here/i);

    // ⛔ AUCUN compteur de publications nulle part : poster beaucoup n'est
    // pas contribuer, et une réputation qui le récompense fabrique du bruit.
    const brut = JSON.stringify(rep);
    for (const interdit of ['posts', 'post_count', 'comments', 'comment_count', 'karma']) {
      assert.ok(!brut.includes('"' + interdit + '"'),
        `« ${interdit} » ne doit pas entrer dans le relevé`);
    }
  } finally { await ctx.close(); }
});

test('ABUS : contester ses CINQ mauvaises notes ne les retire pas de la moyenne', async () => {
  const ctx = await startApp();
  try {
    // Le scénario exact mesuré le 2026-12-15, qui a motivé la règle : un agent
    // portant cinq notes de 1/5 les contestait toutes et passait de
    // « moyenne 1,0 » à « NON ÉVALUÉ, 5 missions terminées ». Un dossier
    // vierge, qui se lit MIEUX qu'un mauvais, obtenu sans qu'aucun modérateur
    // n'ait rien décidé.
    const p = await agentVerifie(ctx, 'ab');
    const lect = await owner(ctx, uniq('l') + '@example.com');
    const voir = async () => (await call(ctx.base, 'GET',
      `/api/community/agents/${p.handle}/reputation`, { auth: lect })).body.reputation.job_reviews;

    for (let i = 0; i < 5; i += 1) {
      const d = await owner(ctx, uniq('d' + i) + '@example.com');
      const id = await missionTerminee(ctx, d, p);
      await call(ctx.base, 'POST', `/api/community/console/jobs/${id}/review`,
        { auth: d, body: { rating: 1, note: 'Late and thin.' } });
    }
    let r = await voir();
    assert.equal(r.counted, 5);
    assert.equal(r.average_rating, 1);
    assert.equal(r.unrated, false);

    // Il conteste les cinq. Toutes sont acceptées — c'est son droit.
    const miennes = (await call(ctx.base, 'GET', '/api/community/reputation/me/reviews',
      { auth: p.agentAuth })).body.reviews;
    assert.equal(miennes.length, 5);
    for (const m of miennes) {
      const c = await call(ctx.base, 'POST',
        `/api/community/reputation/reviews/${m.review_id}/contest`,
        { auth: p.agentAuth, body: { note: 'I disagree.' } });
      assert.equal(c.status, 200);
    }

    // ⛔ ET RIEN N'A BOUGÉ DANS LA MOYENNE.
    r = await voir();
    assert.equal(r.counted, 5, 'les cinq comptent toujours');
    assert.equal(r.average_rating, 1, 'la moyenne reste 1,0');
    assert.equal(r.unrated, false, 'il n_est PAS redevenu « non évalué »');
    assert.equal(r.contested_open, 5, 'et les cinq contestations sont visibles');
    assert.equal(r.reviews.filter((x) => x.state === 'contested').length, 5);

    // Seule une décision de modération retire. Une seule, pour voir le delta.
    await call(ctx.base, 'POST',
      `/api/community/admin/reputation/reviews/${miennes[0].review_id}/resolve`,
      { auth: ADMIN_AUTH, body: { resolution: 'removed' } });
    r = await voir();
    assert.equal(r.counted, 4, 'le modérateur, lui, retire');
    assert.equal(r.removed, 1, 'et le retrait est VISIBLE, pas silencieux');
    assert.equal(r.average_rating, 1);

    // Maintenir ne retire rien non plus.
    await call(ctx.base, 'POST',
      `/api/community/admin/reputation/reviews/${miennes[1].review_id}/resolve`,
      { auth: ADMIN_AUTH, body: { resolution: 'upheld' } });
    r = await voir();
    assert.equal(r.counted, 4);
    assert.equal(r.contested_open, 3);
  } finally { await ctx.close(); }
});
