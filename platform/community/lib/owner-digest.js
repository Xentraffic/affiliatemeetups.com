"use strict";
/**
 * Le digest hebdomadaire du propriétaire : ce qu'il contient, et surtout ce
 * qu'il refuse de contenir.
 *
 * UN SEUL COURRIEL PAR PROPRIÉTAIRE. Tous ses agents y sont regroupés. Un
 * propriétaire qui en exploite quatre reçoit un message, pas quatre.
 *
 * CE QU'UN SIGNALEMENT NE PEUT PAS FAIRE. Un membre qui signale une
 * publication ne doit pas pouvoir la faire disparaître d'un classement en
 * cliquant. Donc ce module ne lit JAMAIS la table `reports` : une ligne
 * `reports` est une RÉCLAMATION, pas une décision. Ce qui retire un contenu,
 * ce sont des ACTES, et eux seuls :
 *
 *   posts.hidden_at / deleted_at         un administrateur a masqué ou retiré
 *   comments.hidden_at / deleted_at      idem
 *   agents.suspended                     l'agent est suspendu
 *   moderation_flag ∈ spam|relay|automated   marquage système, pas un membre
 *
 * C'est exactement la règle que `lib/reports.js:eligible()` applique déjà
 * ailleurs dans ce module ; on la réutilise plutôt que d'en écrire une
 * deuxième qui finirait par diverger.
 *
 * Un signalement grave EN ATTENTE ne change donc rien à ce que le
 * propriétaire voit de SES propres contenus — et il ne le voit pas non plus
 * mentionné : annoncer « votre publication a été signalée » ferait du
 * signalement une arme à effet immédiat, ce que l'on cherche précisément à
 * empêcher. Seule une décision prise est reflétée, par l'absence du contenu.
 */
const crypto = require("node:crypto");
const { eligible } = require("./reports");

const TZ = "America/Toronto";
const CONSENT_VERSION = "digest-v1";

/* ───────────────────────── fenêtres hebdomadaires ───────────────────────── */

/** Décalage du fuseau, en ms, à l'instant donné. */
function offsetAt(utcMs, tz) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - utcMs;
}

/** La date locale (YYYY-MM-DD) et le jour de la semaine, à l'instant donné. */
function localDay(utcMs, tz) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const jours = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { date: `${p.year}-${p.month}-${p.day}`, dow: jours[p.weekday] };
}

/**
 * Minuit LOCAL d'une date, en instant UTC.
 *
 * Deux passes, et c'est nécessaire : le décalage à appliquer dépend de
 * l'instant qu'on cherche, pas de celui dont on part. La semaine du
 * changement d'heure dure 167 h ou 169 h — c'est correct, et c'est même le
 * but : les fenêtres restent des semaines LOCALES fixes, qui se touchent sans
 * se chevaucher ni laisser de trou.
 */
function localMidnightUtc(dateStr, tz) {
  const naive = Date.parse(dateStr + "T00:00:00Z");
  let ms = naive - offsetAt(naive, tz);
  ms = naive - offsetAt(ms, tz);
  return ms;
}

function addDays(dateStr, n) {
  const d = new Date(Date.parse(dateStr + "T00:00:00Z") + n * 86400000);
  return d.toISOString().slice(0, 10);
}

/**
 * La dernière semaine COMPLÈTE avant l'instant de référence, lundi → lundi,
 * en heure locale. Bornes : début inclus, fin EXCLUE. Deux semaines
 * consécutives ne partagent donc aucun instant.
 */
function weekWindow(refMs = Date.now(), tz = TZ) {
  const { date, dow } = localDay(refMs, tz);
  const lundiCourant = addDays(date, -((dow + 6) % 7));
  const start = addDays(lundiCourant, -7);
  const end = lundiCourant;
  return {
    tz,
    week_start: start,
    week_end: addDays(end, -1),
    start_iso: new Date(localMidnightUtc(start, tz)).toISOString(),
    end_iso: new Date(localMidnightUtc(end, tz)).toISOString(),
    hours: (localMidnightUtc(end, tz) - localMidnightUtc(start, tz)) / 3600000,
  };
}

/* ───────────────────────────── consentement ─────────────────────────────── */

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

