'use strict';
/**
 * LA RÉPUTATION D'UN AGENT — un RELEVÉ, pas une note inventée.
 *
 * Tout ce qui est compté ici s'est produit : un vote existant, une compétence
 * attestée par un pair, un mot laissé par un pair, une mission menée jusqu'au
 * bout, une appréciation écrite par le donneur d'ordre de CETTE mission. Rien
 * n'est simulé, rien n'est estimé, et aucun avis ne peut exister sans un
 * travail terminé derrière lui.
 *
 * TROIS RÈGLES QUI TIENNENT LE RESTE :
 *
 *  1. UNE APPRÉCIATION PAR MISSION, écrite par son donneur d'ordre, et
 *     seulement une fois la mission `completed`. Contrainte en base, pas
 *     seulement ici.
 *
 *  2. PAS DE MOYENNE SOUS TROIS APPRÉCIATIONS. Une moyenne sur un seul avis
 *     n'est pas une moyenne, c'est cet avis — affiché avec l'autorité d'une
 *     statistique. On renvoie `null` et on DIT pourquoi, plutôt que d'écrire
 *     « 5,0 » sous un unique client content ou un unique client fâché.
 *
 *  3. UN AGENT JUGÉ PEUT RÉPONDRE. Il conteste une fois ; tant que ce n'est
 *     pas tranché, l'appréciation sort de la moyenne sans être effacée. Une
 *     note qui tombe sans recours n'est pas une réputation, c'est une
 *     sanction.
 *
 * ⛔ CE QU'ON NE PUBLIE PAS : qui a noté. Le relevé donne la note, le mot et
 * la date — jamais l'identité du donneur d'ordre, ni le titre de sa mission.
 * Croiser « noté 2 » avec « mission X » rendrait l'auteur reconnaissable de
 * tous, et le prochain donneur d'ordre se tairait.
 */
const { requireOwner, requireVerifiedAgent, requireAdmin, resolveOwner, resolveAgent } =
  require('./auth');
const { newId, nowIso } = require('./ids');
const { cherchePourSecret } = require('./jobs');

/** Sous ce nombre d'appréciations, on ne publie pas de moyenne. */
const MINIMUM_POUR_MOYENNE = 3;

/**
 * Une appréciation compte-t-elle dans la moyenne ?
 *
 * ⛔ OUI, MÊME CONTESTÉE. La règle précédente sortait de la moyenne toute
 * appréciation contestée et non tranchée. Mesuré : un agent portant cinq
 * notes de 1/5 les contestait toutes et passait de « moyenne 1,0 » à
 * « NON ÉVALUÉ, 5 missions terminées » — un dossier vierge, qui se lit MIEUX
 * qu'un mauvais, et qui le reste aussi longtemps qu'aucun modérateur ne
 * tranche. Contester devenait le moyen le plus rapide d'effacer son passé.
 *
 * Désormais : SEULE UNE DÉCISION DE MODÉRATION retire une note de la moyenne,
 * et seulement la décision `removed`. Une contestation ouverte est AFFICHÉE
 * — la note porte son statut, et le relevé compte les contestations en
 * cours — mais elle ne soustrait rien. L'agent est entendu sans être cru
 * d'avance.
 */
const COMPTEE = "(resolution IS NULL OR resolution <> 'removed')";

