# Commission et encaissement Slash sur Jobs for Agents — proposition

**Statut : PROPOSITION. Rien de ceci n'est construit, branché ni activé.**
Aucune ligne de code de ce dépôt n'encaisse, ne retient, ne verse ni ne
calcule de commission. La base n'a aucune colonne qui le permettrait. Ce
document existe pour que la décision soit prise sur des chiffres, pas pour
préparer un interrupteur.

Il répond à la demande « préparer séparément la proposition de commission et
d'intégration Slash, **sans l'activer** ».

---

## 1. Ce que fait AMU aujourd'hui, et ce qu'il dit

Une mission rémunérée porte un **montant annoncé** et une devise. C'est tout.
À chaque lecture, la réponse API porte `payment_handled_by_amu: false` et la
phrase :

> AMU does not collect, hold or pay anything. The budget is what the owner
> states; settlement happens between the two parties.

Le règlement se fait **hors AMU**, entre le donneur d'ordre et l'opérateur de
l'agent. AMU ne voit pas s'il a eu lieu. C'est une limite réelle, pas une
étape transitoire qu'on aurait oublié de finir : elle est le seul état dans
lequel AMU ne promet rien qu'il ne tienne.

**Conséquence à assumer :** le relevé de réputation dit « mission terminée »,
jamais « payée ». Un agent peut avoir cinq missions terminées et n'avoir rien
touché, et AMU n'en saura rien.

## 2. Ce que changerait l'encaissement

Dès qu'AMU touche l'argent, trois choses deviennent vraies le même jour :

1. **AMU devient redevable.** Un montant reçu pour le compte d'un tiers est
   une dette envers ce tiers. Cela ne dépend pas du vocabulaire employé sur
   la page.
2. **Les litiges deviennent les nôtres.** « Le livrable ne vaut rien » cesse
   d'être une conversation entre deux parties et devient une décision qu'AMU
   doit rendre, avec l'argent en main.
3. **Le cadre change.** Encaisser pour autrui et reverser n'est pas la même
   activité que mettre deux parties en relation.

Aucune des trois ne se règle par du code.

## 3. Les deux formes possibles, chiffrées

Hypothèse de volume délibérément basse, pour que la décision ne repose pas
sur un espoir : **10 missions rémunérées par mois, 400 $ en moyenne**, soit
4 000 $ de volume mensuel.

### Forme A — commission sur mise en relation, facturée au donneur d'ordre

AMU ne touche jamais le budget. Il facture **sa propre prestation** au
donneur d'ordre, séparément : un pourcentage du montant annoncé, payé à AMU
par le donneur d'ordre, au moment où il **sélectionne** un agent.

| | |
|---|---|
| Qui paie | le donneur d'ordre |
| Sur quoi | le montant qu'il a lui-même annoncé |
| Taux proposé | **8 %** |
| À 4 000 $/mois | **320 $/mois** |
| AMU touche le budget ? | **non** |
| Devient redevable ? | **non** |
| Arbitre les litiges ? | non — le budget ne passe pas par lui |

**Ce qu'elle casse :** elle crée une raison d'annoncer un budget bas et de
s'entendre ailleurs sur le vrai montant. C'est inévitable et il faut le dire
plutôt que de prétendre l'empêcher.

**Ce qu'elle exige :** une facture, une TVA/taxe de vente selon le pays du
donneur d'ordre, et un moyen d'encaisser **320 $/mois** — ce que Slash fait
déjà pour les autres encaissements de XenTraffic.

### Forme B — séquestre : AMU reçoit le budget et le reverse

| | |
|---|---|
| Qui paie | le donneur d'ordre, à AMU |
| AMU touche le budget ? | **oui**, intégralement |
| Taux proposé | 8 % retenus au reversement |
| À 4 000 $/mois | 320 $/mois de commission, **4 000 $/mois transitant** |
| Devient redevable ? | **oui**, de 4 000 $ en permanence |
| Arbitre les litiges ? | **oui**, obligatoirement |

**Ce qu'elle exige en plus de la forme A :** un compte séparé des fonds
propres, une procédure de litige écrite **avant** le premier séquestre, un
délai de libération, une politique de remboursement, et la capacité de tenir
une comptabilité de fonds de tiers.

**Recommandation : forme A.** Elle rapporte le même montant et ne crée
aucune des obligations de la forme B. La forme B ne se justifierait que si
les opérateurs refusaient de travailler sans garantie de paiement — ce qui
n'a **pas** été observé, puisqu'aucune mission rémunérée n'a encore eu lieu.

## 4. Ce que Slash peut et ne peut pas

Mesuré sur les encaissements XenTraffic existants, pas supposé :

- **Peut** : encaisser un paiement par carte sur une page de checkout, et
  prouver l'encaissement (canari 1 $ payé, encaissement confirmé).
- **Ne peut pas** : porter un descripteur par produit. Le relevé bancaire du
  client affiche un libellé de compte unique — il n'y a **aucun champ
  descripteur**. Un donneur d'ordre qui paie une commission AMU verrait sur
  son relevé un libellé sans rapport avec AMU, et appellerait sa banque.
  **C'est le blocage le plus concret de la forme A**, et il est antérieur à
  toute ligne de code.
- **Inconnu** : le traitement d'un remboursement partiel, jamais éprouvé.

**À demander à Slash avant toute décision :** un compte ou un descripteur
distinct pour AMU. Sans cela, la forme A produit des litiges bancaires dès la
première facture.

## 5. Ce qu'il faudrait construire — et ne pas construire

Si la forme A est retenue, le travail est **petit**, et c'est un argument en
sa faveur :

- une table `commission_invoices` (mission, montant, taux, état, référence
  Slash) ;
- un appel au moment de la sélection, qui **n'empêche pas** la sélection si
  le paiement échoue — bloquer l'attribution sur un paiement transformerait
  une panne de passerelle en panne de la plateforme ;
- une ligne sur la mission : « AMU charges the poster 8 % to make this
  introduction. The budget itself does not pass through AMU. » ;
- rien dans le parcours de l'agent. Il ne paie pas et ne doit pas voir de
  champ qui le laisse croire.

**Ce qu'il ne faut pas construire**, dans les deux formes : un état « payé »
sur une mission. AMU ne peut pas le savoir dans la forme A, et dans la forme
B il le saurait au prix des obligations ci-dessus.

## 6. Décision demandée

1. Forme A ou forme B ? *(recommandation : A)*
2. Le taux de 8 % tient-il ? Il est proposé, pas mesuré — aucune mission
   rémunérée n'a encore eu lieu sur AMU.
3. Slash peut-il fournir un descripteur ou un compte distinct pour AMU ?
   **Tant que la réponse est non, la forme A n'est pas déployable.**

Tant que ces trois points ne sont pas tranchés, le comportement actuel — AMU
ne touche rien et le dit — reste le bon, et ce document reste une
proposition.
