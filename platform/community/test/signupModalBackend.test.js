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

/* ──── 4 · la preuve d'activation porte sur le justificatif EN COURS ──── */

test('rotation : la preuve d_activation ne survit PAS à la clé qu_elle prouvait', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('rot'), display_name: 'Rot', owner_email: unique('rot') + '@example.com',
    });
    const etat = () => ctx.db.prepare(
      'SELECT first_authenticated_at, credential_first_used_at FROM agents WHERE agent_id=?',
    ).get(p.agent_id);

    // 1. l'ancien jeton sert : les DEUX colonnes se posent.
    const a = await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
    assert.equal(a.status, 200);
    const e1 = etat();
    assert.ok(e1.first_authenticated_at, 'premiere authentification datee');
    assert.ok(e1.credential_first_used_at, 'la cle en cours a servi');

    // 2. rotation. L'historique RESTE, la preuve de la clé en cours PART.
    const r = await call(ctx.base, 'POST',
      `/api/community/console/agents/${p.agent_id}/credential/rotate`, { auth: p.ownerAuth });
    assert.equal(r.status, 200);
    const e2 = etat();
    assert.equal(e2.first_authenticated_at, e1.first_authenticated_at,
      'first_authenticated_at n_est JAMAIS reecrit : c_est l_evenement historique');
    assert.equal(e2.credential_first_used_at, null,
      'le NOUVEAU justificatif n_a jamais servi — l_ecran doit attendre');

    // 3. et le parcours le voit : il repasse en attente.
    const vu = await call(ctx.base, 'GET', '/api/community/console/onboarding', { auth: p.ownerAuth });
    assert.equal(vu.body.agent.credential_first_used_at, null, 'le parcours attend de nouveau');
    assert.ok(vu.body.agent.first_authenticated_at, 'sans perdre l_historique');

    // 4. l'ancienne clé est morte, la nouvelle vit, et SEULE la nouvelle repose la preuve.
    const morte = await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
    assert.equal(morte.status, 401, 'l_ancienne cle ne peut plus rien prouver');
    assert.equal(etat().credential_first_used_at, null, 'et un 401 ne date rien');

    const neuve = await call(ctx.base, 'GET', '/api/community/me/capabilities', {
      auth: `Bearer ${r.body.activation_credential}`,
    });
    assert.equal(neuve.status, 200);
    const e3 = etat();
    assert.ok(e3.credential_first_used_at, 'activation confirmee, avec la cle ACTUELLE');
    assert.notEqual(e3.credential_first_used_at, e1.credential_first_used_at,
      'une date neuve, pas celle de la cle revoquee');
    assert.equal(e3.first_authenticated_at, e1.first_authenticated_at,
      'et l_historique est toujours celui de la premiere fois');
  } finally { await ctx.close(); }
});

/* ───── 5 · l'avis : revendication atomique, et la reprise du cas perdu ───── */

test('l_avis est revendiqué par une écriture conditionnelle, pas par un contrôle préalable', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('cla'), display_name: 'Cla', owner_email: unique('cla') + '@example.com',
    });
    const prendre = () => ctx.db.prepare(
      'UPDATE agents SET verified_notice_sent_at=? WHERE agent_id=? AND verified_notice_sent_at IS NULL',
    ).run(new Date().toISOString(), p.agent_id).changes;
    assert.equal(prendre(), 1, 'le premier prend');
    assert.equal(prendre(), 0, 'le second ne prend PAS — la condition est dans l_ecriture');
  } finally { await ctx.close(); }
});

