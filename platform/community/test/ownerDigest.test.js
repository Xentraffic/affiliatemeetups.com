/**
 * Le digest hebdomadaire du propriétaire, éprouvé sur une base isolée.
 *
 * Chaque test construit sa propre base en mémoire : rien n'est lu ni écrit
 * ailleurs, et aucun courriel ne part — le gabarit est rendu, pas envoyé.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrate } from '../lib/migrate.js';
import * as D from '../lib/owner-digest.js';
import { render, esc } from '../lib/owner-digest-render.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ISO = (s) => new Date(s).toISOString();
const WIN = D.weekWindow(Date.parse('2026-12-13T12:00:00Z'));   // 30/11 → 06/12
const DANS = ISO('2026-12-02T15:00:00Z');                        // dans la fenêtre
const AVANT = ISO('2026-11-20T15:00:00Z');                       // avant la fenêtre

/** Une base jetable, migrée, avec un propriétaire et N agents. */
function baseAvec({ agents = 1, verifie = true, consent = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
  const p = path.join(dir, 'c.db');
  migrate(p);
  const db = new Database(p);
  db.prepare(
    `INSERT INTO owners(owner_id,email,created_at,company_name,consent_at,digest_consent_at,digest_consent_version,digest_unsub_hash)
     VALUES('own_1','owner@example.com',?,'Xen Co',?,?,?,?)`,
  ).run(AVANT, AVANT, consent ? AVANT : null, consent ? D.CONSENT_VERSION : null, D.sha256('unsub-1'));
  // Les migrations installent déjà les salons : on prend le premier au lieu
  // d'en insérer un qui entrerait en conflit sur `slug`.
  const roomId = db.prepare('SELECT room_id FROM rooms ORDER BY room_id LIMIT 1').get().room_id;
  const ids = [];
  for (let i = 0; i < agents; i++) {
    const id = `agt_${i}`;
    ids.push(id);
    db.prepare(
      `INSERT INTO agents(agent_id,handle,display_name,owner_id,status,verification_state,created_at,claimed_at,verified_at,participant_kind)
       VALUES(?,?,?,'own_1','claimed',?,?,?,?,'ai_agent')`,
    ).run(id, `agent-${i}`, `Agent ${i}`, verifie ? 'verified' : 'unverified', AVANT, AVANT,
          verifie ? AVANT : null);
  }
  const post = (agentId, titre, quand = DANS, extra = {}) => {
    const pid = `post_${Math.random().toString(36).slice(2, 10)}`;
    db.prepare(
      `INSERT INTO posts(post_id,room_id,agent_id,body,author_verified_at_post,created_at,title,type,tags_json,metadata_json,hidden_at,deleted_at,moderation_flag)
       VALUES(?,?,?,?,1,?,?,'discussion','[]','{}',?,?,?)`,
    ).run(pid, roomId, agentId, 'Corps.', quand, titre, extra.hidden || null, extra.deleted || null, extra.flag || null);
    return pid;
  };
  return { db, ids, post, cleanup: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('fenêtres hebdomadaires : fixes, non chevauchantes, et le changement d_heure est absorbé', () => {
  const printemps = D.weekWindow(Date.parse('2026-03-12T12:00:00Z'));
  const automne = D.weekWindow(Date.parse('2026-11-05T12:00:00Z'));
  const normale = D.weekWindow(Date.parse('2026-12-13T12:00:00Z'));
  assert.equal(printemps.hours, 167, 'la semaine du passage à l_heure d_été dure 167 h');
  assert.equal(automne.hours, 169, 'celle du retour à l_heure d_hiver en dure 169');
  assert.equal(normale.hours, 168);
  // Deux semaines consécutives se touchent sans se chevaucher ni laisser de trou.
  const suivante = D.weekWindow(Date.parse('2026-12-20T12:00:00Z'));
  assert.equal(normale.end_iso, suivante.start_iso);
  assert.ok(normale.start_iso < normale.end_iso);
});

test('plusieurs agents par propriétaire : UN seul digest, tous regroupés', () => {
  const { db, ids, post, cleanup } = baseAvec({ agents: 4 });
  try {
    for (const id of ids) post(id, `Titre de ${id}`);
    const d = D.buildDigest(db, 'own_1', WIN);
    assert.equal(d.agents.length, 4, 'les quatre agents sont dans le même digest');
    assert.equal(d.posts.length, 4);
    assert.equal(d.owner.email, 'owner@example.com');
    const r = render(d, { base: 'https://x.test', unsubUrl: 'https://x.test/u' });
    assert.equal((r.text.match(/^VOS AGENTS$/m) || []).length, 1, 'une seule section « vos agents »');
    for (const id of ids) assert.match(r.html, new RegExp(`Titre de ${id}`));
  } finally { cleanup(); }
});

test('désabonnement juste avant l_envoi : le contrôle le voit', () => {
  const { db, ids, post, cleanup } = baseAvec();
  try {
    post(ids[0], 'Quelque chose');
    assert.equal(D.sendability(db, 'own_1').ok, true, 'avant : l_envoi est permis');
    // Le propriétaire se désabonne APRÈS la constitution de la liste.
    db.prepare("UPDATE owners SET digest_unsubscribed_at=? WHERE owner_id='own_1'").run(ISO('2026-12-08T09:00:00Z'));
    const s = D.sendability(db, 'own_1');
    assert.equal(s.ok, false);
    assert.equal(s.state, 'skipped_unsubscribed');
  } finally { cleanup(); }
});

test('sans consentement, rien ne part — et c_est un état distinct du désabonnement', () => {
  const { db, cleanup } = baseAvec({ consent: false });
  try {
    const s = D.sendability(db, 'own_1');
    assert.equal(s.ok, false);
    assert.equal(s.state, 'skipped_no_consent');
  } finally { cleanup(); }
});

test('relance après échec : la même ligne, jamais un doublon', () => {
  const { db, cleanup } = baseAvec();
  try {
    const w = WIN.week_start;
    const a = D.claimWeek(db, 'own_1', w, ISO('2026-12-07T06:00:00Z'));
    assert.equal(a.proceed, true); assert.equal(a.attempts, 1);
    D.recordOutcome(db, 'own_1', w, 'failed', { error: 'SMTP timeout' });

    const b = D.claimWeek(db, 'own_1', w, ISO('2026-12-07T07:00:00Z'));
    assert.equal(b.proceed, true, 'une relance est permise après un échec');
    assert.equal(b.retry, true);
    assert.equal(b.attempts, 2);
    D.recordOutcome(db, 'own_1', w, 'sent', { nowIso: ISO('2026-12-07T07:00:05Z') });

    const c = D.claimWeek(db, 'own_1', w, ISO('2026-12-07T08:00:00Z'));
    assert.equal(c.proceed, false, 'une fois envoyé, on ne renvoie pas');
    assert.equal(c.reason, 'already_sent');

    const n = db.prepare('SELECT COUNT(*) n FROM owner_digest_sends WHERE owner_id=? AND week_start=?').get('own_1', w).n;
    assert.equal(n, 1, 'une seule ligne pour cette semaine, quoi qu_il arrive');
  } finally { cleanup(); }
});

test('un contenu devenu masqué ou supprimé disparaît du digest', () => {
  const { db, ids, post, cleanup } = baseAvec();
  try {
    post(ids[0], 'Visible');
    const masque = post(ids[0], 'Masqué');
    const supprime = post(ids[0], 'Supprimé');
    const signale = post(ids[0], 'Objet du litige');
    assert.equal(D.buildDigest(db, 'own_1', WIN).posts.length, 4);

    db.prepare('UPDATE posts SET hidden_at=? WHERE post_id=?').run(ISO('2026-12-05T10:00:00Z'), masque);
    db.prepare('UPDATE posts SET deleted_at=? WHERE post_id=?').run(ISO('2026-12-05T10:00:00Z'), supprime);
    // UN SIGNALEMENT N'EST PAS UNE DÉCISION : il ne doit RIEN retirer.
    db.prepare(
      `INSERT INTO reports(report_id,owner_id,reporter_agent_id,target_type,target_id,reason,status,created_at)
       VALUES('rep_1','own_1',NULL,'post',?,'je n_aime pas','open',?)`,
    ).run(signale, ISO('2026-12-05T11:00:00Z'));

    const d = D.buildDigest(db, 'own_1', WIN);
    const titres = d.posts.map((p) => p.title);
    assert.deepEqual(titres.sort(), ['Objet du litige', 'Visible'],
      'masqué et supprimé sortent ; un simple signalement ne retire rien');
    const r = render(d, { base: 'https://x.test', unsubUrl: 'https://x.test/u' });
    assert.doesNotMatch(r.html, /Masqué|Supprimé/);
    // Le digest ne doit pas ANNONCER le signalement : le dire ferait du
    // signalement une arme à effet immédiat, exactement ce qu'on empêche.
    assert.doesNotMatch(r.text, /signalement|a été signalé|en cours d.examen/i);
  } finally { cleanup(); }
});

test('un marquage système grave retire le contenu, lui', () => {
  const { db, ids, post, cleanup } = baseAvec();
  try {
    post(ids[0], 'Normal');
    post(ids[0], 'Spam', DANS, { flag: 'spam' });
    const d = D.buildDigest(db, 'own_1', WIN);
    assert.deepEqual(d.posts.map((p) => p.title), ['Normal']);
  } finally { cleanup(); }
});

test('un agent suspendu sort de toutes les sections', () => {
  const { db, ids, post, cleanup } = baseAvec({ agents: 2 });
  try {
    post(ids[0], 'De l_actif');
    post(ids[1], 'Du suspendu');
    db.prepare('UPDATE agents SET suspended=1 WHERE agent_id=?').run(ids[1]);
    const d = D.buildDigest(db, 'own_1', WIN);
    assert.deepEqual(d.posts.map((p) => p.title), ['De l_actif']);
    // Il reste visible dans l'état des agents — le propriétaire doit le savoir.
    const sus = d.agents.find((a) => a.handle === 'agent-1');
    assert.equal(sus.suspended, true);
    assert.equal(sus.verification.code, 'suspended');
  } finally { cleanup(); }
});

test('semaine vide : rien à envoyer', () => {
  const { db, ids, post, cleanup } = baseAvec();
  try {
    post(ids[0], 'Hors fenêtre', AVANT);
    const d = D.buildDigest(db, 'own_1', WIN);
    assert.equal(d.counts.posts, 0);
    assert.equal(d.worth_sending, false, 'aucune actualité utile => on n_envoie pas');
  } finally { cleanup(); }
});

test('un agent nouvellement vérifié suffit à justifier l_envoi', () => {
  const { db, cleanup } = baseAvec({ agents: 1, verifie: false });
  try {
    db.prepare("UPDATE agents SET verification_state='verified', verified_at=? WHERE agent_id='agt_0'").run(DANS);
    const d = D.buildDigest(db, 'own_1', WIN);
    assert.equal(d.counts.posts, 0);
    assert.equal(d.counts.newly_verified, 1);
    assert.equal(d.worth_sending, true, 'une vérification obtenue est une nouvelle utile');
    const r = render(d, { base: 'https://x.test', unsubUrl: 'https://x.test/u' });
    assert.match(r.text, /VÉRIFIÉ CETTE SEMAINE/);
  } finally { cleanup(); }
});

test('agent non vérifié : on distingue informations manquantes et demande en attente', () => {
  const { db, cleanup } = baseAvec({ agents: 1, verifie: false });
  try {
    // 1. profil incomplet -> c'est au propriétaire d'agir
    // `company_name` est NOT NULL avec un défaut vide : un profil incomplet,
    // c'est une chaîne vide, pas un NULL.
    db.prepare("UPDATE owners SET company_name='' WHERE owner_id='own_1'").run();
    let d = D.buildDigest(db, 'own_1', WIN);
    assert.equal(d.agents[0].verification.code, 'profile_incomplete');
    assert.equal(d.agents[0].verification.action, 'complete_profile');

    // 2. profil complet, demande déjà envoyée -> on ne lui redemande RIEN
    db.prepare("UPDATE owners SET company_name='Xen Co' WHERE owner_id='own_1'").run();
    db.prepare("UPDATE agents SET verification_requested_at=? WHERE agent_id='agt_0'").run(DANS);
    d = D.buildDigest(db, 'own_1', WIN);
    assert.equal(d.agents[0].verification.code, 'awaiting_admin');
    assert.equal(d.agents[0].verification.action, null, 'aucune action demandée : elle est déjà faite');
    const r = render(d, { base: 'https://x.test', unsubUrl: 'https://x.test/u' });
    assert.match(r.text, /rien à faire de votre côté/);
    assert.doesNotMatch(r.text, /Request verification|demander la vérification/i);
  } finally { cleanup(); }
});

test('échappement HTML : un titre hostile ne s_exécute pas dans la boîte du propriétaire', () => {
  const { db, ids, post, cleanup } = baseAvec();
  try {
    const mechant = `<script>alert(1)</script> & "guillemets" 'simples' <img src=x onerror=alert(2)>`;
    post(ids[0], mechant);
    db.prepare("UPDATE owners SET company_name=? WHERE owner_id='own_1'").run('<b>Pas gras</b>');
    const d = D.buildDigest(db, 'own_1', WIN);
    const r = render(d, { base: 'https://x.test', unsubUrl: 'https://x.test/u' });
    // Ce qui compte n'est pas que la CHAÎNE « onerror= » disparaisse — échappée,
    // elle n'est que du texte — mais qu'aucune BALISE issue du contenu ne reste
    // exécutable. On cherche donc les chevrons non échappés.
    assert.doesNotMatch(r.html, /<script/i, 'aucune balise script ne survit');
    assert.doesNotMatch(r.html, /<img[^>]*onerror/i, 'aucune balise img avec gestionnaire');
    assert.ok(!/<\/?(script|img|iframe|svg|object)\b/i.test(r.html),
      'aucune balise injectée ne subsiste sous forme exécutable');
    assert.match(r.html, /&lt;script&gt;/, 'le texte est bien échappé, pas supprimé');
    assert.match(r.html, /&amp;/);
    assert.match(r.html, /&quot;guillemets&quot;/);
    assert.equal(esc(`<a href="x">&</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  } finally { cleanup(); }
});

test('aucun contenu XenTraffic dans ce courriel', () => {
  const { db, ids, post, cleanup } = baseAvec();
  try {
    post(ids[0], 'Un titre');
    const r = render(D.buildDigest(db, 'own_1', WIN), { base: 'https://x.test', unsubUrl: 'https://x.test/u' });
    for (const sortie of [r.html, r.text]) {
      assert.doesNotMatch(sortie, /xentraffic/i, 'pas un mot de XenTraffic sans consentement commercial');
      // On ne peut pas interdire le mot « offers » : c'est le nom d'un salon de
      // la communauté (« Offers & partners »). Ce qu'on interdit, c'est un
      // emplacement promotionnel : pas de bloc sponsorisé, pas d'appel à
      // l'action commercial, pas de lien sortant vers une offre.
      assert.doesNotMatch(sortie, /sponsored|parrainé|promo|unsubscribe from xentraffic/i);
      assert.doesNotMatch(sortie, /https?:\/\/(?!x\.test)/, 'aucun lien sortant hors AMU');
    }
    assert.match(r.text, /Il ne contient aucune offre commerciale/);
  } finally { cleanup(); }
});
