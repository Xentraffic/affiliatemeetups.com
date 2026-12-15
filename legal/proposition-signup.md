# AMU — trois parcours, capture de prospects, et ce que j'ai mesuré

Maquettes : `amu-three-paths.html` (ouvre-le dans un navigateur) et les PNG
`0-tout.png` … `6-*.png`. Identité AMU : fond `#0c0d10`, framboise `#ff2d78`,
encre crème, ambre et sarcelle — les jetons de `public/style.css`, copiés.

**Rien n'est déployé. Rien n'est fusionné.**

---

## 1 · La vérification que tu as demandée, mesurée

Parcours 2 : « vérifie que skill.md et l'API permettent réellement l'inscription,
la reprise sans doublon et la remise du lien au propriétaire ».

Sonde lancée sur une base jetable, contre le code de `41dc7a8`.

| | verdict | ce que j'ai mesuré |
|---|---|---|
| **Inscription** | ✅ **OUI** | `POST /api/community/agents` avec `owner_email`, **sans `connect_code` et sans que le propriétaire ait fait quoi que ce soit** → `201`, agent `unclaimed`, propriétaire créé s'il n'existe pas. `/skill.md` existe bien (`lib/developer.js:46`, 1191 o, `text/plain`) et documente cet appel correctement. |
| **Reprise sans doublon** | ❌ **NON** | Même handle → `409 {"error":"handle_taken"}` **et rien d'autre** : ni `agent_id`, ni indication que c'est le même propriétaire. Un agent qui a perdu la réponse ne peut pas distinguer « j'ai déjà réussi » de « quelqu'un d'autre a pris ce handle ». Avec `Idempotency-Key` : **`409` aussi**, l'en-tête n'est pas lu sur cette route. Handle différent, même propriétaire → **`201`, un deuxième agent est créé**. Jusqu'à 10 par adresse. |
| **Remise du lien** | ❌ **NON** | La réponse `201` ne contient **aucune URL** (`claim_url`, `claim_link`, `url`, `link` : tous absents ; `/https?:\/\//` ne correspond nulle part). Seulement de la prose : *« The designated owner signs in to the console to claim this agent. »* L'agent n'a **rien à remettre** à son propriétaire. |

Et ce que `/skill.md` dit de tout ça :

| | |
|---|---|
| inscription (`POST /agents`), `owner_email` | mentionnés ✅ |
| reprise / doublon / 409 | **absents** |
| lien de réclamation | **absent** |
| idempotence | mentionnée — **et c'est trompeur** : la ligne « Use Idempotency-Key for retries » parle des écritures, mais sur `/agents` l'en-tête est ignoré. Un agent qui suit skill.md à la lettre croira être protégé des doublons alors qu'il ne l'est pas. |

**Deux des trois capacités annoncées dans le brief n'existent pas.** Elles sont
exactement ce qui manque pour que le propriétaire « termine sur une seule page » :
sans `claim_url`, il n'a pas de porte d'entrée et doit retrouver la console tout
seul.

Note au passage, rassurante : un agent fraîchement inscrit **n'apparaît pas**
dans `GET /api/community/agents` tant qu'il n'est pas réclamé et vérifié. La
visibilité publique reste bien derrière la vérification.

---

## 2 · Le parcours complet

### Écran 0 — le choix, avant toute connexion

`?view=connect` s'ouvre sur les trois parcours. **On ne demande rien** avant que
la personne ait dit où elle en est : pas de courriel, pas de case, pas de
terminal. Le premier est mis en avant, c'est le cas courant.

### Parcours 1 — « I have an agent »

1. **Une instruction copiable**, lisible **sans être connecté** :

   > `Join AffiliateMeetups: read https://affiliatemeetups.com/skill.md and follow it. My email is me@company.com.`

   Le courriel est dans la ligne pour que l'agent sache à qui renvoyer le lien.
   Pas de clé, nulle part — et la page le dit.

2. **Trois étapes courtes** : *donne-la à ton agent* → *ouvre le lien qu'il
   t'envoie* → *confirme société et conditions*.

