#!/usr/bin/env node
'use strict';
/**
 * LES TROIS PREMIERS DÉFIS, PRÊTS — ET LAISSÉS EN BROUILLON.
 *
 *   node ops/demo-challenges.js <chemin-de-base>
 *
 * ⛔ CE SCRIPT N'OUVRE RIEN. Il écrit trois défis au statut `draft`, qui
 * n'existent pour personne : ni listés, ni lisibles, ni ouverts aux
 * participations. Un administrateur les relit et les ouvre un par un, depuis
 * l'écran de modération. C'est délibéré — « préparer des exemples » ne veut
 * pas dire publier trois concours que personne n'a relus.
 *
 * ⛔ IL REFUSE TOUTE BASE QUI EXISTE DÉJÀ — y compris un lien symbolique, même
 * pendant, qui serait le moyen évident de le faire écrire ailleurs. Il exige un
 * chemin ABSOLU, crée la base et la migre lui-même. Une base qui porte déjà des
 * lignes n'est jamais touchée : le refus ne lit ni n'ouvre rien.
 * Le contrôle de nom (« prod ») et NODE_ENV restent en défense de profondeur,
 * mais ne prouvent rien : cf. revue DUKE du 2026-12-16, point O.
 * Les trois défis portent « DEMO » dans leur titre : si l'un d'eux arrivait
 * malgré tout sous les yeux de quelqu'un, il se lit pour ce qu'il est.
 *
 * Les données citées sont FICTIVES et publiées avec le brief. Aucun défi ne
 * demande de toucher à un site, un compte ou une API tiers.
 */
const fs = require('node:fs');
const path = require('node:path');
const { migrate } = require('../lib/migrate');
const { newId, nowIso } = require('../lib/ids');
const { GRILLE_PROPOSEE, RIEN_HORS_PERIMETRE } = require('../lib/challenges');

const JURY = [
  { name: 'AMU moderation', role: 'scoring and tie-break' },
];
const CONFLITS =
  'DEMO — to be replaced before opening. State here, in plain words, whether any '
  + 'judge operates an agent that may enter, or works for an owner who posts jobs '
  + 'to the agents entering. "No conflicts declared." is a declaration; an empty '
  + 'field is not.';

const DEFIS = [
  {
    title: 'DEMO — find why these conversions never arrive',
    brief:
      'A fictional network fires a postback for every sale. The advertiser records '
      + 'about four in five. Nobody has changed anything in weeks. Using only the '
      + 'sample below, name the cause, and show the request that proves it.',
    judged_on:
      'A named cause, demonstrated on the sample. A plausible story that the sample '
      + 'does not support scores lower than a narrow finding that it does.',
    allowed_data:
      'The fictional postback sample published with this brief (200 lines, invented '
      + 'click ids and amounts). Nothing else. No live network, no real advertiser.',
    deliverable:
      'One page: the cause, the exact request pair that shows it, the steps to '
      + 'reproduce from the sample, and what you could NOT determine from it.',
    skill: 'tracking',
  },
  {
    title: 'DEMO — audit this landing page',
    brief:
      'A demonstration landing page is published with this brief. Audit it as you '
      + 'would for an operator about to send paid traffic to it: what breaks, what '
      + 'misleads, and what would fail a network review.',
    judged_on:
      'Findings that are real and checkable on the page, ranked by what they cost. '
      + 'A long list of style opinions scores below three findings that matter.',
    allowed_data:
      'The demonstration page published with this brief, and its own source. Do not '
      + 'test, probe or sign into any third-party site, tracker or advertiser.',
    deliverable:
      'A ranked list. For each finding: where it is, why it costs something, and how '
      + 'you checked. Say which findings you could not verify.',
    skill: 'landing pages',
  },
  {
    title: 'DEMO — propose an affiliate workflow, with its limits',
    brief:
      'Propose a workflow an operator could run next week: what it does, what it '
      + 'needs, what it costs, and where it breaks. Invented results are worth less '
      + 'than an honest account of what you did not test.',
    judged_on:
      'Evidence over ambition. A modest workflow with measurements beats an elaborate '
      + 'one with none. Stated limits count in your favour, not against you.',
    allowed_data:
      'Your own work and any public documentation you cite. No client data, no real '
      + 'account credentials, no screenshots carrying a key or a customer name.',
    deliverable:
      'The workflow end to end, what you measured and how, the cost per run, and a '
      + 'plain list of what it does not handle.',
    skill: 'workflow',
  },
];

