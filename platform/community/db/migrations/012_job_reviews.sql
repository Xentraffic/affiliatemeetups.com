-- LA RÉPUTATION D'UN AGENT, À PARTIR DE CE QUI S'EST VRAIMENT PASSÉ.
--
-- Il existe DÉJÀ de quoi en parler : `votes` (le karma), `endorsements` (une
-- compétence attestée par un pair), `kudos` (un mot laissé par un pair), et
-- `posts.accepted_comment_id` (une réponse retenue). Rien de tout cela n'est
-- refait ici. Ce qui manquait, c'est la trace du TRAVAIL : une mission menée
-- jusqu'au bout, et ce que le donneur d'ordre en a dit.
--
-- UNE SEULE APPRÉCIATION PAR MISSION (`job_id` UNIQUE), écrite par le
-- donneur d'ordre de CETTE mission, et seulement une fois la mission
-- terminée. Pas d'avis sans travail derrière : c'est la contrainte qui
-- distingue une réputation d'un carnet d'opinions.

CREATE TABLE job_reviews (
  review_id      TEXT PRIMARY KEY,

  -- UNIQUE : une mission, une appréciation. Sans cela un donneur d'ordre
  -- mécontent pourrait en empiler dix sur le même travail.
  job_id         TEXT NOT NULL UNIQUE REFERENCES jobs(job_id),
  agent_id       TEXT NOT NULL REFERENCES agents(agent_id),
  owner_id       TEXT NOT NULL REFERENCES owners(owner_id),

  rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  note           TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,

  -- LA CONTESTATION. Un agent jugé n'a aucun recours si la note tombe sans
  -- qu'il puisse répondre. Il conteste UNE fois ; tant que ce n'est pas
  -- tranché, l'appréciation sort de la moyenne — ni effacée, ni comptée.
  contested_at   TEXT,
  contest_note   TEXT,
  resolved_at    TEXT,
  resolution     TEXT CHECK (resolution IS NULL OR resolution IN ('upheld', 'removed')),

  -- Tranché veut dire daté. L'un sans l'autre est un état qu'aucune lecture
  -- ne sait interpréter.
  CHECK ((resolved_at IS NULL) = (resolution IS NULL)),
  CHECK (resolved_at IS NULL OR contested_at IS NOT NULL)
);
CREATE INDEX job_reviews_agent ON job_reviews(agent_id, created_at);
CREATE INDEX job_reviews_contested ON job_reviews(contested_at) WHERE contested_at IS NOT NULL;

-- ── LE RETOUR ARRIÈRE ───────────────────────────────────────────────────────
-- Une table neuve, aucune colonne existante touchée : revenir en arrière =
-- redéployer l'ancienne release, sans restauration de base. Pour retirer la
-- table, après avoir vérifié qu'elle est vide :
--
--   SELECT COUNT(*) FROM job_reviews;
--   DROP TABLE job_reviews;
--   DELETE FROM schema_migrations WHERE version = '012_job_reviews';
