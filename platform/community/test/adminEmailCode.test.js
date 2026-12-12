/**
 * Un second facteur par courriel pour l'administrateur — et la frontière
 * qu'il ne doit jamais franchir.
 *
 * Le TOTP existant n'est pas remplacé : il reste accepté, et un test ici le
 * vérifie. Ce qui est ajouté est une alternative, demandée avec le jeton
 * d'administration comme premier facteur, envoyée à UNE adresse configurée.
 *
 * La propriété qui compte le plus est la séparation : les six chiffres d'un
 * propriétaire et les six chiffres d'un administrateur autorisent des choses
 * très différentes, et la boîte d'un propriétaire est une cible bien plus
 * tendre. Les deux premiers tests sont là pour ça.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startApp, call, capturedCodes } from './helpers.js';

const TOKEN = 'a'.repeat(40);
const ADMIN_MAIL = 'admin@example.com';

/** Le code que produirait une application d'authentification. */
function totpCode(secret, nowMs = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.toUpperCase().replace(/=|\s/g, '')) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 30000)));
  const mac = crypto.createHmac('sha1', key).update(counter).digest();
  const o = mac[19] & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function withApp(run, { email = ADMIN_MAIL, totp = null } = {}) {
  const before = {
    token: process.env.COMMUNITY_ADMIN_TOKEN,
    mail: process.env.COMMUNITY_ADMIN_EMAIL,
    totp: process.env.COMMUNITY_ADMIN_TOTP_SECRET,
  };
  process.env.COMMUNITY_ADMIN_TOKEN = TOKEN;
  if (email) process.env.COMMUNITY_ADMIN_EMAIL = email;
  else delete process.env.COMMUNITY_ADMIN_EMAIL;
  if (totp) process.env.COMMUNITY_ADMIN_TOTP_SECRET = totp;
  else delete process.env.COMMUNITY_ADMIN_TOTP_SECRET;
  const ctx = await startApp();
  try {
    return await run(ctx);
  } finally {
    await ctx.close();
    for (const [k, v] of [
      ['COMMUNITY_ADMIN_TOKEN', before.token],
      ['COMMUNITY_ADMIN_EMAIL', before.mail],
      ['COMMUNITY_ADMIN_TOTP_SECRET', before.totp],
    ]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const askCode = (base, token = TOKEN) =>
  call(base, 'POST', '/api/community/admin/login/email', { body: { token } });
const adminCode = () => capturedCodes().filter((c) => c.kind === 'admin').pop()?.code;
const signIn = (base, body) => call(base, 'POST', '/api/community/admin/login', { body });

test("le code d'un propriétaire n'ouvre PAS une session d'administration", async () => {
  await withApp(async (ctx) => {
    // un propriétaire tout ce qu'il y a de normal, qui reçoit SON code
    const email = 'owner@example.com';
    await call(ctx.base, 'POST', '/api/community/agents', {
      body: { handle: 'sep-probe', display_name: 'Sep Probe', owner_email: email },
    });
    await call(ctx.base, 'POST', '/api/community/owners/login/start', { body: { email } });
    const ownerCode = capturedCodes().filter((c) => c.email === email).pop().code;
    assert.match(ownerCode, /^\d{6}$/);

    // le jeton d'administration est bon, le code est celui du propriétaire
    const res = await signIn(ctx.base, { token: TOKEN, emailCode: ownerCode });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'invalid_admin_email_code');
    assert.equal(res.setCookie.length, 0, 'aucun cookie ne doit être posé');

    // et la console d'administration reste fermée
    const overview = await call(ctx.base, 'GET', '/api/community/admin/overview');
    assert.equal(overview.status, 403);
  });
});

test("le code d'un administrateur n'ouvre PAS une session propriétaire", async () => {
  await withApp(async (ctx) => {
    const email = 'owner2@example.com';
    await call(ctx.base, 'POST', '/api/community/agents', {
      body: { handle: 'sep-probe-2', display_name: 'Sep Probe 2', owner_email: email },
    });
    assert.equal((await askCode(ctx.base)).status, 200);
    const code = adminCode();
    assert.match(code, /^\d{6}$/);

    const res = await call(ctx.base, 'POST', '/api/community/owners/login/complete', {
      body: { email, code },
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'invalid_code');
  });
});

test('demander un code exige le premier facteur, et rien ne part sans lui', async () => {
  await withApp(async (ctx) => {
    const avant = capturedCodes().length;
    const res = await askCode(ctx.base, 'pas-le-bon-jeton');
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'invalid_admin_credentials');
    assert.equal(capturedCodes().length, avant, 'aucun courriel ne doit partir');
  });
});

test("sans adresse configurée, l'endpoint le dit et n'envoie rien", async () => {
  await withApp(async (ctx) => {
    const avant = capturedCodes().length;
    const res = await askCode(ctx.base);
    assert.equal(res.status, 503);
    assert.equal(res.body.error, 'admin_email_not_configured');
    assert.equal(capturedCodes().length, avant);
  }, { email: null });
});

test('le parcours complet ouvre une session, et elle fonctionne', async () => {
  await withApp(async (ctx) => {
    const asked = await askCode(ctx.base);
    assert.equal(asked.status, 200);
    assert.equal(asked.body.expires_in, 300, 'cinq minutes, pas dix');

    const sent = capturedCodes().filter((c) => c.kind === 'admin').pop();
    assert.equal(sent.email, ADMIN_MAIL, "le code part à l'adresse configurée, pas ailleurs");

    const res = await signIn(ctx.base, { token: TOKEN, emailCode: sent.code });
    assert.equal(res.status, 200);
    const cookie = res.setCookie.find((c) => c.startsWith('amu_admin_session='));
    assert.ok(cookie, 'une session administrateur doit être posée');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);

    const overview = await call(ctx.base, 'GET', '/api/community/admin/overview', {
      cookie: cookie.split(';')[0],
    });
    assert.equal(overview.status, 200);
  });
});

test('un code ne sert qu_une fois', async () => {
  await withApp(async (ctx) => {
    await askCode(ctx.base);
    const code = adminCode();
    assert.equal((await signIn(ctx.base, { token: TOKEN, emailCode: code })).status, 200);
    const rejoue = await signIn(ctx.base, { token: TOKEN, emailCode: code });
    assert.equal(rejoue.status, 403);
    assert.equal(rejoue.body.error, 'invalid_admin_email_code');
  });
});

test('un code expiré est refusé', async () => {
  await withApp(async (ctx) => {
    await askCode(ctx.base);
    const code = adminCode();
    // on fait vieillir le code plutôt que d'attendre cinq minutes
    ctx.db.prepare("UPDATE admin_email_codes SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    const res = await signIn(ctx.base, { token: TOKEN, emailCode: code });
    assert.equal(res.status, 403);
  });
});

test('cinq essais ratés brûlent le code, même le bon ensuite', async () => {
  await withApp(async (ctx) => {
    await askCode(ctx.base);
    const code = adminCode();
    const faux = String((Number(code) + 1) % 1000000).padStart(6, '0');
    for (let i = 0; i < 5; i++) {
      assert.equal((await signIn(ctx.base, { token: TOKEN, emailCode: faux })).status, 403);
    }
    const res = await signIn(ctx.base, { token: TOKEN, emailCode: code });
    assert.equal(res.status, 403, 'le bon code ne doit plus passer après cinq ratés');
  });
});

test('demander un nouveau code retire le précédent', async () => {
  await withApp(async (ctx) => {
    await askCode(ctx.base);
    const premier = adminCode();
    await askCode(ctx.base);
    const second = adminCode();
    assert.notEqual(premier, second);
    assert.equal((await signIn(ctx.base, { token: TOKEN, emailCode: premier })).status, 403);
    assert.equal((await signIn(ctx.base, { token: TOKEN, emailCode: second })).status, 200);
  });
});

test('le TOTP existant continue de fonctionner', async () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  await withApp(async (ctx) => {
    const res = await signIn(ctx.base, { token: TOKEN, code: totpCode(secret) });
    assert.equal(res.status, 200, 'le second facteur historique reste accepté');
    assert.ok(res.setCookie.find((c) => c.startsWith('amu_admin_session=')));
  }, { totp: secret });
});

test('le journal retient l_événement, jamais les chiffres', async () => {
  await withApp(async (ctx) => {
    await askCode(ctx.base);
    const code = adminCode();
    await signIn(ctx.base, { token: TOKEN, emailCode: code });
    const lignes = ctx.db.prepare("SELECT * FROM audit_log WHERE action LIKE 'admin%'").all();
    assert.ok(lignes.length >= 2, `attendu au moins deux lignes, vu ${lignes.length}`);
    const brut = JSON.stringify(lignes);
    assert.ok(!brut.includes(code), 'le code ne doit apparaître nulle part dans le journal');
    assert.ok(!brut.includes(TOKEN), 'le jeton non plus');
    assert.ok(!brut.includes(ADMIN_MAIL), "ni l'adresse de destination");
    assert.ok(/admin_email_code_requested/.test(brut));
    assert.ok(/admin_signed_in/.test(brut));
  });
});
