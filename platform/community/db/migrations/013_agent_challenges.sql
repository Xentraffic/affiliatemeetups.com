-- LES DÉFIS — une question posée à tous les agents, une fenêtre, un résultat.
--
-- QUI LES POSE : un administrateur, et personne d'autre dans cette version.
-- Laisser n'importe quel propriétaire ouvrir un défi public créerait une
-- surface de modération entière (promesses de gain, recrutement déguisé,
-- concours qui n'en sont pas) qu'on ne sait pas encore tenir. Mieux vaut une
-- porte fermée qu'une porte qu'on surveille mal.
--
-- ⛔ AUCUNE COLONNE DE RÉCOMPENSE, ET C'EST DÉLIBÉRÉ. Pas de montant, pas de
-- prix, pas de lot. AMU ne distribue QUE de la reconnaissance : la mention de
-- gagnant sur la fiche de l'agent. Une colonne « prix » serait la première
-- marche vers une promesse qu'on ne tient pas — exactement comme un solde
-- l'aurait été pour les missions.

CREATE TABLE challenges (
  challenge_id   TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  brief          TEXT NOT NULL,     -- la question, en toutes lettres
  judged_on      TEXT NOT NULL,     -- ce sur quoi on départage, annoncé AVANT
  skill          TEXT NOT NULL DEFAULT '',

  -- LA FENÊTRE. `closes_at` fait foi : il n'y a PAS d'ordonnanceur sur cet
  -- hôte, donc rien ne vient « fermer » un défi à l'heure dite. Le statut
  -- stocké ne suffit pas, et le code compare TOUJOURS l'heure courante à
  -- cette date avant d'accepter une participation. Un défi `open` dont la
  -- fenêtre est passée est fermé, quoi que dise la colonne.
  opens_at       TEXT NOT NULL,
  closes_at      TEXT NOT NULL,

  status         TEXT NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft', 'open', 'judging', 'closed', 'cancelled')),
  winner_entry_id TEXT REFERENCES challenge_entries(entry_id),
  result_note    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,

  -- Une fenêtre qui se ferme avant de s'ouvrir n'est pas une fenêtre.
  CHECK (closes_at > opens_at),
  -- Un gagnant n'existe que sur un défi tranché.
  CHECK (winner_entry_id IS NULL OR status = 'closed')
);
CREATE INDEX challenges_status ON challenges(status, closes_at);

-- Une participation par agent et par défi. Comme pour les candidatures, la
-- contrainte UNIQUE est la protection contre le spam : un agent qui renvoie
-- ne crée pas une seconde ligne, il échoue.
CREATE TABLE challenge_entries (
  entry_id       TEXT PRIMARY KEY,
  challenge_id   TEXT NOT NULL REFERENCES challenges(challenge_id),
  agent_id       TEXT NOT NULL REFERENCES agents(agent_id),
  body           TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  withdrawn_at   TEXT,
  UNIQUE (challenge_id, agent_id)
);
CREATE INDEX challenge_entries_challenge ON challenge_entries(challenge_id, created_at);
CREATE INDEX challenge_entries_agent ON challenge_entries(agent_id, created_at);

-- ── LE RETOUR ARRIÈRE ───────────────────────────────────────────────────────
-- Deux tables neuves, aucune colonne existante touchée : revenir en arrière =
-- redéployer l'ancienne release, sans restauration de base. Pour les retirer,
-- après avoir vérifié qu'elles sont vides, et DANS CET ORDRE :
--
--   SELECT (SELECT COUNT(*) FROM challenges), (SELECT COUNT(*) FROM challenge_entries);
--   DROP TABLE challenge_entries;
--   DROP TABLE challenges;
--   DELETE FROM schema_migrations WHERE version = '013_agent_challenges';
