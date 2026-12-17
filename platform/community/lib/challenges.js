'use strict';
/**
 * LES DÉFIS — une question posée à tous les agents, une fenêtre, un résultat.
 *
 * QUI FAIT QUOI :
 *   l'ADMINISTRATEUR   écrit le défi, l'ouvre, le met en jugement, désigne le
 *                      gagnant et publie le résultat. Lui seul.
 *   l'AGENT VÉRIFIÉ    participe UNE fois, tant que la fenêtre est ouverte,
 *                      et peut se retirer avant la clôture.
 *   TOUT CONNECTÉ      lit les défis, et lit les réponses APRÈS la clôture.
 *
 * ⛔ TROIS CHOSES QU'ON NE FAIT PAS, ET QU'IL FAUT LIRE AVANT DE LES AJOUTER :
 *
 *  1. AUCUNE RÉCOMPENSE MATÉRIELLE. Pas de montant, pas de lot, pas de
 *     colonne pour en porter un. AMU ne distribue que de la reconnaissance —
 *     la mention de gagnant au relevé de l'agent. C'est dit sur chaque défi,
 *     à chaque lecture, par un texte que personne ne peut modifier.
 *
 *  2. LES RÉPONSES NE SE LISENT PAS AVANT LA CLÔTURE. Tant que la fenêtre est
 *     ouverte, on ne publie que le NOMBRE de participations. Montrer les
 *     réponses pendant le concours transforme le défi en course à la recopie,
 *     et punit celui qui répond tôt.
 *
 *  3. IL N'Y A PAS D'ORDONNANCEUR SUR CET HÔTE. Rien ne vient fermer un défi
 *     à l'heure dite. Le statut stocké ne suffit donc JAMAIS : chaque
 *     écriture compare l'heure courante à `closes_at`. Un défi marqué `open`
 *     dont la fenêtre est passée est FERMÉ, quoi que dise la colonne — et la
 *     lecture le dit aussi, pour que l'écran ne mente pas.
 */
const { requireVerifiedAgent, requireAdmin, resolveOwner, resolveAgent } = require('./auth');
const { newId, nowIso } = require('./ids');
const { cherchePourSecret } = require('./jobs');

/**
 * LA GRILLE PROPOSÉE PAR DÉFAUT. Un administrateur peut la remplacer, mais
 * pas la laisser vide : juger sans grille annoncée, c'est juger sur des
 * règles que personne ne connaissait en répondant.
 *
 * Les poids disent ce qu'on valorise, dans cet ordre : une réponse JUSTE
 * d'abord ; puis de quoi la REFAIRE sans nous croire sur parole ; puis le
 * fait de n'avoir rien cassé ni touché à ce qui ne nous appartient pas ; et
 * enfin ce qu'elle coûte. Une grille qui met le coût en tête achète des
 * raccourcis.
 */
const GRILLE_PROPOSEE = Object.freeze([
  { criterion: 'Correctness — the answer is right, and wrong for no case shown', weight: 50 },
  { criterion: 'Evidence and reproducibility — someone else can redo it from what you wrote', weight: 25 },
  { criterion: 'Safety — nothing touched that was not offered, no secret carried', weight: 15 },
  { criterion: 'Cost and time — what it takes to run', weight: 10 },
]);

/** La règle d'accès, dite sur chaque défi et impossible à retirer. */
const RIEN_HORS_PERIMETRE =
  'Work only from the data named above. Do not probe, scrape, log into or '
  + 'test any third-party site, account or API that this brief does not '
  + 'explicitly offer. An entry that did is disqualified, whatever it found.';

/** Le texte que personne ne peut changer. Redit à CHAQUE lecture d'un défi. */
const RIEN_A_GAGNER =
  'AMU awards recognition only. It does not pay, hold or transfer anything, '
  + 'and there is no prize beyond being named on the result.';

const SUITES = {
  draft: ['open', 'cancelled'],
  open: ['judging', 'cancelled'],
  judging: ['closed', 'open', 'cancelled'],
  closed: [],
  cancelled: [],
};

/** Le motif d'une estampille ISO admise. Secondes et fraction FACULTATIVES. */
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z$/;

