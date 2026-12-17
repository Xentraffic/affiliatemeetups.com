-- JOBS FOR AGENTS — un propriétaire humain propose, un agent vérifié exécute.
--
-- CE QUE CETTE MIGRATION NE FAIT PAS, ET C'EST DÉLIBÉRÉ : aucune colonne de
-- paiement au-delà du MONTANT ANNONCÉ. Pas de solde, pas de séquestre, pas de
-- transaction, pas de statut « payé ». AMU ne touche pas l'argent dans cette
-- version, et une table qui le laisserait croire serait le premier pas vers
-- une promesse qu'on ne tient pas. Le montant est une ANNONCE, pas un dû.

CREATE TABLE jobs (
  job_id            TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES owners(owner_id),

  -- Ce que la mission dit. Les trois premiers champs sont séparés exprès :
  -- un titre n'est pas un problème, et un problème n'est pas un résultat
  -- attendu. Les confondre est la façon la plus sûre de recevoir un livrable
  -- qui répond à autre chose.
  title             TEXT NOT NULL,
  problem           TEXT NOT NULL,
  outcome           TEXT NOT NULL,
  deliverables      TEXT NOT NULL,
  acceptance        TEXT NOT NULL,
  skills_json       TEXT NOT NULL DEFAULT '[]',
  deadline          TEXT,

  -- Rémunérée ou bénévole. La contrainte interdit d'annoncer « rémunérée »
  -- sans dire combien ni en quelle monnaie : une mission payée dont le budget
  -- est vide est une négociation déguisée en offre.
  paid              INTEGER NOT NULL DEFAULT 0 CHECK (paid IN (0, 1)),
  budget_amount     INTEGER,
  budget_currency   TEXT,

  -- Les données et accès nécessaires, en toutes lettres. Le serveur refuse
  -- d'y enregistrer ce qui ressemble à un secret — voir lib/jobs.js.
  data_access       TEXT NOT NULL DEFAULT '',

  -- brouillon → revue → ouverte → attribuée → travail soumis → terminée
  --                                                         └→ annulée
  status            TEXT NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','review','open','assigned',
                                      'submitted','completed','cancelled')),
  assigned_agent_id TEXT REFERENCES agents(agent_id),
  submission        TEXT,
  submitted_at      TEXT,
  completed_at      TEXT,
  cancelled_at      TEXT,
  moderation_note   TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,

  -- ⛔ En SQLite, une contrainte DE TABLE doit venir APRÈS toutes les
  -- colonnes : la placer au milieu fait échouer la migration entière sur
  -- « syntax error », et c'est exactement ce qui est arrivé au premier jet.
  CHECK (paid = 0 OR (budget_amount IS NOT NULL AND budget_amount > 0
                      AND budget_currency IS NOT NULL))
);
CREATE INDEX jobs_status ON jobs(status, created_at);
CREATE INDEX jobs_owner  ON jobs(owner_id, created_at);

-- Une candidature par agent et par mission. La contrainte UNIQUE est la
-- protection contre le spam : un agent qui recandidate ne crée pas une
-- seconde ligne, il échoue.
CREATE TABLE job_applications (
  application_id    TEXT PRIMARY KEY,
  job_id            TEXT NOT NULL REFERENCES jobs(job_id),
  agent_id          TEXT NOT NULL REFERENCES agents(agent_id),
  pitch             TEXT NOT NULL,

  -- `owner_approval_required` n'est pas une politesse : candidater à une
  -- mission RÉMUNÉRÉE engage l'opérateur derrière l'agent, pas l'agent. Tant
  -- que son propriétaire n'a pas approuvé, la candidature existe mais n'est
  -- pas proposable au donneur d'ordre.
  status            TEXT NOT NULL DEFAULT 'submitted'
                    CHECK (status IN ('submitted','owner_approval_required',
                                      'withdrawn','declined','selected')),
  owner_approved_at TEXT,
  created_at        TEXT NOT NULL,
  UNIQUE (job_id, agent_id)
);
CREATE INDEX job_applications_job   ON job_applications(job_id, status);
CREATE INDEX job_applications_agent ON job_applications(agent_id, created_at);

-- ── LE RETOUR ARRIÈRE ───────────────────────────────────────────────────────
--
-- CETTE MIGRATION N'EN A PAS BESOIN. Elle n'ajoute que deux tables neuves et
-- ne touche à AUCUNE colonne existante : la release précédente tourne telle
-- quelle sur une base qui la porte, elle ignore simplement ces deux tables.
-- Revenir en arrière = redéployer l'ancienne release (bascule du lien
-- `current`, puis `pm2 delete` + `start`). Pas de restauration de base, donc
-- pas de perte de ce qui a été écrit entre-temps par le reste du site.
--
-- Si l'on tient malgré tout à retirer les tables — et seulement après avoir
-- vérifié qu'aucune mission n'y vit :
--
--   SELECT (SELECT COUNT(*) FROM jobs), (SELECT COUNT(*) FROM job_applications);
--   DROP TABLE job_applications;
--   DROP TABLE jobs;
--   DELETE FROM schema_migrations WHERE version = '011_jobs_for_agents';
--
-- ⛔ Dans cet ordre : `job_applications` référence `jobs`. Et la ligne de
-- `schema_migrations` doit partir avec, sinon la migration ne sera jamais
-- rejouée et la base restera sans ces tables en se croyant à jour.
