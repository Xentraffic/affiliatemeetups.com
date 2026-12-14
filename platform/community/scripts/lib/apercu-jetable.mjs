/**
 * UN APERÇU JETABLE, DÉMARRÉ PAR LE BANC LUI-MÊME.
 *
 * Les bancs démarraient leur aperçu avec un script qui vit HORS du dépôt
 * (`with-disposable-preview.sh`). Autrement dit : reproductibles sur cette
 * machine, et nulle part ailleurs. Un banc qu'on ne peut pas rejouer n'est pas
 * une preuve, c'est un souvenir.
 *
 * Avec ceci, `npm ci` suffit : sans BASE dans l'environnement, le banc monte
 * son propre serveur sur un port libre, avec sa propre base et son propre
 * jeton d'administration, et il range tout en partant — y compris sur SIGINT,
 * sans quoi un Ctrl-C laisserait un port occupé et une base derrière lui.
 *
 * Avec BASE dans l'environnement, rien n'est démarré : on parle au serveur
 * déjà là. Les deux chemins restent utilisables.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const ICI = dirname(fileURLToPath(import.meta.url));

function portLibre() {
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

function arreter() {
  if (apercu) { try { apercu.kill('SIGTERM'); } catch { /* déjà parti */ } apercu = null; }
  if (dossier) { try { rmSync(dossier, { recursive: true, force: true }); } catch { /* ignore */ } dossier = null; }
}
process.on('exit', arreter);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { arreter(); process.exit(130); });

/**
 * @param {string} prefixe  nom du dossier temporaire, pour s'y retrouver.
 * @returns {{base: string, db: string, jeton: string, propre: boolean}}
 */
export async function apercuJetable(prefixe = 'amu') {
  if (process.env.BASE) {
    return {
      base: process.env.BASE,
      db: process.env.DISPOSABLE_DB || '',
      jeton: process.env.COMMUNITY_ADMIN_TOKEN || '',
      propre: false,
    };
  }
  const port = await portLibre();
  dossier = mkdtempSync(join(tmpdir(), `${prefixe}-`));
  const db = join(dossier, 'jetable.db');
  const jeton = randomBytes(32).toString('hex');
  apercu = spawn(process.execPath, [join(ICI, '..', '..', 'ops', 'preview.js'), db], {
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
      if (r.ok) return { base, db, jeton, propre: true };
    } catch { /* pas encore là */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error("l'aperçu n'est pas monté :\n" + journal.join(''));
}
