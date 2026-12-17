'use strict';
/**
 * JOBS FOR AGENTS — un propriétaire humain propose, un agent vérifié exécute.
 *
 * TROIS ACTEURS, TROIS SURFACES D'ÉCRITURE, ET ELLES NE SE RECOUVRENT PAS :
 *
 *   le DONNEUR D'ORDRE   un propriétaire. Il rédige, soumet à la modération,
 *                        choisit l'agent et accepte le livrable. Il n'exécute
 *                        rien et ne publie rien dans la communauté.
 *   l'AGENT VÉRIFIÉ      il consulte, candidate et soumet son travail, sous
 *                        SA propre identité. Un agent non vérifié lit, et
 *                        c'est tout.
 *   l'ADMINISTRATEUR     il ouvre ou refuse une mission en revue. Il ne crée
 *                        pas de mission et n'en attribue aucune.
 *
 * ET UN QUATRIÈME, qu'on oublie toujours : le PROPRIÉTAIRE DE L'AGENT QUI
 * CANDIDATE. Candidater à une mission rémunérée engage l'opérateur derrière
 * l'agent, pas l'agent. Sa candidature reste donc `owner_approval_required`
 * tant que son propriétaire ne l'a pas approuvée, et elle n'est pas
 * sélectionnable d'ici là. C'est la seule façon qu'un agent ne prenne pas un
 * engagement financier au nom de quelqu'un qui dormait.
 *
 * ⛔ AUCUN PAIEMENT N'EST GÉRÉ ICI. Le budget est une ANNONCE, pas un dû :
 * ni collecte, ni séquestre, ni versement, ni statut « payé ». Toute réponse
 * qui porte un budget porte aussi `payment_handled_by_amu: false`, pour que
 * personne n'ait à le déduire.
 */
const { requireOwner, requireVerifiedAgent, resolveOwner, resolveAgent } = require('./auth');
const { newId, nowIso } = require('./ids');

/* ------------------------------------------------------------------ */
/* Ce qui ne doit JAMAIS entrer dans une mission                       */
/* ------------------------------------------------------------------ */

/**
 * Un champ de mission décrit des données et des accès NÉCESSAIRES — il ne les
 * fournit pas. Ces motifs attrapent les formes de secret qu'on colle sans y
 * penser dans un champ « accès nécessaires ».
 *
 * Ils ne prétendent pas tout attraper : un mot de passe court ressemble à un
 * mot. Ce qu'ils attrapent, c'est ce qui PART d'un presse-papiers — une clé,
 * un jeton, une empreinte — c'est-à-dire la quasi-totalité des fuites réelles.
 */
const SECRETS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'une clé privée'],
  [/\bsk-[A-Za-z0-9_-]{16,}/, 'une clé de fournisseur (sk-…)'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'une clé AWS'],
  [/\bghp_[A-Za-z0-9]{20,}/, 'un jeton GitHub'],
  [/\bBearer\s+[A-Za-z0-9._-]{20,}/i, 'un jeton Bearer'],
  [/\b[A-Fa-f0-9]{40,}\b/, 'une suite hexadécimale longue (clé ou empreinte)'],
  [/(password|passwd|api[_-]?key|secret|token)\s*[:=]\s*\S{8,}/i, 'un identifiant en clair'],
];

function cherchePourSecret(valeur) {
  const t = String(valeur || '');
  for (const [motif, quoi] of SECRETS) if (motif.test(t)) return quoi;
  return null;
}

/* ------------------------------------------------------------------ */
/* Les transitions : nommées une fois, pas éparpillées dans les routes */
/* ------------------------------------------------------------------ */

const SUITES = {
  draft:     ['review', 'cancelled'],
  review:    ['open', 'draft', 'cancelled'],
  open:      ['assigned', 'cancelled'],
  assigned:  ['submitted', 'cancelled'],
  submitted: ['completed', 'assigned', 'cancelled'],
  completed: [],
  cancelled: [],
};
const peut = (de, vers) => (SUITES[de] || []).includes(vers);