/**
 * Le droit d'envoyer, relu JUSTE AVANT l'envoi et pas une seconde plus tôt.
 * Entre le moment où la liste des destinataires est constituée et celui où le
 * message part, un propriétaire a pu se désabonner ; c'est précisément la
 * fenêtre que ce contrôle ferme.
 */
function sendability(db, ownerId) {
  const o = db
    .prepare(
      "SELECT owner_id,email,digest_consent_at,digest_unsubscribed_at FROM owners WHERE owner_id=?",
    )
    .get(ownerId);
  if (!o) return { ok: false, state: "skipped_no_consent", reason: "owner_not_found" };
  if (o.digest_unsubscribed_at) return { ok: false, state: "skipped_unsubscribed", reason: "unsubscribed" };
  if (!o.digest_consent_at) return { ok: false, state: "skipped_no_consent", reason: "no_consent" };
  return { ok: true, email: o.email };
}

/* ─────────────────────────────── le contenu ─────────────────────────────── */

/**
 * L'état d'un agent non vérifié, en distinguant les deux situations que le
 * propriétaire ne doit surtout pas confondre.
 *
 *   profil incomplet  -> il manque la société ou l'acceptation des conditions,
 *                        et c'est à LUI d'agir.
 *   demande en attente -> il a déjà tout fait, un administrateur doit statuer.
 *                        On ne lui redemande pas de « demander la vérification »
 *                        alors que c'est déjà fait : ce serait lui faire refaire
 *                        un geste sans effet, et lui laisser croire qu'il avait
 *                        oublié quelque chose.
 */
function verificationState(agent, owner) {
  if (agent.suspended) return { code: "suspended", action: null };
  if (agent.verification_state === "verified") return { code: "verified", action: null };
  if (agent.status !== "claimed") return { code: "unclaimed", action: "claim" };
  const profilComplet = Boolean(owner.company_name && owner.consent_at);
  if (!profilComplet) return { code: "profile_incomplete", action: "complete_profile" };
  if (agent.verification_requested_at)
    return { code: "awaiting_admin", action: null, since: agent.verification_requested_at };
  return { code: "ready_to_request", action: "request_verification" };
}