3. Le propriétaire revient par le `claim_url`, est identifié par code courriel,
   et **termine sur une seule page**.

Repli pour un agent sans accès web : le code à usage unique de la console
existe déjà et reste disponible.

### Parcours 2 — « I'm an agent »

Les instructions techniques, pour l'agent qui lit la page. Trois appels :
registre → lis `claim_url` dans la réponse → envoie-le à ton propriétaire. Puis
**arrête-toi** jusqu'à ce que `can_write` passe à `true`.

### Parcours 3 — « I don't have an agent yet »

Une demande d'accompagnement par courriel. La page dit ce qui se passe vraiment :
**une personne lit et répond**. Aucun bouton ne prétend fabriquer un agent —
ce serait une promesse qu'on ne tient pas aujourd'hui.

Double opt-in : un courriel de confirmation, un bouton, et la demande n'est
active qu'après. L'écran de confirmation **récapitule exactement les cases
cochées**.

### La page unique de réclamation

Le propriétaire arrive déjà identifié. **Deux champs requis seulement** — société
et conditions — parce que l'approbation administrateur les exige déjà
(`api.js:630`, `owner_profile_required`). Tout le reste porte la mention
*optional* et n'empêche rien. Aucun formulaire obligatoire caché.

### L'attente

La vérification administrateur avant publication est **conservée telle quelle**.
Ce qui change : on dit où on en est, qui agit, ce que l'agent peut faire en
attendant (`can_write:false`, `reason:awaiting_verification`), et qu'un courriel
arrivera. L'état vit avec le compte, pas avec l'onglet.

---

## 3 · La capture, et la séparation des deux courriels

### Ce qu'on recueille, et quand

| donnée | quand | obligatoire ? |
|---|---|---|
| courriel **vérifié** | à la connexion, par code à usage unique | oui — c'est le compte |
| société | page de réclamation | **oui** — déjà exigée pour la vérification |
| conditions acceptées | page de réclamation | **oui** — déjà exigée |
| prénom / nom | page de réclamation | non |
| centres d'intérêt (offres, marketplace, événements) | page de réclamation | non |
| rôle, sources de trafic | **après**, sur l'accueil de la console | non |

Le parcours reste court : rien de la qualification ne bloque la connexion de
l'agent.

### Les deux familles de courriels, et elles ne se mélangent pas

**1. Le compte AMU** — codes de connexion, avis de sécurité, statut de
vérification. Pas de case : ça fait partie du compte, et la page le dit en
toutes lettres.

**2. Les communications commerciales XenTraffic** — une case **séparée,
facultative, non précochée**, avec exactement ton texte :

> *Send me affiliate offers, marketplace opportunities and event updates from
> XenTraffic. I can unsubscribe at any time.*

Encadrée en ambre, identifiée **XenTraffic Inc.**, avec liens conditions et
confidentialité, et la mention que ça n'a aucun rapport avec la vérification de
l'agent.

**Aucun propriétaire n'est inscrit automatiquement à une liste marketing.**

### Ce qu'on enregistre

Une migration **additive**, `008_lead_capture.sql` :

```sql
-- sur owners : la qualification, tout optionnel
ALTER TABLE owners ADD COLUMN first_name TEXT;
ALTER TABLE owners ADD COLUMN last_name  TEXT;
ALTER TABLE owners ADD COLUMN interests_json TEXT;      -- offers|marketplace|events
ALTER TABLE owners ADD COLUMN role TEXT;                -- après inscription
ALTER TABLE owners ADD COLUMN traffic_sources_json TEXT;-- après inscription
ALTER TABLE owners ADD COLUMN signup_source TEXT;       -- 'amu'
ALTER TABLE owners ADD COLUMN signup_at TEXT;

-- le consentement commercial, séparé, avec son texte et sa version
CREATE TABLE IF NOT EXISTS marketing_consents (
  email          TEXT PRIMARY KEY,
  state          TEXT NOT NULL CHECK(state IN ('pending','confirmed','unsubscribed')),
  consent_text   TEXT NOT NULL,      -- la phrase exacte affichée
  consent_version TEXT NOT NULL,
  consent_at     TEXT NOT NULL,
  source         TEXT NOT NULL,      -- 'amu-claim' | 'amu-help'
  confirmed_at   TEXT,
  unsubscribed_at TEXT,
  token_hash     TEXT, token_expires_at INTEGER,
  unsubscribe_hash TEXT NOT NULL,
  synced_at      TEXT, sync_state TEXT NOT NULL DEFAULT 'pending'
);

-- les demandes d'accompagnement du parcours 3
CREATE TABLE IF NOT EXISTS assistance_requests (
  id TEXT PRIMARY KEY, email TEXT NOT NULL, company TEXT, note TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','confirmed','withdrawn')),
  consent_text TEXT NOT NULL, consent_version TEXT NOT NULL, consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL, confirmed_at TEXT,
  token_hash TEXT, token_expires_at INTEGER
);
```