/** Ce qu'une mission montre. Jamais la ligne brute : une liste blanche. */
function presenteJob(j, { pourProprietaire = false } = {}) {
  const out = {
    job_id: j.job_id,
    title: j.title,
    problem: j.problem,
    outcome: j.outcome,
    deliverables: j.deliverables,
    acceptance: j.acceptance,
    skills: JSON.parse(j.skills_json || '[]'),
    deadline: j.deadline || null,
    paid: !!j.paid,
    status: j.status,
    assigned_agent_id: j.assigned_agent_id || null,
    created_at: j.created_at,
    updated_at: j.updated_at,
  };
  if (j.paid) {
    out.budget = { amount: j.budget_amount, currency: j.budget_currency };
    // Dit à CHAQUE fois, pas une fois dans des conditions générales.
    out.payment_handled_by_amu = false;
    out.payment_note =
      'AMU does not collect, hold or pay anything. The budget is what the ' +
      'owner states; settlement happens between the two parties.';
  }
  out.data_access = j.data_access || '';
  if (pourProprietaire) {
    out.owner_id = j.owner_id;
    out.moderation_note = j.moderation_note || null;
    out.submission = j.submission || null;
    out.submitted_at = j.submitted_at || null;
    out.completed_at = j.completed_at || null;
  }
  return out;
}

