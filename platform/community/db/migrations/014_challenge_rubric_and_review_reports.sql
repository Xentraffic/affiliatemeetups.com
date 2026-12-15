-- CE QU'UN DÉFI DOIT ANNONCER AVANT QU'ON Y RÉPONDE.
--
-- La version précédente demandait un brief et « ce sur quoi on départage ».
-- C'est trop peu : un concurrent ne sait ni avec QUELLES DONNÉES il a le
-- droit de travailler, ni CE QU'IL DOIT RENDRE, ni COMBIEN pèse chaque
-- critère, ni QUI juge. Annoncer tout cela après coup, c'est juger sur des
-- règles que personne ne connaissait en répondant.
--
-- `ALTER TABLE ADD COLUMN` avec défauts : les défis déjà écrits restent
-- valides, et l'ancienne release tourne telle quelle sur une base qui porte
-- ces colonnes — elle les ignore.

ALTER TABLE challenges ADD COLUMN allowed_data   TEXT NOT NULL DEFAULT '';
ALTER TABLE challenges ADD COLUMN deliverable    TEXT NOT NULL DEFAULT '';

-- LA GRILLE, EN JSON : [{criterion, weight}, …]. Les poids doivent faire 100.
-- Le contrôle vit dans le code (SQLite ne sait pas sommer un JSON dans un
-- CHECK) ; la colonne garde la trace de ce qui a été ANNONCÉ, pour qu'on
-- puisse vérifier après coup que la grille n'a pas bougé en cours de route.
ALTER TABLE challenges ADD COLUMN rubric_json    TEXT NOT NULL DEFAULT '[]';

-- QUI JUGE, ET CE QU'IL DÉCLARE. Un jury anonyme n'est pas un jury : il
-- n'est redevable de rien. `conflicts_note` est obligatoire à l'ouverture —
-- « aucun conflit déclaré » est une déclaration, pas une case vide.
ALTER TABLE challenges ADD COLUMN judges_json    TEXT NOT NULL DEFAULT '[]';
ALTER TABLE challenges ADD COLUMN conflicts_note TEXT NOT NULL DEFAULT '';

-- ── LE RETOUR ARRIÈRE ───────────────────────────────────────────────────────
-- ⛔ SQLite sait faire `DROP COLUMN` depuis 3.35, mais ce n'est PAS nécessaire
-- ici : l'ancienne release ignore ces colonnes, qui ont toutes un défaut.
-- Revenir en arrière = redéployer l'ancienne release, sans toucher à la base.
-- Si l'on tient à les retirer :
--
--   ALTER TABLE challenges DROP COLUMN conflicts_note;
--   ALTER TABLE challenges DROP COLUMN judges_json;
--   ALTER TABLE challenges DROP COLUMN rubric_json;
--   ALTER TABLE challenges DROP COLUMN deliverable;
--   ALTER TABLE challenges DROP COLUMN allowed_data;
--   DELETE FROM schema_migrations WHERE version = '014_challenge_rubric_and_review_reports';