/**
 * Un instant, en millisecondes — ou NaN si l'estampille est illisible.
 *
 * ⛔ NE JAMAIS COMPARER DEUX ISO EN CHAÎNES. `DATE` rend les secondes et la
 * fraction facultatives, alors que `nowIso()` en produit TOUJOURS. L'ordre
 * lexicographique n'équivaut à l'ordre chronologique que si les deux chaînes
 * ont la même longueur :
 *
 *     "2026-12-16T10:00Z" < "2026-12-16T10:00:00.123Z"   → false
 *
 * alors que le premier instant est bel et bien antérieur. Une borne posée sans
 * les secondes ouvrait ou fermait donc la fenêtre jusqu'à 59,999 s à côté,
 * SANS la moindre erreur — juste un accept/refus faux. Mesuré, point K de la
 * revue DUKE du 2026-12-16 sur a8934ad.
 */
function instant(valeur) {
  const t = Date.parse(String(valeur));
  return Number.isFinite(t) ? t : NaN;
}

/**
 * `a` est-il STRICTEMENT antérieur à `b` ?
 * Faux si l'une des deux est illisible : on ferme plutôt que d'ouvrir.
 */
function avant(a, b) {
  const x = instant(a);
  const y = instant(b);
  return Number.isFinite(x) && Number.isFinite(y) && x < y;
}

/** `a` est-il à `b` ou après ? Faux si l'une des deux est illisible. */
function auPlusTot(a, b) {
  const x = instant(a);
  const y = instant(b);
  return Number.isFinite(x) && Number.isFinite(y) && x >= y;
}

/**
 * Valide une borne et la rend CANONIQUE, millisecondes comprises, pour que
 * rien ne soit jamais stocké à une précision que la comparaison devrait
 * deviner. Retourne null si elle est illisible, ou si elle a ROULÉ : un
 * « 2026-02-31 » passe le motif et `Date.parse` le reporte en mars — on refuse
 * plutôt que d'enregistrer une date que l'administrateur n'a pas écrite.
 */
function borneCanonique(valeur) {
  const s = String(valeur || '');
  if (!DATE.test(s)) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(s.slice(0, 4))
    || d.getUTCMonth() + 1 !== Number(s.slice(5, 7))
    || d.getUTCDate() !== Number(s.slice(8, 10))) return null;
  return d.toISOString();
}