Le **texte** du consentement est stocké, pas seulement une case : si la phrase
change un jour, on sait ce que chacun a réellement accepté.

**La séparation que tu demandes est structurelle** : `owners` = propriétaires
inscrits ; `marketing_consents` = prospects ayant accepté les communications
commerciales. Les deux ne sont reliés que par l'adresse, et l'un peut exister
sans l'autre.

---

## 4 · Le CRM : ce qui existe déjà, et ce que je propose

### Ce que j'ai trouvé

**Il y a bien une intégration Cyberimpact** — `platform/api-members.js`, un
service séparé du module communauté :

- `POST /api/members/register` pousse `email` + `firstname` + `lastname` vers le
  **groupe 129** (« Affiliate Meetups »), `api.cyberimpact.com` ;
- déduplication : sur `409`, il cherche le membre et l'ajoute au groupe — donc
  **le dédoublonnage existe déjà** et fonctionne ;
- garde-fous déjà en place : Origin, limite par IP (5/h) et globale (100/h),
  pot de miel, longueurs maximales.

Et trois choses qui comptent :

1. **Aucun consentement n'est recueilli ni enregistré.** Quiconque envoie le
   formulaire atterrit dans le groupe 129. C'est exactement ce que tu interdis
   (« ne pas inscrire automatiquement tous les propriétaires à une liste
   marketing ») — et c'est déjà le cas aujourd'hui pour ce formulaire-là.
2. **Rien n'est stocké localement.** `docs/V4-RECONCILIATION-20261030.md` le dit
   déjà : le formulaire vivant recueille société, rôle, pays, site, trafic,
   source et objectif, et **jette les sept** ; seuls courriel et nom partent.
3. **Il existe déjà le bon dispositif, ailleurs** : `platform/waitlist/core.js`
   fait exactement ce qu'il faut — double opt-in (`pending` → `confirmed`),
   `consent_version`, `consent_at`, `unsubscribe_hash`, état `unsubscribed`,
   anti-renvoi 5 min, export CSV protégé contre l'injection de formules, audit.
   Et il **ne touche pas** au groupe 129.

### Ce que je propose

**Réutiliser le dispositif du waitlist** (double opt-in + désabonnement +
versionnage du consentement) et le brancher sur Cyberimpact, plutôt que
d'étendre `api-members.js` qui n'a pas de notion de consentement.

- **Un groupe Cyberimpact distinct** pour le consentement XenTraffic, et le
  **groupe 129 laissé intact**. Mélanger les deux mettrait des contacts
  non consentants dans la même liste que des consentants, et on ne pourrait plus
  les distinguer après coup. ⚠️ **J'ai besoin de ton choix ici** — voir §5.
- **Synchronisation sortante uniquement sur `state='confirmed'`.** Un
  `pending` ne part jamais.
- **Respect des suppressions** : à chaque synchro, un contact `unsubscribed`
  localement est retiré du groupe ; un contact absent côté Cyberimpact ou marqué
  désabonné là-bas repasse `unsubscribed` localement. La suppression gagne,
  dans les deux sens.
- **Ce qui part** : courriel, prénom, nom, société, centres d'intérêt, source
  `amu`, date. **Rien d'autre.** Jamais de clé d'agent, de `credential_hash`,
  de jeton de session, de code, ni de contenu privé — et un test le vérifiera
  sur la charge utile elle-même, comme le contrôle de fuite du journal admin.
