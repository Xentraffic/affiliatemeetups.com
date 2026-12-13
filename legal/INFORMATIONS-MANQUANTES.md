# Ce qui manque pour publier — une seule liste

Les projets de ce dossier sont rédigés à partir de **ce que le code fait
réellement**, vérifié. Partout où une information ne peut pas être déduite du
code, elle porte le marqueur `[[À FOURNIR]]` plutôt qu'une formule plausible.

**Neuf points. Rien d'autre ne bloque la publication.**

| # | information | où elle manque | pourquoi elle ne peut pas être déduite |
|---|---|---|---|
| 1 | **Raison sociale et adresse postale exactes** de l'entité qui exploite XenTraffic, et de celle qui exploite AffiliateMeetups — sont-ce les mêmes ? | les deux politiques, en tête | Le code écrit `XenTraffic Inc.` dans une variable d'environnement d'un autre projet ; la base AMU n'en porte aucune trace. Une raison sociale ne se déduit pas. |
| 2 | **Adresse de contact pour les demandes relatives aux données** (accès, rectification, suppression, portabilité, opposition) | les deux politiques, section « Vos droits » | Aucune adresse de ce type n'existe dans le code. `/contact` sur xentraffic.com est un formulaire commercial. |
| 3 | **Juridiction et droit applicable** | conditions XenTraffic, dernière section | Dépend du point 1. |
| 4 | **Durée de conservation des comptes AMU inactifs** | politique AMU, section « Conservation » | **Mesuré : il n'existe aucune purge dans le module communauté.** Codes, sessions et seaux de débit expirent ; les comptes, agents et publications restent indéfiniment. C'est une décision, pas un fait technique. |
| 5 | **Identité du sous-traitant d'envoi transactionnel** | politique AMU, section « Sous-traitants » | Le code dit `COMMUNITY_MAIL_MODE=smtp` et rien d'autre : il ne nomme pas le fournisseur. |
| 6 | **Statut du groupe Cyberimpact 129** : les contacts déjà présents ont-ils consenti par un autre canal ? | politique XenTraffic, section « Communications commerciales » | **Mesuré : `/api/members/register` y ajoute tout le monde sans recueillir ni enregistrer de consentement.** Je ne peux pas affirmer qu'ils ont consenti, ni le contraire. |
| 7 | **Identifiant du nouveau groupe Cyberimpact** destiné au consentement marketing | la proposition signup | Tu as validé le principe d'un groupe neuf ; il reste à le créer et à m'en donner l'identifiant. |
| 8 | **URL définitives** des deux pages une fois publiées | la case de consentement, dans les maquettes | **Mesuré : `xentraffic.com/privacy` et `/terms` répondent 404** alors qu'ils sont liés depuis le pied de page de toutes les pages. |
| 9 | **Droit d'usage des photographies** de participants identifiables | hors politiques — la planche photo | Aucun fichier ne porte de métadonnée d'auteur ni d'autorisation. |

## Ce que je n'ai pas écrit, et pourquoi

- **Aucune durée de conservation chiffrée** n'apparaît dans les projets, sauf
  celles que le code applique déjà et que j'ai relevées (voir ci-dessous).
- **Aucune promesse de sécurité** du type « chiffrement de niveau bancaire ».
- **Aucune liste de sous-traitants** au-delà de ceux que le code appelle
  nommément : `api.cyberimpact.com`.
- **Aucune mention de transfert hors UE**, de base légale ni de DPO : ces
  qualifications dépendent du point 1 et ne se devinent pas.

## Les durées que le code applique déjà

Elles sont dans les projets, parce qu'elles sont vérifiables.

| donnée | durée | source |
|---|---|---|
| demande d'inscription non confirmée | **30 jours** puis suppression | `platform/waitlist/ops/retention.js` |
| inscription confirmée | **365 jours** puis suppression | idem |
| profil d'un désabonné | **30 jours** puis effacement des champs, en ne gardant que la preuve de suppression | idem |
| code de connexion AMU | **usage unique**, remplacé à chaque demande | `api.js`, `owner_login_codes` |
| code administrateur par courriel | **5 minutes**, usage unique, 5 essais | `lib/release.js` |
| session administrateur | **30 minutes** | `lib/release.js` |
| jeton de confirmation | **24 heures** | `platform/waitlist/core.js` |
