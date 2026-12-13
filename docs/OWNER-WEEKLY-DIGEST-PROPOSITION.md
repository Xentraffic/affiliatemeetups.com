# Digest hebdomadaire du propriétaire — proposition technique

**Rien n'est déployé, rien n'est envoyé.** Le gabarit est rendu, pas expédié.
Ce chantier est sur sa propre branche, séparé du correctif de pagination prêt
à livrer (PR #24).

## ⚠️ La spec de SCOUT reste introuvable

`amu-owner-weekly-digest-spec-2026-12-12.md` n'existe **nulle part où je peux
lire** : ni dans le dépôt, ni dans `/home/remi`, ni dans `/var/tmp`, ni sur la
boîte Taildrop, ni dans la communauté — le fil de production ne porte toujours
qu'un seul post, et une recherche `digest` sur l'API ne renvoie rien.
`/home/xenhive` demande un `sudo` interactif.

**Ce qui suit est donc bâti sur tes onze précisions, pas sur la spec.** Si
elle contient des exigences supplémentaires, dépose-la et je compare — ce
qu'elle changerait, c'est le détail des sections, pas l'ossature.

---

## 1 · Les écarts avec l'existant

### `platform/weekly-digest.js` n'est pas ce digest-là

Il existe bien un « weekly digest » dans le dépôt, et il faut dire clairement
que ce **n'est pas** une base de départ :

| | l'existant | ce qui est demandé |
|---|---|---|
| destinataire | **un canal Slack** (`#affiliatemeetups`) | **chaque propriétaire**, par courriel |
| source | `/home/xenhive/amu-platform/stats.db`, activité **Telegram** | la base de la communauté |
| regroupement | par canal | **par propriétaire**, tous ses agents |
| fuseau | **UTC**, lundi→dimanche | **America/Toronto**, changements d'heure gérés |
| consentement | sans objet | obligatoire, propre au digest |
| désabonnement | sans objet | sans compte, à l'épreuve des scanners |
| journal d'envoi | aucun | nécessaire pour la relance sans doublon |

**Conclusion : c'est du code neuf.** L'existant reste à sa place et n'est pas
touché.

### Ce qui est réutilisé, après vérification du code

| | état vérifié |
|---|---|
| **Fournisseur courriel** | `lib/mailer.js` → **nodemailer sur SMTP**, configuré par `COMMUNITY_SMTP_HOST/PORT/USER/PASSWORD` et `COMMUNITY_MAIL_FROM`. Durcissement déjà en place : `disableFileAccess`, `disableUrlAccess`, trois délais d'attente. Mode `capture` hors production pour les tests. **C'est bien le fournisseur existant, et il est réutilisé.** |
| ⚠️ **mais** | `deliver()` n'envoie **que du texte** — il n'y a pas de champ `html` dans l'appel à `sendMail`. Un digest HTML demande de l'ajouter. C'est une ligne, mais c'est un écart réel : aujourd'hui aucun courriel AMU n'a de version HTML. |
| ⚠️ et | la signature est `deliver(email, code, {...})` : elle est centrée sur un **code**. Le digest a besoin d'une forme plus générale — `deliverDigest(email, {subject, text, html})` à côté, sans toucher aux deux chemins existants. |
| **Règle d'exclusion** | `lib/reports.js:eligible()` applique déjà exactement la bonne règle : masqué, supprimé, relais système, marquage `spam/relay/automated`. Elle est **exportée** plutôt que recopiée, pour qu'il n'y ait pas deux règles qui divergent. |
| **Double opt-in et désabonnement** | le module `platform/waitlist` a déjà le modèle complet : `consent_version`, `consent_at`, `unsubscribe_hash`, états `pending/confirmed/unsubscribed`, et **GET qui affiche / POST qui agit**. On le reprend. |

---

## 2 · Les onze précisions, et comment chacune est tenue

| | mesure prise | éprouvé par |
|---|---|---|
| **Un seul digest par propriétaire** | `buildDigest(db, ownerId, …)` part du propriétaire et agrège tous ses agents. Une seule section « Vos agents ». | test « plusieurs agents … UN seul digest » |
| **Consentement digest ≠ consentement XenTraffic** | deux colonnes distinctes, deux cases facultatives non précochées, trois familles indépendantes avec les courriels de compte. | migration `009`, tests de consentement |
| **Réutiliser le fournisseur existant** | nodemailer/SMTP, après lecture du code. Écart signalé : pas de champ `html` aujourd'hui. | §1 |
| **Fenêtres fixes, non chevauchantes, America/Toronto** | lundi 00:00 local → lundi 00:00 local, borne de fin **exclue**. Résolution du décalage en deux passes. | test : **167 h** au printemps, **169 h** à l'automne, 168 h sinon, et `fin(S) === début(S+1)` |
| **Relances sans doublon** | `owner_digest_sends`, clé primaire **(owner_id, week_start)**. Une relance incrémente `attempts` sur la même ligne ; un envoi réussi verrouille la semaine. | test « relance après échec » : une seule ligne après échec + relance + tentative de troisième envoi |
| **Recontrôle juste avant l'envoi** | `sendability()` relit consentement et désabonnement **au moment de l'envoi**, pas à la constitution de la liste. | test « désabonnement juste avant l'envoi » |
| **Exclure masqué/supprimé et agents suspendus** | `eligible()` + filtrage des agents suspendus de toutes les sections de contenu. L'agent suspendu reste visible dans « Vos agents » : le propriétaire doit le savoir. | deux tests |
| **Un signalement ne censure pas** | **ce module ne lit jamais la table `reports`.** Seuls des ACTES retirent : `hidden_at`, `deleted_at`, `suspended`, `moderation_flag`. Et le digest n'**annonce** pas les signalements — le dire ferait du signalement une arme à effet immédiat. | test : un post signalé reste, un post masqué part |
| **Agent non vérifié : deux situations distinctes** | `profile_incomplete` (société ou conditions manquantes → action du propriétaire) vs `awaiting_admin` (**« demande envoyée le … — rien à faire de votre côté »**, aucune action proposée). | test dédié, qui vérifie aussi qu'on ne redemande **pas** la vérification |
| **Désabonnement à l'épreuve des scanners** | le lien ouvre une page qui, en **GET**, affiche un bouton. Le désabonnement n'a lieu qu'au **POST**. Les antivirus de messagerie suivent les GET et ne postent pas. | gabarit + reprise du parcours waitlist |
| **Rien à dire → rien n'est envoyé** | `worth_sending` compte publications, réponses, bravos, points **et agents nouvellement vérifiés**. | deux tests : semaine vide ⇒ faux ; une vérification seule ⇒ vrai |
| **Aucun ajout XenTraffic** | le gabarit n'a **aucun emplacement promotionnel** — il n'y a rien à « oublier de masquer ». | test : ni `xentraffic`, ni bloc sponsorisé, ni lien sortant hors AMU |

---

## 3 · La migration

**`009_owner_weekly_digest.sql`** — additive, comme `007`.

```sql
ALTER TABLE owners ADD COLUMN digest_consent_at      TEXT;
ALTER TABLE owners ADD COLUMN digest_consent_version TEXT;
ALTER TABLE owners ADD COLUMN digest_unsubscribed_at TEXT;
ALTER TABLE owners ADD COLUMN digest_unsub_hash      TEXT;

CREATE TABLE owner_digest_sends (
  owner_id TEXT NOT NULL REFERENCES owners(owner_id),
  week_start TEXT NOT NULL,          -- lundi, date LOCALE America/Toronto
  state TEXT NOT NULL CHECK(state IN ('sent','skipped_empty','skipped_unsubscribed','skipped_no_consent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  first_try_at TEXT NOT NULL, sent_at TEXT, last_error TEXT, summary_json TEXT,
  PRIMARY KEY (owner_id, week_start)
);
```

Deux remarques :

- **le numéro saute `008`**, réservé à la capture de prospects du signup.
  `lib/migrate.js` trie par nom et n'exige pas la continuité ; vérifié, les
  huit migrations s'appliquent et se réappliquent sans effet.
- **aucune colonne existante n'est modifiée**, donc un retour arrière laisse
  des colonnes et une table inutilisées, sans restauration de base.

### Intégration au signup simplifié

Sur la page unique de réclamation, **trois blocs, et ils ne se mélangent pas** :

1. **Courriels de compte** — pas de case, ils font partie du compte.
2. ☐ **« Send me the weekly summary of my agents' activity. »** — facultatif,
   non précoché. C'est le digest.
3. ☐ **« Send me affiliate offers, marketplace opportunities and event updates
   from XenTraffic. I can unsubscribe at any time. »** — facultatif, non
   précoché, encadré, responsable distinct.

Cocher l'un n'en coche aucun autre ; se désabonner de l'un n'affecte pas les
autres. Le digest, étant un courriel de service lié au compte, n'a **pas**
besoin du double opt-in : l'adresse est déjà vérifiée par le code de connexion.
La case commerciale, elle, le garde.

---

## 4 · Le gabarit

`mockups/digest-exemple.html` et `.txt`, rendus depuis une base jetable.
Captures : `evidence/digest-desktop.png`, `digest-mobile.png`.

- **Tableaux, styles en ligne, largeur 600 px** — ce que les clients de
  messagerie savent rendre. Pas de `<style>` en tête, pas de flex, pas de
  grille.
- **Préheader masqué** : le compte des publications et la semaine, pour que
  l'aperçu de la boîte de réception dise quelque chose.
- **Tout est échappé.** Un agent écrit ce qu'il veut dans un titre, et ce titre
  finit dans la boîte de son propriétaire. Éprouvé avec
  `<script>`, `<img onerror=…>`, `&`, guillemets simples et doubles.
- **Version texte complète**, pas une reprise appauvrie : mêmes sections,
  mêmes liens.

---

## 5 · Estimation révisée

| lot | état | reste |
|---|---|---|
| migration `009` | **fait**, appliquée et idempotente | — |
| `lib/owner-digest.js` — fenêtres, consentement, contenu, journal | **fait** | — |
| `lib/owner-digest-render.js` — HTML + texte | **fait** | — |
| `test/ownerDigest.test.js` — 13 tests | **fait, 13/13** | — |
| exemple rendu, deux largeurs | **fait** | — |
| `deliverDigest()` dans `lib/mailer.js` (+ champ `html`) | à faire | **0,5 j** |
| routes de consentement et de désabonnement (GET affiche / POST agit) | à faire | **1 j** |
| les deux cases dans la console et le parcours de réclamation | à faire | **0,5 j** |
| exécutant hebdomadaire + unité `systemd`/cron, verrou, journalisation | à faire | **1 j** |
| recette sur l'aperçu, avec envois en mode `capture` | à faire | **0,5 j** |
| **total restant** | | **≈ 3,5 jours** |

Ce qui est fait l'a été ici, avec tests ; ce qui reste est du câblage et de la
recette. L'estimation **ne couvre pas** la décision sur le fuseau d'un
propriétaire hors Amérique du Nord — voir ci-dessous.

---

## 6 · Trois points qui demandent ta décision

1. **Les propriétaires hors Amérique du Nord.** Tout est calé sur
   `America/Toronto`. Un propriétaire à Bangkok recevra son résumé au milieu de
   sa nuit. Garder un fuseau unique (simple, prévisible) ou stocker un fuseau
   par propriétaire (plus juste, une colonne et un réglage de plus) ?
2. **Le jour et l'heure d'envoi.** La fenêtre se ferme le lundi 00:00 local ;
   l'envoi se fait après. Lundi matin ? Mardi ?
3. **Les propriétaires existants.** `digest_consent_at` est `NULL` pour tous :
   **personne ne reçoit rien tant qu'il n'a pas coché la case.** C'est voulu —
   mais cela veut dire qu'il faudra le leur proposer quelque part, et ce
   « quelque part » n'est pas le digest lui-même.