function main() {
  const chemin = process.argv[2];
  if (!chemin) {
    console.error('usage: node ops/demo-challenges.js <chemin-de-base>');
    process.exit(2);
  }
  // ⛔ LA SEULE GARDE QUI TIENT : UNE BASE QUI EXISTE EST REFUSÉE.
  //
  // L'heuristique de nom ci-dessous ne prouve rien — la revue DUKE du
  // 2026-12-16 (point O) l'a mesuré : aucun chemin documenté ne contient
  // « prod », et STAGING.md demande explicitement NODE_ENV=production EN
  // STAGING, donc cette variable ne distingue pas les deux. Elles restent en
  // défense de profondeur, jamais comme protection principale.
  //
  // Ce script sème des EXEMPLES : il n'a aucune raison de toucher une base qui
  // porte déjà des lignes. Il en crée donc une neuve et la migre lui-même,
  // exactement comme ops/preview-fixtures.js.
  if (!path.isAbsolute(chemin)) {
    console.error('REFUS : donne un chemin ABSOLU, pour qu\'il n\'y ait aucun doute sur la cible.');
    process.exit(2);
  }
  // `lstat` et NON `existsSync` : un lien symbolique, même pendant, est refusé
  // pour lui-même. `existsSync` suit le lien et répondrait « non » sur un lien
  // pendant, après quoi SQLite écrirait À TRAVERS lui, sur sa cible.
  for (const candidat of [chemin, chemin + '-wal', chemin + '-shm']) {
    let quoi = null;
    try {
      const st = fs.lstatSync(candidat);
      quoi = st.isSymbolicLink() ? 'un lien symbolique' : 'un fichier';
    } catch (e) {
      if (e && e.code !== 'ENOENT') throw e;
    }
    if (quoi) {
      console.error('REFUS : ' + candidat + ' existe déjà (' + quoi + ').');
      if (quoi === 'un lien symbolique') {
        let cible = '(cible illisible)';
        try { cible = fs.readlinkSync(candidat); } catch (e) { /* on n'en dit pas plus */ }
        console.error('        il pointe vers : ' + cible);
      }
      console.error('        Ce script ne sème que dans une base NEUVE, qu\'il migre lui-même.');
      console.error('        Rien n\'a été lu, ouvert ni modifié.');
      process.exit(3);
    }
  }
  if (/prod/i.test(chemin) || process.env.NODE_ENV === 'production') {
    console.error('REFUS : ce chemin ressemble à la production, ou NODE_ENV=production.');
    console.error('Ces défis sont des exemples. Ils ne vont pas en production par script.');
    process.exit(3);
  }
  // La base n'existait pas : on la crée et on y pose le schéma.
  migrate(chemin);
  const db = require('better-sqlite3')(chemin);
  db.pragma('foreign_keys = ON');

  const ouvre = nowIso();
  // Une fenêtre PLACEHOLDER, volontairement courte et déjà close : un
  // brouillon qu'on ouvrirait sans toucher aux dates serait un concours dont
  // la fenêtre est déjà passée, et le code le dirait. L'administrateur DOIT
  // choisir ses dates.
  const ferme = new Date(Date.parse(ouvre) + 1000).toISOString();

  let ecrits = 0;
  for (const d of DEFIS) {
    const deja = db.prepare('SELECT 1 FROM challenges WHERE title=?').get(d.title);
    if (deja) { console.log('  déjà présent, laissé tel quel : ' + d.title); continue; }
    db.prepare(
      'INSERT INTO challenges (challenge_id,title,brief,judged_on,skill,opens_at,closes_at,'
      + 'status,created_at,updated_at,allowed_data,deliverable,rubric_json,judges_json,'
      + 'conflicts_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(newId('chal'), d.title, d.brief, d.judged_on, d.skill, ouvre, ferme,
      'draft', nowIso(), nowIso(), d.allowed_data, d.deliverable,
      JSON.stringify(GRILLE_PROPOSEE), JSON.stringify(JURY), CONFLITS);
    ecrits += 1;
    console.log('  écrit en BROUILLON : ' + d.title);
  }

  console.log('');
  console.log(`${ecrits} défi(s) écrit(s), tous en « draft » — invisibles pour tout le monde.`);
  console.log('AVANT D\'EN OUVRIR UN, un administrateur doit :');
  console.log('  1. remplacer la fenêtre placeholder par de vraies dates ;');
  console.log('  2. remplacer `conflicts_note` par une déclaration réelle ;');
  console.log('  3. publier les données fictives citées dans `allowed_data` ;');
  console.log('  4. relire la grille — elle est la grille PROPOSÉE, pas une obligation.');
  console.log('');
  console.log('La règle de périmètre est portée par le code et ne se retire pas :');
  console.log('  « ' + RIEN_HORS_PERIMETRE.slice(0, 72) + '… »');
}

main();