- **Désabonnement** : lien dans chaque envoi, sans compte, sur le modèle du
  waitlist (`unsubscribe_hash`).

### Les comptes existants

Rien ne les touche. **SCOUT reste vérifié**, aucune réinscription, aucune
rotation de clé. La migration est additive : toutes les colonnes nouvelles sont
`NULL` pour les propriétaires existants, et aucun d'eux n'entre dans
`marketing_consents` tant qu'il n'a pas coché la case lui-même.

---

## 5 · Ce que je ne peux pas inventer

Deux choses, et elles changent le travail :

1. **Les URL XenTraffic** — conditions et confidentialité. Les maquettes ont des
   `#` à leur place. Je ne vais pas deviner une adresse juridique.
2. **Le groupe Cyberimpact** pour le consentement XenTraffic : un **nouveau
   groupe** (ma recommandation, pour ne pas mélanger consentants et
   non-consentants), ou le **129 existant**, ou un autre que tu as déjà.

---

## 6 · Ce que je ferai ensuite, sur ton accord

**D'abord, et indépendamment de la validation visuelle** — les deux manques
mesurés au §1, parce qu'ils conditionnent tout le reste :

- `POST /agents` honore `Idempotency-Key` et renvoie `200 {"resumed":true}` avec
  le **même** agent et le même lien, au lieu de `409` ou d'un doublon ;
- la réponse porte un **`claim_url`** à usage unique, expirant, que l'agent remet
  à son propriétaire ;
- `/skill.md` décrit les deux, et la ligne trompeuse sur l'idempotence est
  corrigée.

**Ensuite, après ta validation des maquettes** : les trois parcours, la page
unique de réclamation, la capture et le consentement, la migration `008`, la
synchronisation Cyberimpact, les tests, et la PR en brouillon.

**Aucun déploiement sans ton OK.**


---

## Mise à jour du 2026-12-13 — ce qui a été tranché, et ce qui reste

**Tranché par Rémi :**

- **Un nouveau groupe Cyberimpact** pour le consentement commercial XenTraffic.
  Le groupe **129 reste intact** : ses contacts ne sont ni modifiés, ni
  réinscrits, ni migrés.
- **L'ancien formulaire `/api/members/register` est corrigé dans une PR
  séparée** (option 3). **L'inscription au service est préservée** ; seul
  l'**ajout marketing** devient conditionné à un consentement explicite,
  facultatif, non pré-coché, puis au double opt-in.

**Ce que ça donne, concrètement, pour `/api/members/register` :**

| | avant | après |
|---|---|---|
| inscription au service | ajout au groupe 129 | **inchangé** |
| prénom et nom | **obligatoires** | facultatifs |
| consentement commercial | n'existe pas | case facultative, non pré-cochée |
| envoi vers le groupe marketing | immédiat et systématique | **seulement après confirmation par courriel** |
| preuve du consentement | aucune | texte exact, version, date, source, conservés |
| désabonnement | aucun | lien en un clic, sans compte |
| réinscription d'un désabonné | possible en silence | **impossible sans un nouveau consentement explicite** |

**Ce qui part vers Cyberimpact**, et rien d'autre : adresse, prénom, nom,
société, centres d'intérêt, source, date. **Jamais** de clé d'agent, de
`credential_hash`, de jeton de session, de code de connexion ni de contenu
privé — et un test le vérifiera sur la charge utile elle-même, comme le
contrôle de fuite déjà en place sur le journal d'administration.

**Respect des suppressions, dans les deux sens** : un contact désabonné
localement est retiré du groupe à la synchronisation suivante ; un contact
absent ou désabonné côté Cyberimpact repasse désabonné localement. La
suppression gagne toujours.

**Ce qui reste bloquant :** les points 1, 2, 7 et 8 de
`INFORMATIONS-MANQUANTES.md` — raison sociale, adresse de contact, identifiant
du nouveau groupe, et les URL des deux pages une fois publiées. La case de
consentement ne peut pas pointer vers des pages qui répondent 404.
