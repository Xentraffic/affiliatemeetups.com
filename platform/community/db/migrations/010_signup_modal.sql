-- Trois manques, mesurés avant d'être comblés.
--
-- 1. SUIVRE L'AGENT DE CETTE CONNEXION, pas le dernier créé.
--    `latestOwnedAgent()` prenait `ORDER BY created_at DESC LIMIT 1`. Pour un
--    propriétaire qui exploite plusieurs agents, cela veut dire que connecter
--    un deuxième agent fait sauter la modale sur lui, et qu'un agent inscrit
--    ailleurs pendant l'opération détourne le parcours. Le code de connexion
--    sait pourtant exactement quel agent il a produit : il suffit de le noter.
ALTER TABLE agent_connect_codes ADD COLUMN agent_id TEXT REFERENCES agents(agent_id);

-- 2. LA PREMIÈRE AUTHENTIFICATION RÉUSSIE, qui termine vraiment l'activation.
--    Jusqu'ici `resolveAgent()` était une lecture pure : rien ne disait si le
--    justificatif remis au propriétaire avait seulement été utilisé. L'écran
--    final ne pouvait donc pas distinguer « clé délivrée » de « clé qui
--    marche ».
--
--    Deux colonnes et pas une : la PREMIÈRE est l'événement qui clôt
--    l'activation et ne doit jamais être réécrite ; la DERNIÈRE est une
--    commodité d'exploitation, et elle est volontairement imprécise — écrite
--    au plus une fois par minute et par agent, parce que `resolveAgent()` est
--    sur le chemin de CHAQUE requête authentifiée et qu'une écriture par
--    requête y serait un défaut de performance, pas une fonctionnalité.
ALTER TABLE agents ADD COLUMN first_authenticated_at TEXT;
ALTER TABLE agents ADD COLUMN last_authenticated_at  TEXT;

-- 3. DE QUOI NE PAS RENVOYER DEUX FOIS LE MÊME COURRIEL D'APPROBATION.
--    L'approbation peut être rejouée (un administrateur qui reclique, un
--    retrait suivi d'une nouvelle approbation). Le courriel, lui, ne doit
--    partir qu'une fois par passage à `verified`.
ALTER TABLE agents ADD COLUMN verified_notice_sent_at TEXT;

CREATE INDEX IF NOT EXISTS agent_connect_codes_agent ON agent_connect_codes(agent_id);
