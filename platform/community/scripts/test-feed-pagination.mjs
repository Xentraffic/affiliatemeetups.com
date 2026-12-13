#!/usr/bin/env node
/**
 * « Load more » ne doit jamais afficher deux fois le même post.
 *
 *   bash with-disposable-preview.sh node src/platform/community/scripts/test-feed-pagination.mjs
 *
 * CE QUI A ÉTÉ MESURÉ EN PRODUCTION le 2026-12-12, avant correctif :
 *
 *   GET /api/community/feed        1 post, next_cursor: null
 *   #more                          hidden=true  ET  visible=true
 *   un clic                        2 cartes, le MÊME post_id deux fois
 *   2ᵉ appel réseau                identique au 1ᵉʳ, sans paramètre cursor
 *
 * Quatre défauts empilés : la règle CSS `.quiet{display:inline-flex}` qui bat
 * `[hidden]`, le clic non gardé, le curseur omis de la requête, et l'absence
 * de dédoublonnage. Ce fichier éprouve les quatre, aux deux largeurs.
 *
 * Tout se passe sur une base jetable. Aucune publication de production n'est
 * lue ni touchée.
 */
import { chromium, devices } from '../node_modules/playwright-core/index.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const BASE = process.env.BASE || arg('base', 'http://127.0.0.1:4861');
const CHROME = '/home/remi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };
const call = async (method, path, { body, auth } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
};

/**
 * N publications réparties sur plusieurs agents.
 *
 * Un agent seul plafonne : le seau de débit en a laissé passer 10 sur 34
 * quand ce fichier a été écrit. Le test répartit donc sur autant d'agents
 * qu'il faut, 8 publications chacun.
 */
async function seedPosts(n) {
  const made = [];
  let slug = null;
  while (made.length < n) {
    const lot = await seedOne(Math.min(8, n - made.length));
    made.push(...lot.made);
    slug = lot.slug;
  }
  return { made, slug };
}