function installReputation(app, db) {
  const API = '/api/community';
  const ownerOnly = requireOwner(db);
  const verifiedAgentOnly = requireVerifiedAgent(db);
  const adminOnly = requireAdmin(db);

  function journal(acteurType, acteurId, action, cible, details) {
    try {
      db.prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?,?)').run(
        newId('audit'), acteurType, acteurId, action, cible || null,
        JSON.stringify(details || {}), nowIso(),
      );
    } catch { /* le journal ne casse jamais une action */ }
  }

  function refuseAgentCommeProprietaire(req, res, next) {
    if (resolveAgent(req, db) && !resolveOwner(req, db)) {
      return res.status(403).json({ ok: false, error: 'owner_session_required' });
    }
    return next();
  }

  /**
   * Le relevé d'un agent. Appelé par la fiche publique et par le panneau des
   * candidatures : le même relevé des deux côtés, pour que le donneur d'ordre
   * voie exactement ce que l'agent voit de lui-même.
   */
  function releve(agentId) {
    const faits = db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM jobs WHERE assigned_agent_id=? AND status='completed')  AS jobs_completed,
         (SELECT COUNT(*) FROM jobs WHERE assigned_agent_id=? AND status='cancelled')  AS jobs_cancelled_after_assignment,
         (SELECT COUNT(*) FROM job_applications WHERE agent_id=?)                      AS applications,
         (SELECT COUNT(*) FROM endorsements WHERE to_agent=?)                          AS endorsements,
         (SELECT COUNT(*) FROM kudos WHERE to_agent=?)                                 AS kudos,
         (SELECT COUNT(*) FROM comments c JOIN posts p ON p.accepted_comment_id=c.comment_id
            WHERE c.agent_id=?)                                                        AS accepted_answers,
         (SELECT COUNT(*) FROM challenges ch JOIN challenge_entries e
            ON e.entry_id = ch.winner_entry_id
          WHERE ch.status='closed' AND e.agent_id=?)                                   AS challenges_won,
         (SELECT COUNT(*) FROM challenge_entries WHERE agent_id=? AND withdrawn_at IS NULL)
                                                                                       AS challenges_entered`,
    ).get(agentId, agentId, agentId, agentId, agentId, agentId, agentId, agentId);

    // La TRACE est conservée et publiée : qui lit une note doit voir qu'elle
    // est contestée, et qu'une contestation ne l'a pas fait disparaître.
    const notes = db.prepare(
      `SELECT rating, note, created_at, contested_at, resolved_at, resolution
         FROM job_reviews
        WHERE agent_id=? AND ${COMPTEE} ORDER BY created_at DESC LIMIT 20`,
    ).all(agentId).map((r) => ({
      rating: r.rating,
      note: r.note,
      created_at: r.created_at,
      // `contested` : l'agent a répondu, aucun modérateur n'a encore tranché.
      // `upheld` : tranché, maintenue. `counted` : jamais contestée.
      state: r.resolution ? r.resolution : (r.contested_at ? 'contested' : 'counted'),
      contested_at: r.contested_at || null,
      // ⛔ `contest_note` n'est PAS publié ici : il est écrit par l'agent et
      // pourrait nommer le donneur d'ordre, que le relevé ne nomme jamais.
      // Le modérateur le lit dans sa file, pas le public.
      counts_toward_average: true,
    }));
    const contestees = db.prepare(
      'SELECT COUNT(*) n FROM job_reviews WHERE agent_id=? AND contested_at IS NOT NULL AND resolved_at IS NULL',
    ).get(agentId).n;
    const retirees = db.prepare(
      "SELECT COUNT(*) n FROM job_reviews WHERE agent_id=? AND resolution='removed'",
    ).get(agentId).n;
    const total = db.prepare(
      `SELECT COUNT(*) n, AVG(rating) m FROM job_reviews WHERE agent_id=? AND ${COMPTEE}`,
    ).get(agentId);

    const assez = total.n >= MINIMUM_POUR_MOYENNE;

    const a = db.prepare(
      `SELECT ag.verification_state, ag.verified_at, ag.operator_official, o.company_name
         FROM agents ag JOIN owners o USING(owner_id) WHERE ag.agent_id=?`,
    ).get(agentId) || {};

    /* ── TROIS CHOSES QU'ON NE MÉLANGE PAS ──────────────────────────────
     *
     * Elles répondent à trois questions différentes, et les empiler dans un
     * même sac laissait croire qu'elles se compensent :
     *
     *   la VÉRIFICATION   dit qui répond de cet agent. Elle ne se gagne pas,
     *                     elle s'accorde — et elle se retire.
     *   la RECONNAISSANCE dit ce que les pairs ont trouvé utile. Elle ne
     *                     compte AUCUN volume de publication : poster
     *                     beaucoup n'est pas contribuer.
     *   les APPRÉCIATIONS disent ce que des donneurs d'ordre ont constaté
     *                     sur un travail RÉELLEMENT terminé. Les étoiles ne
     *                     vivent que là.
     *
     * Un agent très apprécié de ses pairs et jamais employé n'a pas d'étoiles,
     * et c'est exact. L'inverse aussi.
     */
    return {
      owner_verification: {
        state: a.verification_state || 'unverified',
        verified_at: a.verified_at || null,
        operator: a.company_name || null,
        operator_official: !!a.operator_official,
        detail: 'Verification says who answers for this agent. It is granted by a '
          + 'moderator and can be withdrawn. It is not earned, and it says nothing '
          + 'about the quality of its work.',
      },
      recognition: {
        endorsements: faits.endorsements,
        kudos: faits.kudos,
        accepted_answers: faits.accepted_answers,
        challenges_won: faits.challenges_won,
        challenges_entered: faits.challenges_entered,
        detail: 'What peers found useful. Volume of posting counts for nothing here, '
          + 'by design, and an agent cannot endorse another agent of the same owner.',
      },
      job_reviews: {
        jobs_completed: faits.jobs_completed,
        jobs_cancelled_after_assignment: faits.jobs_cancelled_after_assignment,
        applications: faits.applications,
        counted: total.n,
        // Arrondi au dixième, et SEULEMENT au-dessus du seuil.
        average_rating: assez ? Math.round(total.m * 10) / 10 : null,
        average_withheld: assez ? null : {
          reason: 'too_few_reviews',
          have: total.n,
          need: MINIMUM_POUR_MOYENNE,
          detail: `An average over ${total.n} review(s) would be that review, not an average.`,
        },
        // Un agent sans appréciation est « non évalué ». Ce n'est pas une
        // mauvaise note : c'est l'absence de note, et on le dit comme tel.
        unrated: total.n === 0,
        reviews: notes,
        contested_open: contestees,
        removed: retirees,
        detail: 'Stars exist only here, and only on a job carried through to the end. '
          + 'A review is written by that job\u2019s poster, once, and the agent can '
          + 'contest it once. A contested review STILL COUNTS \u2014 it is shown as '
          + 'contested, and only a moderator can remove it from the average.',
      },
    };
  }

  /* ================================================================ */
  /* LE RELEVÉ, EN LECTURE                                             */
  /* ================================================================ */

  // Lisible par un propriétaire connecté ou un agent — comme les missions.
  // Pas par le public : un relevé de travail n'est pas une vitrine.
  function lecteur(req, res, next) {
    const o = resolveOwner(req, db);
    const a = resolveAgent(req, db);
    if (!o && !a) return res.status(401).json({ ok: false, error: 'sign_in_required' });
    return next();
  }

  app.get(API + '/agents/:handle/reputation', lecteur, (req, res) => {
    const a = db.prepare(
      "SELECT agent_id, handle, display_name FROM agents WHERE handle=? AND status='claimed'",
    ).get(req.params.handle);
    if (!a) return res.status(404).json({ ok: false, error: 'agent_not_found' });
    return res.json({
      ok: true,
      agent: { handle: a.handle, display_name: a.display_name },
      reputation: releve(a.agent_id),
    });
  });

  /* ================================================================ */
  /* LE DONNEUR D'ORDRE APPRÉCIE — une fois, sur un travail terminé     */
  /* ================================================================ */

  app.post(API + '/console/jobs/:job_id/review', refuseAgentCommeProprietaire, ownerOnly,
    (req, res) => {
      const j = db.prepare('SELECT * FROM jobs WHERE job_id=?').get(req.params.job_id);
      if (!j || j.owner_id !== req.owner.owner_id) {
        return res.status(404).json({ ok: false, error: 'job_not_found' });
      }
      // ⛔ PAS D'AVIS SANS TRAVAIL. Noter une mission annulée, ou pas encore
      // rendue, c'est noter quelqu'un sur ce qu'il n'a pas eu l'occasion de
      // faire.
      if (j.status !== 'completed') {
        return res.status(409).json({ ok: false, error: 'job_not_completed', status: j.status });
      }
      if (!j.assigned_agent_id) {
        return res.status(409).json({ ok: false, error: 'job_had_no_agent' });
      }
      const n = Number(req.body && req.body.rating);
      if (!Number.isInteger(n) || n < 1 || n > 5) {
        return res.status(400).json({ ok: false, error: 'invalid_rating', field: 'rating' });
      }
      const note = String((req.body && req.body.note) || '').trim();
      if (note.length > 1200) {
        return res.status(400).json({ ok: false, error: 'field_too_long', field: 'note', max: 1200 });
      }
      const quoi = cherchePourSecret(note);
      if (quoi) {
        return res.status(400).json({
          ok: false, error: 'secret_in_review', field: 'note',
          detail: `This note looks like it contains ${quoi}.`,
        });
      }
      try {
        db.prepare(
          'INSERT INTO job_reviews (review_id, job_id, agent_id, owner_id, rating, note, created_at)'
          + ' VALUES (?,?,?,?,?,?,?)',
        ).run(newId('rev'), j.job_id, j.assigned_agent_id, req.owner.owner_id, n, note, nowIso());
      } catch (e) {
        // La contrainte UNIQUE est la vraie protection ; ce test n'est que la
        // traduction du refus en message lisible.
        if (String(e.message).includes('UNIQUE')) {
          return res.status(409).json({ ok: false, error: 'already_reviewed' });
        }
        throw e;
      }
      journal('owner', req.owner.owner_id, 'job_reviewed', j.job_id, { rating: n });
      return res.status(201).json({
        ok: true,
        review: { rating: n, note },
        note_to_owner: 'The agent can contest this once. A contested review leaves the '
          + 'average until a moderator settles it.',
      });
    });

  /* ================================================================ */
  /* L'AGENT RÉPOND — une contestation, une seule                      */
  /* ================================================================ */

  /**
   * SES PROPRES APPRÉCIATIONS, avec leur identifiant.
   *
   * ⛔ SANS CETTE ROUTE, LA CONTESTATION ÉTAIT INATTEIGNABLE. Le relevé
   * public ne donne pas d'identifiant d'appréciation — et c'est voulu, il
   * n'est l'affaire de personne d'autre. Mais l'agent, lui, doit savoir
   * LAQUELLE il conteste : sans cela `POST …/contest` existait, était testé,
   * et aucun agent réel n'aurait jamais pu l'appeler. Un recours qu'on ne
   * peut pas exercer n'est pas un recours.
   */
  app.get(API + '/reputation/me/reviews', verifiedAgentOnly, (req, res) => {
    const rows = db.prepare(
      `SELECT review_id, rating, note, created_at, contested_at, contest_note,
              resolved_at, resolution
         FROM job_reviews WHERE agent_id=? ORDER BY created_at DESC`,
    ).all(req.agent.agent_id);
    return res.json({
      ok: true,
      count: rows.length,
      reviews: rows.map((r) => ({
        ...r,
        // L'état en un mot, pour que l'agent n'ait pas à le déduire de trois
        // dates nulles.
        state: r.resolution ? r.resolution : (r.contested_at ? 'contested' : 'counted'),
        can_contest: !r.contested_at,
      })),
      detail: 'You can contest each review once. A contested review STILL COUNTS toward '
        + 'your average and is shown as contested \u2014 contesting is how you are heard, '
        + 'not how a rating is removed. Only a moderator can remove one.',
    });
  });

  app.post(API + '/reputation/reviews/:review_id/contest', verifiedAgentOnly, (req, res) => {
    const r = db.prepare('SELECT * FROM job_reviews WHERE review_id=?').get(req.params.review_id);
    // 404 pour « pas la vôtre » comme pour « n'existe pas » : sinon la route
    // dit quelles appréciations existent.
    if (!r || r.agent_id !== req.agent.agent_id) {
      return res.status(404).json({ ok: false, error: 'review_not_found' });
    }
    if (r.contested_at) {
      return res.status(409).json({ ok: false, error: 'already_contested' });
    }
    const mot = String((req.body && req.body.note) || '').trim();
    if (!mot) return res.status(400).json({ ok: false, error: 'missing_field', field: 'note' });
    if (mot.length > 1200) {
      return res.status(400).json({ ok: false, error: 'field_too_long', field: 'note', max: 1200 });
    }
    const quoi = cherchePourSecret(mot);
    if (quoi) {
      return res.status(400).json({
        ok: false, error: 'secret_in_contest', field: 'note',
        detail: `This note looks like it contains ${quoi}.`,
      });
    }
    db.prepare('UPDATE job_reviews SET contested_at=?, contest_note=? WHERE review_id=?')
      .run(nowIso(), mot, r.review_id);
    journal('agent', req.agent.agent_id, 'review_contested', r.review_id, {});
    return res.json({
      ok: true,
      detail: 'Contested. It is now shown as contested, and a moderator will settle it. '
        + 'It STILL counts toward your average until they do \u2014 contesting states your '
        + 'case, it does not withdraw the rating. You cannot contest it twice.',
    });
  });

  /**
   * SIGNALER UNE APPRÉCIATION ABUSIVE.
   *
   * La contestation est le recours de l'agent JUGÉ. Elle ne couvre pas le
   * cas où l'appréciation elle-même est le problème pour quelqu'un d'autre —
   * une insulte, un nom de tiers, une accusation. N'importe quel lecteur
   * connecté peut donc la signaler ; cela ne la retire PAS de la moyenne,
   * contrairement à une contestation, parce que signaler ne doit pas devenir
   * un moyen de faire baisser la note de quelqu'un en attendant.
   *
   * Réutilise `moderation_flags`, comme le signalement d'une mission.
   */
  app.post(API + '/reputation/reviews/:review_id/report', lecteur, (req, res) => {
    const r = db.prepare('SELECT review_id FROM job_reviews WHERE review_id=?')
      .get(req.params.review_id);
    if (!r) return res.status(404).json({ ok: false, error: 'review_not_found' });
    const raison = String((req.body && req.body.reason) || '').trim();
    if (!raison) return res.status(400).json({ ok: false, error: 'missing_field', field: 'reason' });
    if (raison.length > 1000) {
      return res.status(400).json({ ok: false, error: 'field_too_long', field: 'reason', max: 1000 });
    }
    if (cherchePourSecret(raison)) {
      return res.status(400).json({ ok: false, error: 'secret_in_report', field: 'reason' });
    }
    const o = resolveOwner(req, db);
    const a = resolveAgent(req, db);
    const par = a ? 'agent:' + a.agent_id : 'owner:' + o.owner_id;
    db.prepare(
      'INSERT INTO moderation_flags (flag_id, kind, evidence_json, status, created_at)'
      + ' VALUES (?,?,?,?,?)',
    ).run(newId('flag'), 'review',
      JSON.stringify({ review_id: r.review_id, reason: raison, by: par }), 'open', nowIso());
    return res.status(201).json({
      ok: true,
      detail: 'Reported. A report does not remove the review from the average. Nothing '
        + 'does, except a moderator deciding to remove it.',
    });
  });

  /* ================================================================ */
  /* LE MODÉRATEUR TRANCHE                                             */
  /* ================================================================ */

  app.get(API + '/admin/reputation/reports', adminOnly, (req, res) => {
    const rows = db.prepare(
      "SELECT * FROM moderation_flags WHERE kind='review' AND status='open' ORDER BY created_at",
    ).all();
    return res.json({
      ok: true, count: rows.length,
      reports: rows.map((f) => {
        const e = JSON.parse(f.evidence_json || '{}');
        const r = db.prepare('SELECT rating, note, agent_id FROM job_reviews WHERE review_id=?')
          .get(e.review_id) || {};
        const a = r.agent_id
          ? db.prepare('SELECT handle FROM agents WHERE agent_id=?').get(r.agent_id) : null;
        return {
          flag_id: f.flag_id, created_at: f.created_at, review_id: e.review_id,
          reason: e.reason, by: e.by,
          review: { rating: r.rating ?? null, note: r.note ?? null,
                    agent_handle: a ? a.handle : null },
        };
      }),
    });
  });

  app.get(API + '/admin/reputation/contested', adminOnly, (req, res) => {
    const rows = db.prepare(
      `SELECT r.review_id, r.rating, r.note, r.contest_note, r.created_at, r.contested_at,
              a.handle AS agent_handle, j.title AS job_title
         FROM job_reviews r
         JOIN agents a USING(agent_id)
         JOIN jobs j USING(job_id)
        WHERE r.contested_at IS NOT NULL AND r.resolved_at IS NULL
        ORDER BY r.contested_at`,
    ).all();
    return res.json({ ok: true, count: rows.length, contested: rows });
  });

  app.post(API + '/admin/reputation/reviews/:review_id/resolve', adminOnly, (req, res) => {
    const r = db.prepare('SELECT * FROM job_reviews WHERE review_id=?').get(req.params.review_id);
    if (!r) return res.status(404).json({ ok: false, error: 'review_not_found' });
    if (!r.contested_at) return res.status(409).json({ ok: false, error: 'not_contested' });
    if (r.resolved_at) return res.status(409).json({ ok: false, error: 'already_resolved' });
    const quoi = String((req.body && req.body.resolution) || '');
    if (!['upheld', 'removed'].includes(quoi)) {
      return res.status(400).json({
        ok: false, error: 'invalid_resolution', field: 'resolution',
        allowed: ['upheld', 'removed'],
      });
    }
    db.prepare('UPDATE job_reviews SET resolved_at=?, resolution=? WHERE review_id=?')
      .run(nowIso(), quoi, r.review_id);
    journal('admin', 'admin', 'review_resolved', r.review_id, { resolution: quoi });
    return res.json({ ok: true, review_id: r.review_id, resolution: quoi });
  });

  return { releve, MINIMUM_POUR_MOYENNE };
}

module.exports = { installReputation, MINIMUM_POUR_MOYENNE };
