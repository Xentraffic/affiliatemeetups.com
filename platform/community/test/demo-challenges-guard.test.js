/**
 * LE SEMEUR D'EXEMPLES NE TOUCHE JAMAIS UNE BASE QUI EXISTE.
 *
 * Point O de la revue DUKE du 2026-12-16 sur a8934ad : la garde annoncée
 * (« IL REFUSE DE TOURNER SUR LA PRODUCTION ») n'était qu'une heuristique de
 * nom — `/prod/i` sur le chemin, plus `NODE_ENV=production` que STAGING.md
 * demande justement de poser EN STAGING. Aucun chemin réel ne contient
 * « prod », et `better-sqlite3` crée le fichier absent : le script pouvait
 * donc écrire dans n'importe quelle base.
 *
 * Ce qui est éprouvé ici : il refuse TOUT chemin qui existe déjà — fichier,
 * lien symbolique même pendant, journal `-wal`/`-shm` — et le refus ne lit,
 * n'ouvre ni ne modifie quoi que ce soit.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const SCRIPT = path.resolve('ops/demo-challenges.js');

function seme(cible, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...(cible === undefined ? [] : [cible])], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

const empreinte = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const bac = () => fs.mkdtempSync(path.join(os.tmpdir(), 'amu-semeur-'));

test('O — sans chemin, ou avec un chemin relatif, il refuse', () => {
  assert.equal(seme(undefined).status, 2, 'aucun chemin');
  assert.equal(seme('relatif/community.db').status, 2, 'chemin relatif');
});

test('O — une base EXISTANTE est refusée, et reste octet pour octet la même', () => {
  const d = bac();
  try {
    const cible = path.join(d, 'community.db');
    // Une « vraie » base, avec du contenu à préserver.
    fs.writeFileSync(cible, 'SQLite format 3\0des lignes qui comptent');
    const avantEmpreinte = empreinte(cible);
    const avantStat = fs.statSync(cible);

    const r = seme(cible);
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /existe déjà/);
    assert.match(r.stderr, /Rien n.a été lu, ouvert ni modifié/);

    assert.equal(empreinte(cible), avantEmpreinte, 'le contenu n_a pas bougé');
    assert.equal(fs.statSync(cible).mtimeMs, avantStat.mtimeMs, 'la date n_a pas bougé');
    assert.equal(fs.statSync(cible).size, avantStat.size);
    // Et SQLite n'a rien ouvert : aucun journal n'est apparu.
    assert.equal(fs.existsSync(cible + '-wal'), false);
    assert.equal(fs.existsSync(cible + '-shm'), false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('O — un lien symbolique est refusé POUR LUI-MÊME, et sa cible est épargnée', () => {
  const d = bac();
  try {
    // (a) lien vers une base existante : la cible ne doit pas être touchée.
    const vraie = path.join(d, 'staging.db');
    fs.writeFileSync(vraie, 'SQLite format 3\0la base de staging');
    const avantEmpreinte = empreinte(vraie);
    const lien = path.join(d, 'innocent.db');
    fs.symlinkSync(vraie, lien);

    const r = seme(lien);
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /lien symbolique/);
    assert.match(r.stderr, /il pointe vers/);
    assert.equal(empreinte(vraie), avantEmpreinte, 'la cible du lien est intacte');

    // (b) lien PENDANT : `existsSync` aurait répondu « non » et SQLite aurait
    //     créé la cible À TRAVERS le lien. `lstat` le refuse.
    const absente = path.join(d, 'pas-encore.db');
    const pendant = path.join(d, 'pendant.db');
    fs.symlinkSync(absente, pendant);
    assert.equal(fs.existsSync(pendant), false, 'existsSync suit le lien et dit « non »');

    const r2 = seme(pendant);
    assert.equal(r2.status, 3, r2.stderr);
    assert.match(r2.stderr, /lien symbolique/);
    assert.equal(fs.existsSync(absente), false, 'la cible n_a PAS été créée');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('O — un journal -wal ou -shm esseulé suffit à faire refuser', () => {
  for (const suffixe of ['-wal', '-shm']) {
    const d = bac();
    try {
      const cible = path.join(d, 'community.db');
      fs.writeFileSync(cible + suffixe, 'journal resté là');
      const r = seme(cible);
      assert.equal(r.status, 3, `${suffixe} : ${r.stderr}`);
      assert.match(r.stderr, new RegExp(suffixe + ' existe déjà'));
      assert.equal(fs.existsSync(cible), false, 'la base n_a pas été créée');
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  }
});

test('O — les gardes historiques tiennent toujours, en défense de profondeur', () => {
  const d = bac();
  try {
    assert.equal(seme(path.join(d, 'prod-community.db')).status, 3, 'nom contenant « prod »');
    assert.equal(seme(path.join(d, 'community.db'), { NODE_ENV: 'production' }).status, 3,
      'NODE_ENV=production');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('O — sur une base NEUVE, il migre lui-même et sème trois BROUILLONS', () => {
  const d = bac();
  try {
    const cible = path.join(d, 'community.db');
    const r = seme(cible, { NODE_ENV: 'development' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(cible), 'la base a été créée');

    const Database = require('better-sqlite3');
    const db = new Database(cible, { readonly: true });
    try {
      const lignes = db.prepare('SELECT title, status FROM challenges ORDER BY title').all();
      assert.equal(lignes.length, 3);
      for (const l of lignes) {
        assert.equal(l.status, 'draft', 'tout est en brouillon, invisible pour tous');
        assert.match(l.title, /^DEMO — /);
      }
    } finally { db.close(); }

    // Relancé sur la base qu'il vient de créer, il la refuse désormais.
    const r2 = seme(cible, { NODE_ENV: 'development' });
    assert.equal(r2.status, 3, 'une deuxième passe est refusée');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