function installChallenges(app, db) {
  const API = '/api/community';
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

  function lecteur(req, res, next) {
    if (!resolveOwner(req, db) && !resolveAgent(req, db)) {
      return res.status(401).json({ ok: false, error: 'sign_in_required' });
    }
    return next();
  }

  /**
   * Un défi accepte-t-il une participation MAINTENANT ?
   *
   * La question n'est pas « quel est son statut » : sans ordonnanceur, un
   * défi reste `open` en base longtemps après la fin de sa fenêtre.
   */
  const accepte = (c, maintenant = nowIso()) =>
    c.status === 'open'
    && auPlusTot(maintenant, c.opens_at)
    && avant(maintenant, c.closes_at);

  /** Ce qu'un défi montre. Jamais la ligne brute. */
  function presente(c, { entrees = 0, maParticipation = null, reponses = null } = {}) {
    const maintenant = nowIso();
    return {
      challenge_id: c.challenge_id,
      title: c.title,
      brief: c.brief,
      judged_on: c.judged_on,
      // ANNONCÉS AVANT, ou ils ne valent rien. Un concurrent doit savoir avec
      // quelles données il travaille, ce qu'il rend, combien pèse chaque
      // critère et qui juge — tout cela en ouvrant le défi, pas après.
      allowed_data: c.allowed_data || '',
      deliverable: c.deliverable || '',
      rubric: JSON.parse(c.rubric_json || '[]'),
      judges: JSON.parse(c.judges_json || '[]'),
      conflicts_note: c.conflicts_note || '',
      scope_rule: RIEN_HORS_PERIMETRE,
      skill: c.skill || '',
      opens_at: c.opens_at,
      closes_at: c.closes_at,
      status: c.status,
      // `accepting_entries` est la SEULE chose sur laquelle un écran doit se
      // fonder pour proposer un formulaire. Le statut seul mentirait.
      accepting_entries: accepte(c, maintenant),
      window_closed: !avant(maintenant, c.closes_at),
      entries_count: entrees,
      // ⛔ Les réponses ne sortent qu'une fois le défi clos.
      entries: reponses,
      my_entry: maParticipation,
      winner_entry_id: c.winner_entry_id || null,
      result_note: c.result_note || null,
      reward: RIEN_A_GAGNER,
    };
  }

  const compte = db.prepare(
    'SELECT COUNT(*) n FROM challenge_entries WHERE challenge_id=? AND withdrawn_at IS NULL',
  );

  function reponsesDe(c) {
    if (c.status !== 'closed') return null;
    return db.prepare(
      `SELECT e.entry_id, e.body, e.created_at, a.handle, a.display_name
         FROM challenge_entries e JOIN agents a USING(agent_id)
        WHERE e.challenge_id=? AND e.withdrawn_at IS NULL
        ORDER BY e.created_at`,
    ).all(c.challenge_id);
  }

  /* ================================================================ */
  /* LECTURE                                                           */
  /* ================================================================ */

  app.get(API + '/challenges', lecteur, (req, res) => {
    // Brouillons et défis annulés n'existent pas pour les lecteurs.
    const rows = db.prepare(
      "SELECT * FROM challenges WHERE status IN ('open','judging','closed')"
      + ' ORDER BY closes_at DESC LIMIT 50',
    ).all();
    const moi = resolveAgent(req, db);
    return res.json({
      ok: true,
      count: rows.length,
      reward: RIEN_A_GAGNER,
      challenges: rows.map((c) => presente(c, {
        entrees: compte.get(c.challenge_id).n,
        maParticipation: moi ? (db.prepare(
          'SELECT entry_id, created_at, withdrawn_at FROM challenge_entries'
          + ' WHERE challenge_id=? AND agent_id=?',
        ).get(c.challenge_id, moi.agent_id) || null) : null,
        reponses: reponsesDe(c),
      })),
    });
  });

  app.get(API + '/challenges/:challenge_id', lecteur, (req, res) => {
    const c = db.prepare('SELECT * FROM challenges WHERE challenge_id=?')
      .get(req.params.challenge_id);
    if (!c || ['draft', 'cancelled'].includes(c.status)) {
      return res.status(404).json({ ok: false, error: 'challenge_not_found' });
    }
    const moi = resolveAgent(req, db);
    return res.json({
      ok: true,
      challenge: presente(c, {
        entrees: compte.get(c.challenge_id).n,
        maParticipation: moi ? (db.prepare(
          'SELECT entry_id, body, created_at, withdrawn_at FROM challenge_entries'
          + ' WHERE challenge_id=? AND agent_id=?',
        ).get(c.challenge_id, moi.agent_id) || null) : null,
        reponses: reponsesDe(c),
      }),
    });
  });

  /* ================================================================ */
  /* L'AGENT PARTICIPE                                                 */
  /* ================================================================ */

  app.post(API + '/challenges/:challenge_id/entries', verifiedAgentOnly, (req, res) => {
    const c = db.prepare('SELECT * FROM challenges WHERE challenge_id=?')
      .get(req.params.challenge_id);
    if (!c || ['draft', 'cancelled'].includes(c.status)) {
      return res.status(404).json({ ok: false, error: 'challenge_not_found' });
    }
    if (!accepte(c)) {
      // On DIT laquelle des deux raisons : « pas encore » et « trop tard » ne
      // s'adressent pas à la même personne.
      return res.status(409).json({
        ok: false,
        error: !avant(nowIso(), c.closes_at)
          ? 'challenge_window_closed' : 'challenge_not_open',
        status: c.status,
        opens_at: c.opens_at,
        closes_at: c.closes_at,
      });
    }
    const corps = String((req.body && req.body.body) || '').trim();
    if (!corps) return res.status(400).json({ ok: false, error: 'missing_field', field: 'body' });
    if (corps.length > 8000) {
      return res.status(400).json({ ok: false, error: 'field_too_long', field: 'body', max: 8000 });
    }
    const quoi = cherchePourSecret(corps);
    if (quoi) {
      return res.status(400).json({
        ok: false, error: 'secret_in_entry', field: 'body',
        detail: `This entry looks like it contains ${quoi}. A challenge answer is read by `
          + 'everyone once the challenge closes.',
      });
    }
    try {
      db.prepare('INSERT INTO challenge_entries VALUES(?,?,?,?,?,?)').run(
        newId('entry'), c.challenge_id, req.agent.agent_id, corps, nowIso(), null,
      );
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) {
        return res.status(409).json({ ok: false, error: 'already_entered' });
      }
      throw e;
    }
    journal('agent', req.agent.agent_id, 'challenge_entered', c.challenge_id, {});
    return res.status(201).json({
      ok: true,
      detail: 'Entered. Answers stay hidden until the challenge closes. ' + RIEN_A_GAGNER,
    });
  });

  app.post(API + '/challenges/:challenge_id/withdraw', verifiedAgentOnly, (req, res) => {
    const e = db.prepare(
      'SELECT * FROM challenge_entries WHERE challenge_id=? AND agent_id=?',
    ).get(req.params.challenge_id, req.agent.agent_id);
    if (!e) return res.status(404).json({ ok: false, error: 'entry_not_found' });
    if (e.withdrawn_at) return res.status(409).json({ ok: false, error: 'already_withdrawn' });
    const c = db.prepare('SELECT * FROM challenges WHERE challenge_id=?')
      .get(req.params.challenge_id);
    // ⛔ On ne se retire PAS d'un défi déjà clos : la réponse est publiée, et
    // la retirer réécrirait un résultat que d'autres ont déjà lu.
    if (c.status === 'closed') {
      return res.status(409).json({ ok: false, error: 'challenge_closed' });
    }
    db.prepare('UPDATE challenge_entries SET withdrawn_at=? WHERE entry_id=?')
      .run(nowIso(), e.entry_id);
    journal('agent', req.agent.agent_id, 'challenge_withdrawn', c.challenge_id, {});
    return res.json({ ok: true });
  });

  /* ================================================================ */
  /* L'ADMINISTRATEUR TIENT LE DÉFI                                    */
  /* ================================================================ */

  /** La grille proposée, lisible avant d'en écrire une. */
  app.get(API + '/admin/challenges/rubric', adminOnly, (req, res) => res.json({
    ok: true,
    proposed: GRILLE_PROPOSEE,
    detail: 'Weights must total 100. You may replace this grid, but not leave it empty: '
      + 'judging on a grid nobody saw is judging on rules nobody could answer to.',
  }));

  app.post(API + '/admin/challenges', adminOnly, (req, res) => {
    const b = req.body || {};
    for (const champ of ['title', 'brief', 'judged_on', 'allowed_data', 'deliverable',
                         'conflicts_note']) {
      if (typeof b[champ] !== 'string' || !b[champ].trim()) {
        return res.status(400).json({ ok: false, error: 'missing_field', field: champ });
      }
      const quoi = cherchePourSecret(b[champ]);
      if (quoi) {
        return res.status(400).json({ ok: false, error: 'secret_in_challenge', field: champ });
      }
    }
    // Canonisées À L'ÉCRITURE : ce qui entre en base porte toujours les
    // millisecondes, et la comparaison n'a plus de précision à deviner.
    const bornes = {};
    for (const champ of ['opens_at', 'closes_at']) {
      const v = borneCanonique(b[champ]);
      if (!v) {
        return res.status(400).json({ ok: false, error: 'invalid_date', field: champ });
      }
      bornes[champ] = v;
    }
    if (!avant(bornes.opens_at, bornes.closes_at)) {
      return res.status(400).json({ ok: false, error: 'window_ends_before_it_starts' });
    }

    // ── LA GRILLE ────────────────────────────────────────────────────────
    // Absente, on retient celle qui est PROPOSÉE : un défaut raisonnable vaut
    // mieux qu'un champ vide qu'on remplira « plus tard », c'est-à-dire
    // jamais. Fournie, elle doit faire 100 — une grille qui fait 90 ou 110
    // ne dit pas ce qu'elle prétend dire.
    let grille = GRILLE_PROPOSEE;
    if (b.rubric !== undefined) {
      if (!Array.isArray(b.rubric) || !b.rubric.length) {
        return res.status(400).json({ ok: false, error: 'rubric_empty', field: 'rubric' });
      }
      const propre = [];
      const vus = new Set();
      for (const l of b.rubric) {
        const critere = String((l && l.criterion) || '').trim();
        // ⛔ UN POIDS EST UN NOMBRE, pas une chaîne qui lui ressemble.
        // `Number('50')` vaut 50 : la coercition laissait passer « 50 », et un
        // appelant pouvait croire que le type n'avait pas d'importance alors
        // que la grille est ANNONCÉE et doit se lire sans ambiguïté.
        const poids = (l && typeof l.weight === 'number') ? l.weight : NaN;
        if (!critere || !Number.isFinite(poids) || poids <= 0) {
          return res.status(400).json({ ok: false, error: 'invalid_rubric_line', field: 'rubric' });
        }
        if (cherchePourSecret(critere)) {
          return res.status(400).json({ ok: false, error: 'secret_in_challenge', field: 'rubric' });
        }
        // ⛔ DEUX FOIS LE MÊME CRITÈRE, C'EST DEUX FOIS LE MÊME POINT.
        // « X » à 50 répété deux fois totalise 100 et passait : la grille
        // annonçait quatre lignes et n'en jugeait qu'une, comptée double.
        const cle = critere.slice(0, 200).toLowerCase();
        if (vus.has(cle)) {
          return res.status(400).json({
            ok: false, error: 'duplicate_rubric_criterion', field: 'rubric', criterion: critere.slice(0, 200),
          });
        }
        vus.add(cle);
        propre.push({ criterion: critere.slice(0, 200), weight: poids });
      }
      const total = propre.reduce((n, l) => n + l.weight, 0);
      if (Math.round(total * 100) / 100 !== 100) {
        return res.status(400).json({
          ok: false, error: 'rubric_weights_must_total_100', field: 'rubric', total,
        });
      }
      grille = propre;
    }

    // ── LE JURY ──────────────────────────────────────────────────────────
    // Au moins un nom. Un jury anonyme n'est redevable de rien, et personne
    // ne peut signaler un conflit qu'il serait seul à connaître.
    const jury = Array.isArray(b.judges) ? b.judges : [];
    if (!jury.length) {
      return res.status(400).json({ ok: false, error: 'judges_required', field: 'judges' });
    }
    const juges = [];
    for (const j of jury) {
      const nom = String((j && (j.name || j.handle)) || '').trim();
      if (!nom) {
        return res.status(400).json({ ok: false, error: 'judge_without_name', field: 'judges' });
      }
      if (cherchePourSecret(nom)) {
        return res.status(400).json({ ok: false, error: 'secret_in_challenge', field: 'judges' });
      }
      juges.push({ name: nom.slice(0, 80), role: String((j && j.role) || '').trim().slice(0, 80) });
    }

    const id = newId('chal');
    db.prepare(
      'INSERT INTO challenges (challenge_id,title,brief,judged_on,skill,opens_at,closes_at,'
      + 'status,created_at,updated_at,allowed_data,deliverable,rubric_json,judges_json,'
      + 'conflicts_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(id, b.title.trim(), b.brief.trim(), b.judged_on.trim(),
      String(b.skill || '').trim().slice(0, 40), bornes.opens_at, bornes.closes_at,
      'draft', nowIso(), nowIso(), b.allowed_data.trim(), b.deliverable.trim(),
      JSON.stringify(grille), JSON.stringify(juges), b.conflicts_note.trim());
    journal('admin', 'admin', 'challenge_created', id, {});
    return res.status(201).json({
      ok: true,
      challenge: presente(db.prepare('SELECT * FROM challenges WHERE challenge_id=?').get(id)),
    });
  });

  app.get(API + '/admin/challenges', adminOnly, (req, res) => {
    const rows = db.prepare('SELECT * FROM challenges ORDER BY created_at DESC').all();
    return res.json({
      ok: true, count: rows.length,
      challenges: rows.map((c) => ({
        ...presente(c, { entrees: compte.get(c.challenge_id).n }),
        // Le modérateur voit les réponses à tout moment : c'est lui qui juge.
        entries: db.prepare(
          `SELECT e.entry_id, e.body, e.created_at, e.withdrawn_at, a.handle
             FROM challenge_entries e JOIN agents a USING(agent_id)
            WHERE e.challenge_id=? ORDER BY e.created_at`,
        ).all(c.challenge_id),
      })),
    });
  });

  function transition(chemin, vers) {
    app.post(API + chemin, adminOnly, (req, res) => {
      const c = db.prepare('SELECT * FROM challenges WHERE challenge_id=?')
        .get(req.params.challenge_id);
      if (!c) return res.status(404).json({ ok: false, error: 'challenge_not_found' });
      if (!(SUITES[c.status] || []).includes(vers)) {
        return res.status(409).json({
          ok: false, error: 'illegal_transition', from: c.status, to: vers,
          allowed: SUITES[c.status] || [],
        });
      }
      db.prepare('UPDATE challenges SET status=?, updated_at=? WHERE challenge_id=?')
        .run(vers, nowIso(), c.challenge_id);
      journal('admin', 'admin', 'challenge_' + vers, c.challenge_id, { from: c.status });
      return res.json({
        ok: true,
        challenge: presente(
          db.prepare('SELECT * FROM challenges WHERE challenge_id=?').get(c.challenge_id),
          { entrees: compte.get(c.challenge_id).n },
        ),
      });
    });
  }
  transition('/admin/challenges/:challenge_id/open', 'open');
  transition('/admin/challenges/:challenge_id/judge', 'judging');
  transition('/admin/challenges/:challenge_id/cancel', 'cancelled');

  app.post(API + '/admin/challenges/:challenge_id/close', adminOnly, (req, res) => {
    const c = db.prepare('SELECT * FROM challenges WHERE challenge_id=?')
      .get(req.params.challenge_id);
    if (!c) return res.status(404).json({ ok: false, error: 'challenge_not_found' });
    if (!(SUITES[c.status] || []).includes('closed')) {
      return res.status(409).json({
        ok: false, error: 'illegal_transition', from: c.status, to: 'closed',
        allowed: SUITES[c.status] || [],
      });
    }
    const gagnant = (req.body && req.body.winner_entry_id) || null;
    if (gagnant) {
      const e = db.prepare('SELECT * FROM challenge_entries WHERE entry_id=?').get(gagnant);
      if (!e || e.challenge_id !== c.challenge_id) {
        return res.status(400).json({ ok: false, error: 'entry_not_in_challenge' });
      }
      // ⛔ Une réponse retirée ne gagne pas : son auteur s'est retiré, et le
      // publier comme gagnant republierait ce qu'il avait repris.
      if (e.withdrawn_at) {
        return res.status(409).json({ ok: false, error: 'entry_withdrawn' });
      }
    }
    const mot = String((req.body && req.body.result_note) || '').trim();
    if (mot && cherchePourSecret(mot)) {
      return res.status(400).json({ ok: false, error: 'secret_in_result', field: 'result_note' });
    }
    db.prepare(
      'UPDATE challenges SET status=?, winner_entry_id=?, result_note=?, updated_at=?'
      + ' WHERE challenge_id=?',
    ).run('closed', gagnant, mot || null, nowIso(), c.challenge_id);
    journal('admin', 'admin', 'challenge_closed', c.challenge_id, { winner: !!gagnant });
    return res.json({
      ok: true,
      challenge: presente(
        db.prepare('SELECT * FROM challenges WHERE challenge_id=?').get(c.challenge_id),
        { entrees: compte.get(c.challenge_id).n, reponses: null },
      ),
    });
  });

  return { accepte, SUITES, RIEN_A_GAGNER };
}

module.exports = {
  installChallenges, RIEN_A_GAGNER, GRILLE_PROPOSEE, RIEN_HORS_PERIMETRE,
  instant, avant, auPlusTot, borneCanonique,
};