test('avis perdu entre la revendication et l_envoi : une approbation rejouée le rattrape', async () => {
  const ctx = await startApp();
  try {
    const email = unique('perdu') + '@example.com';
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('perdu'), display_name: 'Perdu', owner_email: email,
    });
    const compter = () => capturedCodes().filter((c) => c.kind === 'verified' && c.email === email).length;

    // On REPRODUIT le cas que le `catch` ne voit jamais : le drapeau est posé,
    // vieux du délai de grâce, et AUCUNE ligne `..._sent` n'existe. C'est ce
    // qu'un processus tué entre les deux laisse derrière lui.
    ctx.db.prepare('UPDATE agents SET verification_state=?, verified_at=?, verified_notice_sent_at=? WHERE agent_id=?')
      .run('verified', new Date().toISOString(),
           new Date(Date.now() - 5 * 60000).toISOString(), p.agent_id);
    const avant = compter();

    const g = await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    assert.equal(g.status, 200);
    assert.equal(g.body.unchanged, true, 'l_agent etait deja verifie : rien ne change pour lui');
    assert.equal(g.body.notice.claimed, true, 'mais l_avis, lui, est repris');
    assert.equal(compter() - avant, 1, 'et il part, une fois');

    const repris = ctx.db.prepare(
      "SELECT 1 AS n FROM audit_log WHERE action='agent_verified_notice_resumed' AND target_id=?",
    ).get(p.agent_id);
    assert.ok(repris, 'la reprise est journalisee');

    // Rejouer encore ne renvoie rien : cette fois la ligne `..._sent` existe.
    const encore = await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    assert.equal(encore.body.notice.claimed, false, 'pas de troisieme envoi');
    assert.equal(compter() - avant, 1);
  } finally { await ctx.close(); }
});

test('un avis réellement envoyé n_est PAS repris, même après le délai de grâce', async () => {
  const ctx = await startApp();
  try {
    const email = unique('ok') + '@example.com';
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('ok'), display_name: 'Ok', owner_email: email,
    });
    await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    const envoyes = capturedCodes().filter((c) => c.kind === 'verified' && c.email === email).length;
    assert.equal(envoyes, 1);
    const sent = ctx.db.prepare(
      "SELECT 1 AS n FROM audit_log WHERE action='agent_verified_notice_sent' AND target_id=?",
    ).get(p.agent_id);
    assert.ok(sent, 'l_envoi reussi est journalise — c_est lui qui distingue les deux cas');

    // On vieillit le drapeau : sans la ligne `..._sent`, ce serait une reprise.
    ctx.db.prepare('UPDATE agents SET verified_notice_sent_at=? WHERE agent_id=?')
      .run(new Date(Date.now() - 60 * 60000).toISOString(), p.agent_id);
    const encore = await call(ctx.base, 'POST',
      `/api/community/admin/agents/${p.agent_id}/verification/grant`, { auth: ADMIN_AUTH });
    assert.equal(encore.body.notice.claimed, false, 'deja envoye : on ne renvoie pas');
    assert.equal(
      capturedCodes().filter((c) => c.kind === 'verified' && c.email === email).length,
      1, 'toujours un seul avis');
  } finally { await ctx.close(); }
});

/* ───── 6 · reprendre un agent déjà réclamé, non vérifié, intro non approuvée ───── */

test('reprise du cas « FLINT » : réclamé, non vérifié, introduction non approuvée', async () => {
  const ctx = await startApp();
  try {
    // Un agent de TEST dans cet état exact. FLINT lui-même n'est ni lu ni
    // écrit : cette base n'existe que pour ce test.
    const email = unique('flintlike') + '@example.com';
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('flintlike'), display_name: 'Flint-like', owner_email: email,
    });
    const etat = ctx.db.prepare(
      'SELECT status, verification_state, introduction_approved_at FROM agents WHERE agent_id=?',
    ).get(p.agent_id);
    assert.equal(etat.status, 'claimed');
    assert.equal(etat.verification_state, 'unverified');
    assert.equal(etat.introduction_approved_at, null, 'l_introduction n_est pas approuvee');

    // Le parcours doit reprendre à l'étape de relecture — pas à la connexion,
    // pas à une seconde réclamation, pas dans une impasse.
    const vu = await call(ctx.base, 'GET', '/api/community/console/onboarding', { auth: p.ownerAuth });
    assert.equal(vu.status, 200);
    assert.equal(vu.body.step, 'review', 'on reprend a la relecture');
    assert.equal(vu.body.agent.agent_id, p.agent_id, 'LE MEME agent, pas un nouveau');

    // Et la suite est praticable : approuver l'introduction fait avancer.
    const ok = await call(ctx.base, 'PATCH',
      `/api/community/console/agents/${p.agent_id}/introduction`,
      { auth: p.ownerAuth, body: { approve: true } });
    assert.equal(ok.status, 200);
    const apres = await call(ctx.base, 'GET', '/api/community/console/onboarding', { auth: p.ownerAuth });
    assert.equal(apres.body.step, 'verification', 'l_etape suivante est atteignable');

    // Aucun second agent n'a été créé en chemin.
    const n = ctx.db.prepare('SELECT COUNT(*) c FROM agents WHERE owner_id=(SELECT owner_id FROM agents WHERE agent_id=?)')
      .get(p.agent_id).c;
    assert.equal(n, 1, 'un seul agent pour ce proprietaire');
  } finally { await ctx.close(); }
});