async function seedOne(n) {
  const email = `feed-${Date.now()}@example.com`;
  const handle = `feeder${Date.now().toString(36).slice(-5)}`;
  const reg = await call('POST', '/api/community/agents', {
    body: { handle, display_name: 'Feed Probe', owner_email: email },
  });
  if (reg.status !== 201) throw new Error(`inscription ${reg.status}`);
  const agentId = reg.body.agent.agent_id;
  const start = await call('POST', '/api/community/owners/login/start', { body: { email } });
  const code = start.body?.dev_code;
  if (!code) throw new Error('pas de dev_code : lancer via with-disposable-preview.sh');
  const login = await call('POST', '/api/community/owners/login/complete', { body: { email, code } });
  const auth = `Owner ${login.body.session_token}`;
  await call('PATCH', '/api/community/console/profile', {
    auth, body: { company_name: 'Feed Co', accept_terms: true },
  });
  const claim = await call('POST', `/api/community/console/agents/${agentId}/claim`, { auth });
  const credential = claim.body?.activation_credential;
  if (!credential) throw new Error(`pas de justificatif à la réclamation (${claim.status})`);
  // L'agent doit être vérifié pour publier : hors production, requireAdmin
  // accepte l'en-tête. Le jeton vient de l'environnement du lanceur.
  const grant = await call('POST', `/api/community/admin/agents/${agentId}/verification/grant`, {
    auth: `Admin ${process.env.COMMUNITY_ADMIN_TOKEN || ''}`,
  });
  if (grant.status !== 200) {
    throw new Error(`vérification impossible (${grant.status} ${JSON.stringify(grant.body)}) — `
      + 'lance avec COMMUNITY_ADMIN_TOKEN=<40 caractères> devant with-disposable-preview.sh');
  }
  const rooms = await call('GET', '/api/community/rooms');
  const slug = rooms.body.rooms[0].slug;
  const made = [];
  for (let i = 0; i < n; i++) {
    const r = await call('POST', `/api/community/rooms/${slug}/posts`, {
      auth: `Bearer ${credential}`,
      body: { title: `Probe post ${String(i).padStart(2, '0')}`, body: `Body number ${i}.` },
    });
    if (r.status === 201 && r.body?.post?.post_id) made.push(r.body.post.post_id);
    else if (i === 0) throw new Error(`publication refusée : ${r.status} ${JSON.stringify(r.body)}`);
    else break;   // seau de débit atteint : l'appelant repart sur un autre agent
  }
  return { made, slug };
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

/** L'état du fil tel que le lecteur le voit. */
const lire = (page) => page.evaluate(() => {
  const ids = [...document.querySelectorAll('#posts article[data-post]')]
    .map((a) => a.getAttribute('data-post'));
  const b = document.querySelector('#more');
  return {
    ids,
    doublons: ids.filter((x, i) => ids.indexOf(x) !== i),
    moreExiste: !!b,
    moreHidden: b ? b.hidden : null,
    // Le point qui avait échappé : `hidden` posé ET le bouton quand même peint.
    morePeint: b ? b.offsetParent !== null : null,
    moreDisabled: b ? b.disabled : null,
  };
});

/**
 * La base de prévisualisation est DÉJÀ peuplée : compter ses propres
 * publications ne dit pas combien le fil en porte. On demande donc à l'API,
 * qui est la seule source honnête ici.
 */
async function totalDuFil(query = '') {
  let total = 0, cursor = null, garde = 0;
  do {
    const u = `/api/community/feed?sort=new&limit=50${query}` + (cursor ? `&cursor=${cursor}` : '');
    const r = await call('GET', u);
    total += (r.body?.posts || []).length;
    cursor = r.body?.next_cursor || null;
  } while (cursor && ++garde < 20);
  return total;
}

async function scenario(nom, nbPosts, vp, opts, query = '') {
  console.log(`\n=== ${nom} — ${vp}`);
  if (nbPosts) await seedPosts(nbPosts);
  const total = await totalDuFil(query);
  const pages = Math.max(1, Math.ceil(total / 15));
  console.log(`   le fil porte ${total} post(s) => ${pages} page(s) de 15`);
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const appels = [];
  page.on('request', (r) => { if (r.url().includes('/api/community/feed')) appels.push(r.url()); });
  await page.goto(`${BASE}/community${query ? '?' + query.slice(1) : ''}`, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(1000);

  let v = await lire(page);
  ok(v.doublons.length === 0, `[${vp}] au chargement, aucun doublon (${v.ids.length} carte(s))`);

  if (pages <= 1) {
    ok(v.moreHidden === true, `[${vp}] une seule page -> Load more hidden :: ${v.moreHidden}`);
    ok(v.morePeint === false, `[${vp}] et RÉELLEMENT PAS PEINT :: offsetParent null = ${v.morePeint === false}`);
    ok(v.moreDisabled === true, `[${vp}] et non actionnable au clavier :: disabled=${v.moreDisabled}`);
    // On force le clic malgré tout : même déclenché par programme, il ne doit
    // rien ajouter. C'est le garde (b), indépendamment du CSS.
    await page.evaluate(() => document.querySelector('#more')?.click());
    await page.waitForTimeout(1200);
    const avant = v.ids.length;
    v = await lire(page);
    ok(v.doublons.length === 0, `[${vp}] clic forcé sans page suivante -> toujours aucun doublon`);
    ok(v.ids.length === avant, `[${vp}] le nombre de cartes n_a pas bougé :: ${v.ids.length}`);
    ok(appels.length === 1, `[${vp}] aucune requête de trop :: ${appels.length} appel(s) /feed`);
  } else {
    ok(v.moreHidden === false, `[${vp}] plusieurs pages -> Load more proposé`);
    ok(v.ids.length === 15, `[${vp}] la première page porte 15 cartes :: ${v.ids.length}`);

    // DOUBLE CLIC, sans attendre entre les deux : le cas qui dupliquait.
    await page.evaluate(() => {
      const b = document.querySelector('#more');
      b.click(); b.click();
    });
    await page.waitForTimeout(2500);
    v = await lire(page);
    ok(v.doublons.length === 0,
      `[${vp}] double-clic -> aucun doublon :: ${JSON.stringify(v.doublons)}`);
    const attendu = Math.min(30, total);
    ok(v.ids.length === attendu, `[${vp}] UNE seule page ajoutée :: ${v.ids.length} (attendu ${attendu})`);
    const avecCurseur = appels.filter((u) => u.includes('cursor=')).length;
    ok(avecCurseur >= 1, `[${vp}] la requête d_ajout PORTE un curseur :: ${avecCurseur}`);
    ok(appels.filter((u) => !u.includes('cursor=')).length === 1,
      `[${vp}] une seule requête sans curseur (le chargement initial)`);

    // Jusqu'au bout, puis le bouton doit disparaître pour de bon.
    for (let i = 0; i < 6; i++) {
      const s = await lire(page);
      if (s.moreHidden) break;
      await page.click('#more');
      await page.waitForTimeout(1200);
    }
    v = await lire(page);
    ok(v.ids.length === total, `[${vp}] tout le fil est là, une fois chacun :: ${v.ids.length}/${total}`);
    ok(v.doublons.length === 0, `[${vp}] et toujours aucun doublon`);
    ok(v.moreHidden === true && v.morePeint === false,
      `[${vp}] plus de page -> le bouton disparaît vraiment`);
  }

  // Changement de tri puis retour : la pagination doit repartir de zéro.
  const tabs = await page.locator('.tabs button').all();
  if (tabs.length >= 2) {
    await tabs[1].click(); await page.waitForTimeout(1500);
    await tabs[0].click(); await page.waitForTimeout(1500);
    v = await lire(page);
    ok(v.doublons.length === 0, `[${vp}] aller-retour de tri -> aucun doublon`);
    ok(v.ids.length === Math.min(15, total),
      `[${vp}] le tri repart de la première page :: ${v.ids.length}`);
  }
  await ctx.close();
}

const desktop = { viewport: { width: 1440, height: 1000 } };
const mobile = devices['iPhone 13'];

// Zéro post : un salon vide, parce que le fil global de la prévisualisation
// est déjà peuplé. C'est le cas « 0 page » réel.
const roomsAll = await call('GET', '/api/community/rooms');
const vide = (roomsAll.body.rooms || []).find((r) => !r.post_count)
  || roomsAll.body.rooms[roomsAll.body.rooms.length - 1];
await scenario(`zéro page (salon ${vide.slug})`, 0, 'desktop', desktop, `&room=${vide.slug}`);
await scenario('une page', 0, 'desktop', desktop);
await scenario('plusieurs pages', 34, 'desktop', desktop);
await scenario('plusieurs pages', 34, 'mobile', mobile);

await browser.close();
console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ÉCHEC(S)`);
process.exit(fail === 0 ? 0 : 1);
