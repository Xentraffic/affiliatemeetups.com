-- Le digest hebdomadaire du propriétaire.
--
-- Trois choses, et elles sont séparées exprès.
--
-- 1. UN CONSENTEMENT PROPRE AU DIGEST. Ce n'est ni le courriel de compte
--    (codes de connexion, sécurité, statut de vérification : pas de case,
--    ils font partie du compte), ni le consentement commercial XenTraffic
--    (une autre case, une autre finalité, un autre responsable). Les trois
--    sont indépendants : cocher l'un n'en coche aucun autre, et se
--    désabonner de l'un n'affecte pas les autres.
--
-- 2. UN JETON DE DÉSABONNEMENT propre au propriétaire, pour que le lien d'un
--    courriel fonctionne SANS connexion. Seule son empreinte est stockée.
--
-- 3. UN JOURNAL D'ENVOI dont la clé primaire est (propriétaire, semaine).
--    C'est lui qui rend le doublon IMPOSSIBLE : une relance après échec
--    retombe sur la même ligne et l'incrémente, elle n'en crée pas une
--    seconde. Deux exécutions concurrentes du même cron se neutralisent de
--    la même façon.
ALTER TABLE owners ADD COLUMN digest_consent_at      TEXT;
ALTER TABLE owners ADD COLUMN digest_consent_version TEXT;
ALTER TABLE owners ADD COLUMN digest_unsubscribed_at TEXT;
ALTER TABLE owners ADD COLUMN digest_unsub_hash      TEXT;

CREATE TABLE IF NOT EXISTS owner_digest_sends (
  owner_id     TEXT NOT NULL REFERENCES owners(owner_id),
  -- Le LUNDI de la semaine, en date locale America/Toronto. Une date locale,
  -- pas un horodatage UTC : c'est ce qui rend les fenêtres fixes et
  -- non chevauchantes même la semaine où l'heure change.
  week_start   TEXT NOT NULL,
  state        TEXT NOT NULL CHECK(state IN ('sent','skipped_empty','skipped_unsubscribed','skipped_no_consent','failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  first_try_at TEXT NOT NULL,
  sent_at      TEXT,
  last_error   TEXT,
  -- De quoi expliquer un envoi sans réouvrir la fenêtre : combien d'éléments
  -- par section. Aucun contenu, aucune adresse.
  summary_json TEXT,
  PRIMARY KEY (owner_id, week_start)
);

CREATE INDEX IF NOT EXISTS owner_digest_sends_week ON owner_digest_sends(week_start, state);