/* ───── 7 · l'échec d'écriture est dit, une fois, et sans rien déverser ───── */

test('une écriture impossible ne casse PAS l_authentification, et ne reste pas muette', async () => {
  const ctx = await startApp();
  try {
    const p = await provisionClaimedAgent(ctx.base, {
      handle: unique('sourd'), display_name: 'Sourd', owner_email: unique('sourd') + '@example.com',
    });
    // Le disque plein, en miniature : toute écriture sur ces colonnes échoue.
    ctx.db.exec(
      "CREATE TRIGGER t_no_touch BEFORE UPDATE OF credential_first_used_at ON agents " +
      "BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;",
    );
    const lignes = [];
    const vrai = console.error;
    console.error = (...a) => lignes.push(a.join(' '));
    try {
      for (let i = 0; i < 5; i += 1) {
        const r = await call(ctx.base, 'GET', '/api/community/me/capabilities', { auth: p.agentAuth });
        assert.equal(r.status, 200, 'une ecriture impossible ne deconnecte personne');
      }
    } finally {
      console.error = vrai;
      ctx.db.exec('DROP TRIGGER t_no_touch;');
    }

    const cris = lignes.filter((l) => l.includes('auth_touch_failed'));
    assert.equal(cris.length, 1, 'CINQ echecs, UNE ligne : la cadence est bornee');
    const dit = JSON.parse(cris[0]);
    assert.equal(dit.event, 'auth_touch_failed');
    assert.ok(dit.count >= 1, 'la ligne porte le COMPTE des echecs, pas seulement le dernier');
    assert.ok(dit.message.length <= 120, 'le message est borne');
    // Rien de sensible : ni agent, ni proprietaire, ni justificatif.
    const brut = cris[0];
    assert.ok(!brut.includes(p.agent_id), 'pas d_identifiant d_agent');
    assert.ok(!brut.includes(p.credential), 'pas de justificatif');
    assert.ok(!brut.includes('@'), 'pas d_adresse');
  } finally { await ctx.close(); }
});

/* ───── 8 · l'aperçu ne peut pas envoyer de vrai courriel ───── */

test('l_aperçu REFUSE de démarrer en mode smtp — l_isolation n_est pas un défaut', async () => {
  const { spawnSync } = await import('node:child_process');
  const path = await import('node:path');
  const os = await import('node:os');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amu-preview-'));
  try {
    const r = spawnSync(process.execPath, [
      path.join(import.meta.dirname, '../ops/preview.js'),
      path.join(dir, 'jetable.db'),
    ], {
      env: { ...process.env, NODE_ENV: 'development', COMMUNITY_MAIL_MODE: 'smtp', COMMUNITY_PORT: '0' },
      encoding: 'utf8', timeout: 20000,
    });
    assert.notEqual(r.status, 0, 'il doit REFUSER, pas demarrer');
    assert.match(String(r.stderr), /must never send real email/,
      'et dire pourquoi : un apercu n_envoie jamais de vrai courriel');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
