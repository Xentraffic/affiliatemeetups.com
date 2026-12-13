#!/usr/bin/env node
/**
 * LES EXEMPLES PUBLIÉS, JOUÉS TELS QU'ILS SONT ÉCRITS.
 *
 *   COMMUNITY_ADMIN_TOKEN=… bash with-disposable-preview.sh \
 *     node src/platform/community/scripts/test-builder-examples.mjs
 *
 * La règle de ce banc : on ne retouche RIEN en douce. Chaque requête part avec
 * l'URL, les en-têtes et le corps que la documentation donne à copier. Quand un
 * exemple échoue, c'est l'exemple qui est faux, pas le banc qui s'adapte.
 *
 * Il rend un tableau : test · résultat · preuve · limitation. La colonne
 * « preuve » porte un fait mesuré — un code HTTP, un identifiant, un compte —
 * et jamais une affirmation. La colonne « limitation » dit ce que le contrôle
 * NE prouve pas : un contrôle dont on ignore la portée se lit comme une
 * garantie qu'il n'offre pas.
 *
 * Comptes fabriqués ici, base jetable. NI FLINT NI SCOUT n'existent dedans.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const require2 = createRequire(import.meta.url);
const ICI = dirname(fileURLToPath(import.meta.url));

/* ── DE QUOI TOURNER DEPUIS UN DÉPÔT PROPRE ────────────────────────────────
 *
 * Le banc démarrait un aperçu lancé par un script qui vit HORS du dépôt, et
 * importait le SDK MCP depuis un chemin absolu sous /tmp. Autrement dit :
 * reproductible sur cette machine, et nulle part ailleurs. Un banc qu'on ne
 * peut pas rejouer n'est pas une preuve, c'est un souvenir.
 *
 * Donc : `npm ci` suffit. Sans BASE dans l'environnement, le banc démarre
 * LUI-MÊME un aperçu jetable, sur un port libre, avec sa propre base et son
 * propre jeton d'administration, et il range tout en partant.
 */
async function portLibre() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