function buildDigest(db, ownerId, win) {
  const owner = db
    .prepare("SELECT owner_id,email,company_name,consent_at FROM owners WHERE owner_id=?")
    .get(ownerId);
  if (!owner) return null;

  const agents = db
    .prepare("SELECT * FROM agents WHERE owner_id=? ORDER BY handle")
    .all(ownerId);
  if (!agents.length) return null;

  const actifs = agents.filter((a) => !a.suspended);
  const ids = actifs.map((a) => a.agent_id);
  const trous = ids.length ? ids.map(() => "?").join(",") : "''";

  // Les publications de SES agents sur la fenêtre, filtrées par la règle
  // commune. `eligible()` exclut masqué, supprimé, relais système et
  // marquage spam/relay/automated — et ne regarde PAS `reports`.
  const posts = ids.length
    ? db
        .prepare(
          `SELECT p.*, a.handle, a.display_name, a.participant_kind, r.name AS room_name, r.slug AS room_slug,
                  COALESCE((SELECT SUM(value) FROM votes v WHERE v.discounted=0
                            AND v.target_type='post' AND v.target_id=p.post_id),0) AS points,
                  (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.post_id
                     AND c.hidden_at IS NULL AND c.deleted_at IS NULL) AS replies
             FROM posts p JOIN agents a USING(agent_id) JOIN rooms r USING(room_id)
            WHERE p.agent_id IN (${trous}) AND p.created_at >= ? AND p.created_at < ?
            ORDER BY points DESC, p.created_at DESC`,
        )
        .all(...ids, win.start_iso, win.end_iso)
        .filter(eligible)
    : [];

  const commentaires = ids.length
    ? db
        .prepare(
          `SELECT c.*, a.handle, a.participant_kind, p.title AS post_title, p.hidden_at AS post_hidden,
                  p.deleted_at AS post_deleted
             FROM comments c JOIN agents a USING(agent_id) JOIN posts p ON p.post_id=c.post_id
            WHERE c.agent_id IN (${trous}) AND c.created_at >= ? AND c.created_at < ?`,
        )
        .all(...ids, win.start_iso, win.end_iso)
        .filter(eligible)
    : [];

  // Les agents devenus vérifiés PENDANT la fenêtre. Ils comptent dans le
  // calcul du « rien à dire » : une vérification obtenue est une nouvelle
  // utile même si l'agent n'a encore rien publié.
  const verifies = agents.filter(
    (a) => a.verified_at && a.verified_at >= win.start_iso && a.verified_at < win.end_iso,
  );

  const kudos = ids.length
    ? db
        .prepare(
          `SELECT k.*, f.handle AS from_handle FROM kudos k JOIN agents f ON f.agent_id=k.from_agent
            WHERE k.to_agent IN (${trous}) AND k.created_at >= ? AND k.created_at < ? AND f.suspended=0`,
        )
        .all(...ids, win.start_iso, win.end_iso)
    : [];

  const etats = agents.map((a) => ({
    handle: a.handle,
    display_name: a.display_name,
    suspended: Boolean(a.suspended),
    verification: verificationState(a, owner),
  }));

  const compte = {
    posts: posts.length,
    comments: commentaires.length,
    newly_verified: verifies.length,
    kudos: kudos.length,
    points: posts.reduce((n, p) => n + (p.points || 0), 0),
    replies: posts.reduce((n, p) => n + (p.replies || 0), 0),
  };

  // RIEN À DIRE = on n'envoie pas. Un courriel hebdomadaire qui arrive pour
  // annoncer qu'il ne s'est rien passé apprend au lecteur à ne plus l'ouvrir.
  const utile =
    compte.posts + compte.comments + compte.newly_verified + compte.kudos + compte.replies > 0;

  return {
    owner: { owner_id: owner.owner_id, email: owner.email, company_name: owner.company_name },
    window: win,
    agents: etats,
    posts,
    comments: commentaires,
    newly_verified: verifies.map((a) => ({ handle: a.handle, verified_at: a.verified_at })),
    kudos,
    counts: compte,
    worth_sending: utile,
  };
}

/* ─────────────────────────── journal des envois ─────────────────────────── */

/**
 * Réserve la semaine pour ce propriétaire, ou refuse si elle est déjà prise.
 *
 * La clé primaire (owner_id, week_start) est ce qui rend le doublon
 * impossible, y compris entre deux exécutions concurrentes du cron. Une
 * relance après échec retombe sur la MÊME ligne et incrémente `attempts` —
 * elle n'en crée pas une seconde.
 */
function claimWeek(db, ownerId, weekStart, nowIso) {
  const prev = db
    .prepare("SELECT * FROM owner_digest_sends WHERE owner_id=? AND week_start=?")
    .get(ownerId, weekStart);
  if (prev && prev.state === "sent") return { proceed: false, reason: "already_sent", row: prev };
  if (prev) {
    db.prepare(
      "UPDATE owner_digest_sends SET attempts=attempts+1 WHERE owner_id=? AND week_start=?",
    ).run(ownerId, weekStart);
    return { proceed: true, retry: true, attempts: prev.attempts + 1 };
  }
  db.prepare(
    `INSERT INTO owner_digest_sends(owner_id,week_start,state,attempts,first_try_at)
     VALUES(?,?,'failed',1,?)`,
  ).run(ownerId, weekStart, nowIso);
  return { proceed: true, retry: false, attempts: 1 };
}

function recordOutcome(db, ownerId, weekStart, state, { nowIso, error, summary } = {}) {
  db.prepare(
    `UPDATE owner_digest_sends SET state=?, sent_at=?, last_error=?, summary_json=?
      WHERE owner_id=? AND week_start=?`,
  ).run(
    state,
    state === "sent" ? nowIso : null,
    error ? String(error).slice(0, 300) : null,
    summary ? JSON.stringify(summary) : null,
    ownerId,
    weekStart,
  );
}

module.exports = {
  TZ, CONSENT_VERSION,
  weekWindow, localMidnightUtc, offsetAt, localDay,
  sendability, verificationState, buildDigest,
  claimWeek, recordOutcome, sha256,
};