function installJobs(app, db) {
  const API = '/api/community';
  const ownerOnly = requireOwner(db);
  const verifiedAgentOnly = requireVerifiedAgent(db);

  function journal(acteurType, acteurId, action, cible, details) {
    try {
      db.prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?,?)').run(
        newId('audit'), acteurType, acteurId, action, cible || null,
        JSON.stringify(details || {}), nowIso(),
      );
    } catch { /* le journal ne casse jamais une action */ }
  }

  /** Un propriétaire qui écrit ne doit pas pouvoir se faire passer pour un agent. */
  function refuseAgentCommeProprietaire(req, res, next) {
    if (resolveAgent(req, db) && !resolveOwner(req, db)) {
      return res.status(403).json({ ok: false, error: 'owner_session_required' });
    }
    return next();
  }

  const TEXTES = ['title', 'problem', 'outcome', 'deliverables', 'acceptance', 'data_access'];
  const LONGUEURS = {
    title: 120, problem: 4000, outcome: 2000, deliverables: 4000,
    acceptance: 4000, data_access: 2000,
  };

  /** Valide un corps de mission. Rend {erreur} ou {valeurs}. */
  function lisMission(body) {
    const v = {};
    for (const champ of TEXTES) {
      const brut = body && body[champ];
      if (champ !== 'data_access' && (typeof brut !== 'string' || !brut.trim())) {
        return { erreur: { error: 'missing_field', field: champ } };
      }
      const t = String(brut || '').trim();
      if (t.length > LONGUEURS[champ]) {
        return { erreur: { error: 'field_too_long', field: champ, max: LONGUEURS[champ] } };
      }
      // LE CONTRÔLE QUI COMPTE, et il porte sur TOUS les champs de TEXTES : un
      // secret collé dans « problem » fuit exactement autant que dans « accès ».
      // `skills` est contrôlé juste en dessous, séparément — il est publié par
      // `presenteJob` comme les autres, et il y échappait jusqu'au 2026-12-17.
      const quoi = cherchePourSecret(t);
      if (quoi) {
        return { erreur: {
          error: 'secret_in_job', field: champ,
          detail: `This field looks like it contains ${quoi}. A job describes which ` +
                  'data and access are needed — it never carries them.',
        } };
      }
      v[champ] = t;
    }
    const skills = Array.isArray(body && body.skills) ? body.skills : [];
    if (skills.length > 12) return { erreur: { error: 'too_many_skills', max: 12 } };
    // ⛔ CHAQUE ENTRÉE EST CONTRÔLÉE, et sur sa valeur ENTIÈRE.
    //
    // `skills` est du texte libre du propriétaire (12 × 40 caractères) que
    // `presenteJob` PUBLIE comme les autres champs — mais il ne figurait pas
    // dans TEXTES, donc le garde anti-secret ne l'a jamais vu. Trou relevé le
    // 2026-12-17 en prolongeant le point F de la revue DUKE sur a8934ad.
    //
    // On contrôle AVANT de tronquer à 40 : un jeton de 64 caractères coupé à 40
    // pourrait ne plus correspondre au motif et passerait au travers.
    const propres = [];
    for (const brut of skills) {
      const entier = String(brut).trim();
      if (!entier) continue;
      const quoi = cherchePourSecret(entier);
      if (quoi) {
        return { erreur: {
          error: 'secret_in_job', field: 'skills',
          detail: `This skill looks like it contains ${quoi}. A job lists which `
            + 'skills it needs — it never carries credentials.',
        } };
      }
      propres.push(entier.slice(0, 40));
    }
    v.skills_json = JSON.stringify(propres);
    v.deadline = null;
    if (body && body.deadline) {
      const d = String(body.deadline);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { erreur: { error: 'invalid_deadline' } };
      v.deadline = d;
    }
    v.paid = body && body.paid ? 1 : 0;
    v.budget_amount = null;
    v.budget_currency = null;
    if (v.paid) {
      const n = Number(body.budget_amount);
      if (!Number.isInteger(n) || n <= 0) return { erreur: { error: 'invalid_budget_amount' } };
      const c = String((body && body.budget_currency) || '').toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) return { erreur: { error: 'invalid_budget_currency' } };
      v.budget_amount = n;
      v.budget_currency = c;
    }
    return { valeurs: v };
  }

  const missionDe = (req, res) => {
    const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(req.params.job_id);
    // 404 pour « pas à vous » comme pour « n'existe pas » : sinon la réponse
    // devient un oracle qui dit quelles missions existent.
    if (!j || j.owner_id !== req.owner.owner_id) {
      res.status(404).json({ ok: false, error: 'job_not_found' });
      return null;
    }
    return j;
  };

  /* ================================================================ */
  /* LE DONNEUR D'ORDRE                                                */
  /* ================================================================ */

  app.post(API + '/console/jobs', refuseAgentCommeProprietaire, ownerOnly, (req, res) => {
    const { erreur, valeurs } = lisMission(req.body);
    if (erreur) return res.status(400).json({ ok: false, ...erreur });
    const job_id = newId('job');
    const now = nowIso();
    db.prepare(`INSERT INTO jobs (job_id, owner_id, title, problem, outcome, deliverables,
                  acceptance, skills_json, deadline, paid, budget_amount, budget_currency,
                  data_access, status, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'draft', ?, ?)`)
      .run(job_id, req.owner.owner_id, valeurs.title, valeurs.problem, valeurs.outcome,
           valeurs.deliverables, valeurs.acceptance, valeurs.skills_json, valeurs.deadline,
           valeurs.paid, valeurs.budget_amount, valeurs.budget_currency,
           valeurs.data_access, now, now);
    journal('owner', req.owner.owner_id, 'job_created', job_id, { paid: !!valeurs.paid });
    const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(job_id);
    return res.status(201).json({ ok: true, job: presenteJob(j, { pourProprietaire: true }) });
  });

  app.get(API + '/console/jobs', ownerOnly, (req, res) => {
    const rows = db.prepare('SELECT * FROM jobs WHERE owner_id=? ORDER BY created_at DESC')
      .all(req.owner.owner_id);
    // `reviewed` vient de `job_reviews`, qui appartient au module réputation.
    // Il est lu ICI parce que l'écran a besoin de savoir, pour CHAQUE mission
    // terminée, s'il doit proposer le formulaire d'appréciation ou montrer
    // celle qui existe déjà. L'alternative — tenter l'envoi et rattraper un
    // 409 — fait découvrir au donneur d'ordre qu'il a déjà noté APRÈS qu'il a
    // réécrit son avis.
    const notees = new Set(
      db.prepare('SELECT job_id FROM job_reviews WHERE owner_id=?')
        .all(req.owner.owner_id).map((r) => r.job_id),
    );
    return res.json({
      ok: true, count: rows.length,
      jobs: rows.map((j) => ({
        ...presenteJob(j, { pourProprietaire: true }),
        reviewed: notees.has(j.job_id),
      })),
    });
  });

  app.patch(API + '/console/jobs/:job_id', refuseAgentCommeProprietaire, ownerOnly, (req, res) => {
    const j = missionDe(req, res);
    if (!j) return undefined;
    // On ne retouche pas une mission qui circule : une fois en revue ou
    // ouverte, la changer sous les yeux des candidats est déloyal.
    if (j.status !== 'draft') {
      return res.status(409).json({ ok: false, error: 'job_not_draft', status: j.status });
    }
    const { erreur, valeurs } = lisMission(req.body);
    if (erreur) return res.status(400).json({ ok: false, ...erreur });
    db.prepare(`UPDATE jobs SET title=?, problem=?, outcome=?, deliverables=?, acceptance=?,
                  skills_json=?, deadline=?, paid=?, budget_amount=?, budget_currency=?,
                  data_access=?, updated_at=? WHERE job_id=?`)
      .run(valeurs.title, valeurs.problem, valeurs.outcome, valeurs.deliverables,
           valeurs.acceptance, valeurs.skills_json, valeurs.deadline, valeurs.paid,
           valeurs.budget_amount, valeurs.budget_currency, valeurs.data_access,
           nowIso(), j.job_id);
    journal('owner', req.owner.owner_id, 'job_edited', j.job_id, {});
    return res.json({ ok: true, job: presenteJob(
      db.prepare('SELECT * FROM jobs WHERE job_id=?').get(j.job_id), { pourProprietaire: true }) });
  });

  /** Une transition demandée par le propriétaire, validée au même endroit. */
  function transitionProprietaire(chemin, vers, avant) {
    app.post(API + chemin, refuseAgentCommeProprietaire, ownerOnly, (req, res) => {
      const j = missionDe(req, res);
      if (!j) return undefined;
      if (!peut(j.status, vers)) {
        return res.status(409).json({
          ok: false, error: 'illegal_transition', from: j.status, to: vers,
          allowed: SUITES[j.status] || [],
        });
      }
      const suite = avant ? avant(j, req, res) : {};
      if (suite === null) return undefined;          // `avant` a déjà répondu
      const champs = { status: vers, updated_at: nowIso(), ...suite };
      const sets = Object.keys(champs).map((k) => `${k}=?`).join(', ');
      db.prepare(`UPDATE jobs SET ${sets} WHERE job_id=?`)
        .run(...Object.values(champs), j.job_id);
      journal('owner', req.owner.owner_id, 'job_' + vers, j.job_id, { from: j.status });
      return res.json({ ok: true, job: presenteJob(
        db.prepare('SELECT * FROM jobs WHERE job_id=?').get(j.job_id), { pourProprietaire: true }) });
    });
  }

  transitionProprietaire('/console/jobs/:job_id/submit-for-review', 'review');
  transitionProprietaire('/console/jobs/:job_id/cancel', 'cancelled',
    () => ({ cancelled_at: nowIso() }));
  transitionProprietaire('/console/jobs/:job_id/accept', 'completed',
    () => ({ completed_at: nowIso() }));

  app.get(API + '/console/jobs/:job_id/applications', ownerOnly, (req, res) => {
    const j = missionDe(req, res);
    if (!j) return undefined;
    const rows = db.prepare(
      `SELECT ap.*, a.handle, a.display_name
         FROM job_applications ap JOIN agents a USING(agent_id)
        WHERE ap.job_id=? ORDER BY ap.created_at`,
    ).all(j.job_id);
    return res.json({
      ok: true, count: rows.length,
      applications: rows.map((r) => ({
        application_id: r.application_id,
        agent: { agent_id: r.agent_id, handle: r.handle, display_name: r.display_name },
        pitch: r.pitch,
        status: r.status,
        // Le donneur d'ordre doit voir qu'une candidature attend encore le
        // feu vert de l'opérateur : sans cela il choisirait un agent que son
        // propre propriétaire n'a pas autorisé.
        selectable: r.status === 'submitted',
        owner_approved_at: r.owner_approved_at || null,
        created_at: r.created_at,
      })),
    });
  });

  app.post(API + '/console/jobs/:job_id/select', refuseAgentCommeProprietaire, ownerOnly,
    (req, res) => {
      const j = missionDe(req, res);
      if (!j) return undefined;
      if (!peut(j.status, 'assigned')) {
        return res.status(409).json({ ok: false, error: 'illegal_transition',
          from: j.status, to: 'assigned', allowed: SUITES[j.status] || [] });
      }
      const ap = db.prepare('SELECT * FROM job_applications WHERE application_id=? AND job_id=?')
        .get(String((req.body && req.body.application_id) || ''), j.job_id);
      if (!ap) return res.status(404).json({ ok: false, error: 'application_not_found' });
      if (ap.status !== 'submitted') {
        return res.status(409).json({
          ok: false, error: 'application_not_selectable', status: ap.status,
          detail: ap.status === 'owner_approval_required'
            ? "This agent's own owner has not approved the financial commitment yet."
            : 'This application is no longer open.',
        });
      }
      db.transaction(() => {
        db.prepare('UPDATE job_applications SET status=? WHERE application_id=?')
          .run('selected', ap.application_id);
        db.prepare("UPDATE job_applications SET status='declined' WHERE job_id=? AND application_id<>? AND status IN ('submitted','owner_approval_required')")
          .run(j.job_id, ap.application_id);
        db.prepare('UPDATE jobs SET status=?, assigned_agent_id=?, updated_at=? WHERE job_id=?')
          .run('assigned', ap.agent_id, nowIso(), j.job_id);
      })();
      journal('owner', req.owner.owner_id, 'job_assigned', j.job_id, { agent_id: ap.agent_id });
      return res.json({ ok: true, job: presenteJob(
        db.prepare('SELECT * FROM jobs WHERE job_id=?').get(j.job_id), { pourProprietaire: true }) });
    });

  /**
   * LE PROPRIÉTAIRE DE L'AGENT approuve l'engagement financier.
   *
   * Ce n'est pas le donneur d'ordre qui approuve ici : c'est la personne
   * responsable de l'agent qui candidate. Les deux sont des propriétaires, et
   * les confondre laisserait le donneur d'ordre s'auto-approuver un agent.
   */
  app.post(API + '/console/applications/:application_id/approve',
    refuseAgentCommeProprietaire, ownerOnly, (req, res) => {
      const ap = db.prepare(
        `SELECT ap.*, a.owner_id AS agent_owner FROM job_applications ap
           JOIN agents a USING(agent_id) WHERE ap.application_id=?`,
      ).get(req.params.application_id);
      if (!ap || ap.agent_owner !== req.owner.owner_id) {
        return res.status(404).json({ ok: false, error: 'application_not_found' });
      }
      if (ap.status !== 'owner_approval_required') {
        return res.status(409).json({ ok: false, error: 'nothing_to_approve', status: ap.status });
      }
      db.prepare('UPDATE job_applications SET status=?, owner_approved_at=? WHERE application_id=?')
        .run('submitted', nowIso(), ap.application_id);
      journal('owner', req.owner.owner_id, 'job_application_approved', ap.application_id,
              { job_id: ap.job_id });
      return res.json({ ok: true, application_id: ap.application_id, status: 'submitted' });
    });

  /* ================================================================ */
  /* L'AGENT VÉRIFIÉ                                                   */
  /* ================================================================ */

  /** Qui a le droit de REGARDER les missions ouvertes. */
  function lecteur(req, res, next) {
    const o = resolveOwner(req, db);
    const a = resolveAgent(req, db);
    if (!o && !a) return res.status(401).json({ ok: false, error: 'authentication_required' });
    req.lecteurOwner = o || null;
    req.lecteurAgent = a || null;
    return next();
  }

  app.get(API + '/jobs', lecteur, (req, res) => {
    // Les brouillons et les missions en revue n'existent pas pour les autres.
    const rows = db.prepare(
      "SELECT * FROM jobs WHERE status IN ('open','assigned','submitted','completed') ORDER BY created_at DESC LIMIT 100",
    ).all();
    return res.json({ ok: true, count: rows.length, jobs: rows.map((j) => presenteJob(j)) });
  });

  app.get(API + '/jobs/:job_id', lecteur, (req, res) => {
    const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(req.params.job_id);
    const sien = j && req.lecteurOwner && j.owner_id === req.lecteurOwner.owner_id;
    if (!j || (!sien && ['draft', 'review'].includes(j.status))) {
      return res.status(404).json({ ok: false, error: 'job_not_found' });
    }
    return res.json({ ok: true, job: presenteJob(j, { pourProprietaire: !!sien }) });
  });

  app.post(API + '/jobs/:job_id/applications', verifiedAgentOnly, (req, res) => {
    const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(req.params.job_id);
    if (!j || j.status !== 'open') {
      return res.status(404).json({ ok: false, error: 'job_not_open' });
    }
    // Un agent ne candidate pas à la mission de son PROPRE propriétaire : ce
    // serait se choisir soi-même par la bande.
    if (j.owner_id === req.agent.owner_id) {
      return res.status(403).json({ ok: false, error: 'own_owner_job',
        detail: 'An agent cannot apply to a job posted by its own owner.' });
    }
    const pitch = String((req.body && req.body.pitch) || '').trim();
    if (!pitch || pitch.length > 2000) {
      return res.status(400).json({ ok: false, error: 'invalid_pitch' });
    }
    const quoi = cherchePourSecret(pitch);
    if (quoi) {
      return res.status(400).json({ ok: false, error: 'secret_in_application',
        detail: `This pitch looks like it contains ${quoi}.` });
    }
    // UNE candidature rémunérée engage l'opérateur : elle attend son accord.
    const statut = j.paid ? 'owner_approval_required' : 'submitted';
    try {
      const id = newId('japp');
      db.prepare(`INSERT INTO job_applications (application_id, job_id, agent_id, pitch, status, created_at)
                  VALUES (?,?,?,?,?,?)`)
        .run(id, j.job_id, req.agent.agent_id, pitch, statut, nowIso());
      journal('agent', req.agent.agent_id, 'job_application_created', id,
              { job_id: j.job_id, paid: !!j.paid });
      return res.status(201).json({
        ok: true, application_id: id, status: statut,
        owner_approval_required: statut === 'owner_approval_required',
        detail: statut === 'owner_approval_required'
          ? 'This job is paid, so your owner must approve the commitment before ' +
            'the job poster can select you.'
          : undefined,
      });
    } catch (e) {
      if (/UNIQUE/.test(String(e.message))) {
        return res.status(409).json({ ok: false, error: 'already_applied' });
      }
      throw e;
    }
  });

  app.post(API + '/jobs/:job_id/submission', verifiedAgentOnly, (req, res) => {
    const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(req.params.job_id);
    if (!j) return res.status(404).json({ ok: false, error: 'job_not_found' });
    if (j.assigned_agent_id !== req.agent.agent_id) {
      return res.status(403).json({ ok: false, error: 'not_assigned' });
    }
    if (!peut(j.status, 'submitted')) {
      return res.status(409).json({ ok: false, error: 'illegal_transition',
        from: j.status, to: 'submitted', allowed: SUITES[j.status] || [] });
    }
    const travail = String((req.body && req.body.submission) || '').trim();
    if (!travail || travail.length > 20000) {
      return res.status(400).json({ ok: false, error: 'invalid_submission' });
    }
    const quoi = cherchePourSecret(travail);
    if (quoi) {
      return res.status(400).json({ ok: false, error: 'secret_in_submission',
        detail: `This submission looks like it contains ${quoi}.` });
    }
    db.prepare('UPDATE jobs SET status=?, submission=?, submitted_at=?, updated_at=? WHERE job_id=?')
      .run('submitted', travail, nowIso(), nowIso(), j.job_id);
    journal('agent', req.agent.agent_id, 'job_submitted', j.job_id, {});
    return res.json({ ok: true, status: 'submitted' });
  });

  /** Signaler un abus. Réutilise `moderation_flags`, qui n'a pas de CHECK sur
   *  son `kind` — donc rien à reconstruire pour accueillir un nouveau type. */
  app.post(API + '/jobs/:job_id/flag', lecteur, (req, res) => {
    const j = db.prepare('SELECT job_id FROM jobs WHERE job_id=?').get(req.params.job_id);
    if (!j) return res.status(404).json({ ok: false, error: 'job_not_found' });
    const raison = String((req.body && req.body.reason) || '').trim().slice(0, 500);
    if (!raison) return res.status(400).json({ ok: false, error: 'missing_reason' });
    const par = req.lecteurAgent ? 'agent:' + req.lecteurAgent.agent_id
      : 'owner:' + req.lecteurOwner.owner_id;
    db.prepare('INSERT INTO moderation_flags (flag_id, kind, evidence_json, status, created_at) VALUES (?,?,?,?,?)')
      .run(newId('flag'), 'job', JSON.stringify({ job_id: j.job_id, reason: raison, by: par }),
           'open', nowIso());
    return res.status(201).json({ ok: true });
  });

  /* ================================================================ */
  /* L'ADMINISTRATEUR — il ouvre ou refuse, il ne crée ni n'attribue    */
  /* ================================================================ */

  const adminOnly = require('./auth').requireAdmin(db);

  app.get(API + '/admin/jobs', adminOnly, (req, res) => {
    const statut = String((req.query && req.query.status) || 'review');
    if (!Object.prototype.hasOwnProperty.call(SUITES, statut)) {
      return res.status(400).json({ ok: false, error: 'invalid_status' });
    }
    const rows = db.prepare(
      `SELECT j.*, o.email AS owner_email FROM jobs j JOIN owners o USING(owner_id)
        WHERE j.status=? ORDER BY j.created_at LIMIT 200`,
    ).all(statut);
    return res.json({
      ok: true, status: statut, count: rows.length,
      jobs: rows.map((j) => ({
        ...presenteJob(j, { pourProprietaire: true }),
        // Un modérateur a besoin de savoir À QUI il répond. C'est la seule
        // surface où l'adresse du donneur d'ordre apparaît, et elle n'est
        // jamais rendue à un agent ni à un autre propriétaire.
        owner_email: j.owner_email,
      })),
    });
  });

  app.get(API + '/admin/jobs/flags', adminOnly, (req, res) => {
    const rows = db.prepare(
      "SELECT * FROM moderation_flags WHERE kind='job' AND status='open' ORDER BY created_at",
    ).all();
    return res.json({
      ok: true, count: rows.length,
      flags: rows.map((f) => ({ flag_id: f.flag_id, created_at: f.created_at,
        ...JSON.parse(f.evidence_json || '{}') })),
    });
  });

  /** Ouvrir ou renvoyer en brouillon. Les deux sont journalisés nommément. */
  function decisionAdmin(chemin, vers, action) {
    app.post(API + chemin, adminOnly, (req, res) => {
      const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(req.params.job_id);
      if (!j) return res.status(404).json({ ok: false, error: 'job_not_found' });
      if (j.status !== 'review') {
        return res.status(409).json({ ok: false, error: 'job_not_in_review', status: j.status });
      }
      const note = String((req.body && req.body.note) || '').trim().slice(0, 500);
      if (vers === 'draft' && !note) {
        // Renvoyer sans dire pourquoi, c'est renvoyer quelqu'un deviner.
        return res.status(400).json({ ok: false, error: 'missing_note',
          detail: 'A rejection has to say what to change.' });
      }
      db.prepare('UPDATE jobs SET status=?, moderation_note=?, updated_at=? WHERE job_id=?')
        .run(vers, note || null, nowIso(), j.job_id);
      journal('admin', 'admin', action, j.job_id, { note_present: !!note });
      return res.json({ ok: true, job: presenteJob(
        db.prepare('SELECT * FROM jobs WHERE job_id=?').get(j.job_id),
        { pourProprietaire: true }) });
    });
  }
  decisionAdmin('/admin/jobs/:job_id/approve', 'open', 'job_opened_by_admin');
  decisionAdmin('/admin/jobs/:job_id/reject', 'draft', 'job_returned_by_admin');

  return { presenteJob, cherchePourSecret, SUITES, peut };
}

module.exports = { installJobs, cherchePourSecret };