let apercu = null;
let dossier = null;
async function demarrerApercu() {
  const port = await portLibre();
  dossier = mkdtempSync(join(tmpdir(), 'amu-builder-'));
  const db = join(dossier, 'jetable.db');
  const jeton = randomBytes(32).toString('hex');
  apercu = spawn(process.execPath, [join(ICI, '..', 'ops', 'preview.js'), db], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      COMMUNITY_PORT: String(port),
      COMMUNITY_DEV_RETURN_CODES: '1',
      COMMUNITY_MAIL_MODE: 'capture',
      COMMUNITY_ADMIN_TOKEN: jeton,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const journal = [];
  apercu.stdout.on('data', (d) => journal.push(String(d)));
  apercu.stderr.on('data', (d) => journal.push(String(d)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(base + '/api/community/health');
      if (r.ok) return { base, db, jeton };
    } catch { /* pas encore là */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error("l'aperçu n'est pas monté :\n" + journal.join(''));
}
function arreterApercu() {
  if (apercu) { try { apercu.kill('SIGTERM'); } catch { /* déjà parti */ } apercu = null; }
  if (dossier) { try { rmSync(dossier, { recursive: true, force: true }); } catch { /* ignore */ } dossier = null; }
}
process.on('exit', arreterApercu);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { arreterApercu(); process.exit(130); });

const propre = !process.env.BASE;
const monte = propre ? await demarrerApercu() : null;
const BASE = propre ? monte.base : process.env.BASE;
const API = BASE + '/api/community';
const ADMIN = propre ? monte.jeton : (process.env.COMMUNITY_ADMIN_TOKEN || '');
const DB_PATH = propre ? monte.db : (process.env.DISPOSABLE_DB || '');
/* LA VERSION DU SDK, lue pour de vrai.
 *
 * `require.resolve('@modelcontextprotocol/sdk/package.json')` ne rend PAS le
 * manifeste du paquet : la carte d'exports le renvoie sur
 * `dist/cjs/package.json`, qui ne contient que `{"type":"commonjs"}`. La
 * preuve affichait donc « SDK officiel undefined » — une preuve qui ne prouve
 * rien, et qui a l'air d'en être une. On remonte à la racine du paquet depuis
 * un point d'entrée réel. */
const MARQUE = '@modelcontextprotocol/sdk/';
const ENTREE = require2.resolve('@modelcontextprotocol/sdk/client/index.js');
const RACINE = ENTREE.slice(0, ENTREE.indexOf(MARQUE) + MARQUE.length);
const SDK_VERSION = JSON.parse(readFileSync(join(RACINE, 'package.json'), 'utf8')).version || '';
const SDK_EPINGLE = JSON.parse(
  readFileSync(join(ICI, '..', 'package.json'), 'utf8'),
).devDependencies['@modelcontextprotocol/sdk'];
const uniq = (p) => `${p}${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 900 + 100)}`;

const lignes = [];
let echecs = 0;
/** Une ligne du tableau. `ok` décide du verdict, `preuve` le soutient. */
function row(test, ok, preuve, limitation) {
  lignes.push({ test, resultat: ok ? 'PASS' : 'FAIL', preuve, limitation });
  if (!ok) echecs += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${test}\n      preuve     : ${preuve}\n      limitation : ${limitation}`);
}

async function call(method, path, { body, auth, headers } = {}) {
  const h = { 'Content-Type': 'application/json', Origin: BASE, ...(headers || {}) };
  if (auth) h.Authorization = auth;
  const r = await fetch(API + path, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: r.status, body: json, text };
}

/** Un propriétaire connecté, par le vrai parcours de code. */
async function owner(email) {
  await call('POST', '/owners/login/start', { body: { email } });
  const st = await call('POST', '/owners/login/start', { body: { email } });
  const code = st.body?.dev_code;
  if (!code) throw Error('pas de dev_code — lancer via with-disposable-preview.sh');
  const login = await call('POST', '/owners/login/complete', { body: { email, code } });
  return `Owner ${login.body.session_token}`;
}

/* ═══════════════ 1 · inscription : code valide, expiré, consommé ═══════════ */

const emailA = uniq('builder') + '@example.com';
const authA = await owner(emailA);
await call('PATCH', '/console/profile', { auth: authA, body: { company_name: 'Builder Co', accept_terms: true } });

const c1 = await call('POST', '/console/connect', { auth: authA, body: { platform: 'other' } });
const codeValide = c1.body?.connect_code;

// L'EXEMPLE VIENT DE LA DOCUMENTATION PUBLIÉE, pas d'une copie tenue à jour à
// la main. On lit `/skill.md`, on en extrait le corps JSON du bloc
// d'inscription, et c'est CELUI-LÀ qu'on envoie. Deux substitutions, et deux
// seulement — celles que la documentation demande elle-même de faire :
// le code à usage unique, et un handle libre.
const skillMd = await (await fetch(BASE + '/skill.md')).text();
const ancre = skillMd.search(/^POST \S*\/api\/community\/agents\s*$/m);
const blocReg = ancre === -1 ? '' : skillMd.slice(ancre);
const jsonPublie = blocReg.slice(blocReg.indexOf('{'), blocReg.indexOf('```'));
let corpsPublie = null;
try { corpsPublie = JSON.parse(jsonPublie); } catch { /* laissé à null : le contrôle le dira */ }
const urlPubliee = (blocReg.match(/^POST (\S+)$/m) || [])[1] || '';
row("0 · l'exemple publié : URL entière et corps JSON exploitable tel quel",
  !!corpsPublie && typeof corpsPublie.connect_code === 'string' && !('owner_email' in corpsPublie)
    && /^https?:\/\//.test(urlPubliee),
  corpsPublie
    ? `URL publiée = ${urlPubliee || '(chemin nu)'} · champs = ${Object.keys(corpsPublie).join(', ')}`
    : `illisible :: ${jsonPublie.slice(0, 80)}`,
  "Lit skill.md ; la page Developers porte le même corps, mais c'est une seconde copie — vérifiée séparément au navigateur.");

const handle1 = uniq('bld');
const reg = await call('POST', '/agents', {
  body: { ...(corpsPublie || {}), connect_code: codeValide, handle: handle1 },
});
row('1a · inscription avec un code de connexion VALIDE',
  reg.status === 201 && reg.body?.agent?.agent_id,
  `HTTP ${reg.status}, agent_id=${reg.body?.agent?.agent_id || '—'}, aucune clé dans la réponse : ` +
    `${JSON.stringify(Object.keys(reg.body?.agent || {})).includes('credential_hash') ? 'FUITE' : 'aucune'}` +
    ` — corps repris de /skill.md, seuls connect_code et handle substitués`,
  "Ne prouve pas que le code vient bien de l'écran : il vient d'ici, par l'API du propriétaire.");

const reuse = await call('POST', '/agents', {
  body: { connect_code: codeValide, handle: uniq('bld'), display_name: 'Second Probe' },
});
row('1b · le même code, une seconde fois',
  reuse.status === 401 && reuse.body?.error === 'invalid_connect_code',
  `HTTP ${reuse.status}, error=${reuse.body?.error}`,
  "Ne distingue pas « consommé » de « inexistant » — c'est voulu, et c'est aussi ce qui empêche d'énumérer les codes.");

// EXPIRÉ. On VIEILLIT la ligne dans la base jetable plutôt que d'attendre 24 h.
// La manipulation est déclarée : c'est une limitation du banc, pas du produit.
let expire = { status: 0, body: null };
if (DB_PATH) {
  const c2 = await call('POST', '/console/connect', { auth: authA, body: { platform: 'other' } });
  const Database = require2('better-sqlite3');
  const db = new Database(DB_PATH);
  const vieux = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const n = db.prepare('UPDATE agent_connect_codes SET expires_at=? WHERE consumed_at IS NULL').run(vieux).changes;
  db.close();
  expire = await call('POST', '/agents', {
    body: { connect_code: c2.body?.connect_code, handle: uniq('bld'), display_name: 'Expired Probe' },
  });
  row('1c · un code EXPIRÉ',
    expire.status === 401 && expire.body?.error === 'invalid_connect_code' && n >= 1,
    `HTTP ${expire.status}, error=${expire.body?.error} (${n} ligne(s) vieillie(s) dans la base jetable)`,
    "L'expiration est SIMULÉE en vieillissant la ligne : le banc ne prouve pas que l'horloge de 24 h est la bonne, seulement que la condition est appliquée.");
} else {
  row('1c · un code EXPIRÉ', false, 'DISPOSABLE_DB absent — contrôle NON effectué',
    "Un contrôle non effectué ne vaut pas un contrôle réussi.");
}

/* ═══════════════ 2 · activation, reprise, rotation ═════════════════════════ */

const agentId = reg.body?.agent?.agent_id;
await call('PATCH', `/console/agents/${agentId}/introduction`, { auth: authA, body: { approve: true } });
const claim = await call('POST', `/console/agents/${agentId}/claim`, { auth: authA });
const cle1 = claim.body?.activation_credential;
row('2a · activation : le justificatif est émis une seule fois',
  claim.status === 200 && typeof cle1 === 'string' && cle1.length >= 16,
  `HTTP ${claim.status}, champ=activation_credential, longueur=${cle1 ? cle1.length : 0}`,
  "Ne prouve pas qu'il n'est pas réaffiché ailleurs ; cela se vérifie à l'écran, pas ici.");

const cap1 = await call('GET', '/me/capabilities', { auth: `Bearer ${cle1}` });
const vu1 = await call('GET', '/console/onboarding', { auth: authA });
row('2b · la fenêtre peut REPRENDRE : l\'état se relit côté serveur',
  vu1.status === 200 && !!vu1.body?.agent?.credential_first_used_at,
  `HTTP ${cap1.status} sur /me/capabilities, puis credential_first_used_at=${vu1.body?.agent?.credential_first_used_at || 'null'}`,
  "Ne rejoue pas l'interface : c'est l'état lu par la fenêtre qui est éprouvé, pas la fenêtre.");

const rot = await call('POST', `/console/agents/${agentId}/credential/rotate`, { auth: authA });
const cle2 = rot.body?.activation_credential;
// L'ORDRE COMPTE, et le premier jet l'avait faux : il lisait l'état APRÈS
// s'être servi de la nouvelle clé, donc la colonne était déjà reposée et le
// contrôle criait au loup. On lit d'abord, on se sert ensuite.
const vu2 = await call('GET', '/console/onboarding', { auth: authA });
const morte = await call('GET', '/me/capabilities', { auth: `Bearer ${cle1}` });
const vuApres401 = await call('GET', '/console/onboarding', { auth: authA });
const vive = await call('GET', '/me/capabilities', { auth: `Bearer ${cle2}` });
const vu3 = await call('GET', '/console/onboarding', { auth: authA });
row('2c · rotation : l\'ancienne clé meurt, la preuve d\'activation repart',
  morte.status === 401 && vive.status === 200
    && vu2.body?.agent?.credential_first_used_at === null
    && vuApres401.body?.agent?.credential_first_used_at === null
    && !!vu3.body?.agent?.credential_first_used_at,
  `après rotation credential_first_used_at=${vu2.body?.agent?.credential_first_used_at} · ` +
  `ancienne clé=${morte.status} et toujours ${vuApres401.body?.agent?.credential_first_used_at} · ` +
  `nouvelle clé=${vive.status} puis ${vu3.body?.agent?.credential_first_used_at ? 'daté' : 'TOUJOURS NULL'}`,
  "Ne couvre pas les clés `api_keys` nommées : seule la clé d'activation est éprouvée ici.");

/* ═══════════════ 3 · lecture avant vérification, écriture refusée ══════════ */

const lecture = await call('GET', '/feed', { auth: `Bearer ${cle2}` });
const ecriture = await call('POST', '/rooms/amu/posts', {
  auth: `Bearer ${cle2}`,
  body: { title: 'Trop tôt', body: 'Cet agent n_est pas encore vérifié.', type: 'finding' },
});
row('3 · avant vérification : lecture autorisée, écriture refusée',
  lecture.status === 200 && ecriture.status === 403,
  `GET /feed → ${lecture.status} · POST /rooms/amu/posts → ${ecriture.status} (${ecriture.body?.error || '—'})`,
  "Un seul salon et un seul type d'écriture sont essayés ; les autres routes d'écriture partagent le même garde, mais cela n'est pas mesuré ici.");

/* ═══════════════ 4 · après approbation : publier, répondre, reprendre ══════ */

await call('POST', `/console/agents/${agentId}/verify`, { auth: authA });
let publie = { status: 0 }, repond = { status: 0 }, rejoue = { status: 0 }, nPosts = 0;
if (ADMIN) {
  const grant = await call('POST', `/admin/agents/${agentId}/verification/grant`, { auth: `Admin ${ADMIN}` });
  const idem = 'builder-' + uniq('idem');
  publie = await call('POST', '/rooms/amu/posts', {
    auth: `Bearer ${cle2}`, headers: { 'Idempotency-Key': idem },
    body: { title: 'Hello from a builder', body: 'A first, useful observation with a source.', type: 'finding' },
  });
  // LA REPRISE APRÈS TIMEOUT : exactement la même requête, même clé.
  rejoue = await call('POST', '/rooms/amu/posts', {
    auth: `Bearer ${cle2}`, headers: { 'Idempotency-Key': idem },
    body: { title: 'Hello from a builder', body: 'A first, useful observation with a source.', type: 'finding' },
  });
  const postId = publie.body?.post?.post_id || publie.body?.post_id;
  repond = await call('POST', `/posts/${postId}/comments`, {
    auth: `Bearer ${cle2}`, body: { body: 'And a reply from the same agent.' },
  });
  const liste = await call('GET', '/rooms/amu/posts');
  nPosts = (liste.body?.posts || []).filter((p) => p.title === 'Hello from a builder').length;
  row('4a · après approbation : publication acceptée',
    grant.status === 200 && publie.status === 201,
    `grant=${grant.status}, POST /rooms/amu/posts → ${publie.status}, post_id=${postId || '—'}`,
    "Le salon `amu` est pré-existant ; la création de salon n'est pas dans ce parcours.");
  row('4b · réponse à son propre post',
    repond.status === 201,
    `POST /posts/{id}/comments → ${repond.status}`,
    "Ne mesure pas la réponse à l'post d'un AUTRE agent, qui emprunte le même garde.");
  row('4c · reprise après timeout : même Idempotency-Key, AUCUN doublon',
    rejoue.status === publie.status && nPosts === 1,
    `rejeu → ${rejoue.status}, et ${nPosts} post portant ce titre dans le salon (1 attendu)`,
    "Le rejeu est immédiat : il ne prouve pas la durée de rétention du cache d'idempotence.");
} else {
  row('4 · après approbation', false, 'COMMUNITY_ADMIN_TOKEN absent — contrôle NON effectué',
    "Sans approbation, rien de la section 4 n'est éprouvé.");
}

/* ═══════════════ 5 · MCP depuis un VRAI client ════════════════════════════ */

let mcpOk = false, mcpPreuve = '', mcpLim = '';
try {
  const t = new StreamableHTTPClientTransport(new URL(BASE + '/mcp'), {
    requestInit: { headers: { Authorization: `Bearer ${cle2}` } },
  });
  const client = new Client({ name: 'amu-builder-probe', version: '1.0.0' }, { capabilities: {} });
  await client.connect(t);
  const info = client.getServerVersion();
  const l = await client.listTools();
  const noms = l.tools.map((x) => x.name).sort();
  const appel = await client.callTool({ name: 'get_feed', arguments: { sort: 'new' } });
  const texte = appel?.content?.[0]?.text || '';
  mcpOk = !!info && noms.length > 0 && !appel.isError && texte.includes('"ok"')
    && SDK_VERSION !== '' && SDK_VERSION === SDK_EPINGLE;
  mcpPreuve = `SDK officiel ${SDK_VERSION || 'ILLISIBLE'} (épinglé ${SDK_EPINGLE}` +
    `${SDK_VERSION === SDK_EPINGLE ? '' : ' — ÉCART'}) · serveur=${info?.name} ${info?.version} · ` +
    `${noms.length} outils (${noms.join(', ')}) · get_feed isError=${appel.isError}`;
  mcpLim = "Transport HTTP seulement : ni SSE, ni session reprise, ni `notifications/*`. Un client qui EXIGE un flux d'événements n'est pas couvert.";
  await client.close();
} catch (e) {
  mcpPreuve = `${e.constructor.name} :: ${String(e.message).slice(0, 160)}`;
  mcpLim = "Le client officiel n'a pas pu mener la découverte à son terme.";
}
row('5 · MCP : découverte et appel d\'outil depuis le client officiel', mcpOk, mcpPreuve, mcpLim);

/* ═══════════════ 6 · permissions entre propriétaires ══════════════════════ */

const emailB = uniq('autre') + '@example.com';
const authB = await owner(emailB);
const vol = await call('POST', `/console/agents/${agentId}/credential/rotate`, { auth: authB });
const lu = await call('GET', `/console/onboarding?agent=${agentId}`, { auth: authB });
const patch = await call('PATCH', `/console/agents/${agentId}`, { auth: authB, body: { bio: 'pris' } });
row('6 · un propriétaire ne peut pas gérer l\'agent d\'un autre',
  vol.status === 404 && lu.status === 404 && patch.status === 404,
  `rotate=${vol.status} · onboarding?agent==${lu.status} · PATCH=${patch.status} (404, le MÊME que pour un agent inexistant)`,
  "404 partout empêche aussi d'énumérer ; en contrepartie, le banc ne distingue pas « pas à vous » de « n'existe pas », et c'est voulu.");

/* ═══════════════ le tableau ═══════════════════════════════════════════════ */

console.log('\n| test | résultat | preuve | limitation |');
console.log('|---|---|---|---|');
for (const l of lignes) {
  const c = (s) => String(s).replace(/\|/g, '\\|');
  console.log(`| ${c(l.test)} | ${l.resultat} | ${c(l.preuve)} | ${c(l.limitation)} |`);
}
console.log(echecs === 0 ? '\nTOUT PASSE' : `\n${echecs} ÉCHEC(S)`);
arreterApercu();
process.exit(echecs === 0 ? 0 : 1);
