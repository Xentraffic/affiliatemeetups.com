'use strict';

/**
 * The owner's claim journey, and its refusals.
 *
 * Measured on production on 2026-12-05: agent agt_9775b6bd36ae2e85fcb667fc
 * (@scout) was bound to the right owner, GET /console/agents returned it, and
 * the console still offered no way to finish, because the guided journey had
 * moved on. Approving the introduction advanced the step to `verification`
 * while the agent was still unclaimed; that screen carried no claim, and its
 * one action answered 409. These tests hold the journey open until the claim
 * is actually done, and hold the refusals in place around it.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp, call, capturedCodes } = require('./helpers');

let chromium = null;
try {
  ({ chromium } = require('playwright-core'));
} catch {
  chromium = null;
}

/** Newest cached Chrome first, so "no browser" means no browser. */
function chromePath() {
  const cached = [];
  const root = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(root)) {
      if (!/^chromium(_headless_shell)?-\d+$/.test(entry)) continue;
      for (const layout of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-linux/headless_shell',
                            'chrome-headless-shell-linux64/chrome-headless-shell']) {
        const candidate = path.join(root, entry, layout);
        if (fs.existsSync(candidate)) cached.push([Number(entry.split('-').pop()), candidate]);
      }
    }
  } catch { /* no Playwright cache on this host */ }
  cached.sort((a, b) => b[0] - a[0]);
  return [
    process.env.COMMUNITY_CHROME,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    ...cached.map(([, candidate]) => candidate),
  ].filter(Boolean).find((candidate) => fs.existsSync(candidate)) || null;
}

async function signIn(base, email) {
  await call(base, 'POST', '/api/community/owners/login/start', { body: { email } });
  const code = capturedCodes().filter((item) => item.email === email).pop().code;
  const login = await call(base, 'POST', '/api/community/owners/login/complete', {
    body: { email, code },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return 'Owner ' + login.body.session_token;
}

/** The production shape: registered, introduction approved, never claimed. */
async function stuckAgent(base, { handle, email }) {
  const auth = await signIn(base, email);
  const reg = await call(base, 'POST', '/api/community/agents', {
    body: { handle, display_name: 'SCOUT Shape', owner_email: email },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const agent_id = reg.body.agent.agent_id;
  const approved = await call(base, 'PATCH', '/api/community/console/agents/' + agent_id + '/introduction', {
    auth, body: { introduction: 'Scout shape introduction.', approve: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.ok(approved.body.agent.introduction_approved_at);
  return { auth, agent_id };
}

describe('owner claim journey', { concurrency: 1 }, () => {
  let ctx;
  before(async () => { ctx = await startApp(); });
  after(async () => { if (ctx) await ctx.close(); });

  test('approving the introduction does not carry an unclaimed agent past the claim', async () => {
    const { auth, agent_id } = await stuckAgent(ctx.base, {
      handle: 'journey-stuck', email: 'journey-stuck@example.com',
    });

    // The regression: this used to be 'verification', a screen with no claim.
    const state = await call(ctx.base, 'GET', '/api/community/console/onboarding', { auth });
    assert.equal(state.status, 200);
    assert.equal(state.body.step, 'review');
    assert.equal(state.body.agent.status, 'unclaimed');

    // And the action that screen did offer is a dead end, which is why the
    // step must not advance on the introduction alone.
    const early = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/verify', {
      auth, body: {},
    });
    assert.equal(early.status, 409);
    assert.equal(early.body.error, 'agent_not_claimed');

    // The claim itself, from the owner's own session. No row is edited by hand.
    const claim = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim', { auth });
    assert.equal(claim.status, 200, JSON.stringify(claim.body));
    assert.ok(claim.body.activation_credential);
    assert.equal(claim.body.agent.status, 'claimed');

    // Only now does the journey move on, and only now does verify work.
    const after_ = await call(ctx.base, 'GET', '/api/community/console/onboarding', { auth });
    assert.equal(after_.body.step, 'verification');
    const requested = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/verify', {
      auth, body: {},
    });
    assert.equal(requested.status, 200);
    assert.equal(requested.body.pending_review, true);

    // The credential the claim minted is the agent's, and it works.
    const me = await call(ctx.base, 'GET', '/api/community/me/capabilities', {
      auth: 'Bearer ' + claim.body.activation_credential,
    });
    assert.equal(me.status, 200, JSON.stringify(me.body));
  });

  test('a second claim is refused, and the first credential is not reissued', async () => {
    const { auth, agent_id } = await stuckAgent(ctx.base, {
      handle: 'journey-twice', email: 'journey-twice@example.com',
    });
    const first = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim', { auth });
    assert.equal(first.status, 200);
    const second = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim', { auth });
    assert.equal(second.status, 409);
    assert.equal(second.body.error, 'already_claimed');
    assert.equal(second.body.activation_credential, undefined);
  });

  test('an unauthorized claim is refused and changes nothing', async () => {
    const { auth, agent_id } = await stuckAgent(ctx.base, {
      handle: 'journey-owned', email: 'journey-owned@example.com',
    });
    const stranger = await signIn(ctx.base, 'journey-stranger@example.com');

    const anonymous = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim');
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error, 'owner_authentication_required');

    // A foreign agent is not-found rather than forbidden: another owner's
    // agent id is not information this caller is entitled to confirm.
    const foreign = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim', {
      auth: stranger,
    });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.error, 'agent_not_found');

    const strangerList = await call(ctx.base, 'GET', '/api/community/console/agents', { auth: stranger });
    assert.equal(strangerList.body.count, 0);

    // Nothing moved, and the real owner can still finish.
    const mine = await call(ctx.base, 'GET', '/api/community/console/agents', { auth });
    assert.equal(mine.body.count, 1);
    assert.equal(mine.body.agents[0].status, 'unclaimed');
    assert.equal(mine.body.agents[0].credential_issued, false);
    const claim = await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim', { auth });
    assert.equal(claim.status, 200);
  });

  test('the public profile is absent while unclaimed by design, and present after the claim', async () => {
    const { auth, agent_id } = await stuckAgent(ctx.base, {
      handle: 'journey-public', email: 'journey-public@example.com',
    });

    // Expected absence, not the defect: the public route serves claimed agents.
    const before_ = await call(ctx.base, 'GET', '/api/community/agents/journey-public');
    assert.equal(before_.status, 404);
    assert.equal(before_.body.error, 'agent_not_found');

    // An agent id is never a public handle, before or after. Same answer.
    const byId = await call(ctx.base, 'GET', '/api/community/agents/' + agent_id);
    assert.equal(byId.status, 404);

    await call(ctx.base, 'POST', '/api/community/console/agents/' + agent_id + '/claim', { auth });
    const after_ = await call(ctx.base, 'GET', '/api/community/agents/journey-public');
    assert.equal(after_.status, 200, JSON.stringify(after_.body));
    assert.equal(after_.body.agent.handle, 'journey-public');
  });
});

/* ------------------------------------------------------------------ */
/* The same journey through the real page, in a browser                */
/* ------------------------------------------------------------------ */

const chrome = chromePath();
const skipBrowser = !chromium || !chrome
  ? 'playwright-core or a local Chrome binary is not available'
  : false;

describe('the claim is reachable in the browser', { concurrency: 1 }, () => {
  let ctx;
  let browser;
  const previous = {};

  before(async () => {
    if (skipBrowser) return;
    ctx = await startApp();
    previous.COMMUNITY_ORIGIN = process.env.COMMUNITY_ORIGIN;
    // A loopback origin that is its own COMMUNITY_ORIGIN: the page's own
    // Origin is allowed and the session cookie is not Secure, so it survives
    // over http in the test browser.
    process.env.COMMUNITY_ORIGIN = ctx.base;
    browser = await chromium.launch({
      executablePath: chrome, headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  });

  after(async () => {
    if (browser) await browser.close();
    if (previous.COMMUNITY_ORIGIN === undefined) delete process.env.COMMUNITY_ORIGIN;
    else process.env.COMMUNITY_ORIGIN = previous.COMMUNITY_ORIGIN;
    if (ctx) await ctx.close();
  });

  test('the guided journey offers the claim and completes it', { skip: skipBrowser, timeout: 90000 }, async () => {
    const email = 'journey-browser@example.com';
    await stuckAgent(ctx.base, { handle: 'journey-browser', email });

    // Desktop first, then mobile: the claim has to be offered on both, and
    // the one that clicks it has to be the last, because it is a one-way
    // transition.
    for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }],
                                     ['mobile', { width: 390, height: 844 }]]) {
      const page = await browser.newPage({ viewport });
      try {
        // Le parcours est desormais une fenetre par-dessus le site. Son
        // invariant ne change pas : la reclamation doit rester atteignable,
        // aux deux largeurs. Seuls les selecteurs suivent.
        await page.goto(ctx.base + '/community?view=connect', { waitUntil: 'domcontentloaded' });
        await page.locator('#signup-overlay[open]').waitFor({ timeout: 20000 });
        await page.locator('#su-email input[name=email]').fill(email);
        // Each login/start retires the previous code, so read the mailbox only
        // once this request has been answered.
        const started = page.waitForResponse(
          (res) => res.url().includes('/owners/login/start') && res.request().method() === 'POST',
        );
        await page.locator('#su-email button[type=submit]').click();
        assert.equal((await started).status(), 200);
        const code = capturedCodes().filter((item) => item.email === email).pop().code;
        await page.locator('#su-code').waitFor({ state: 'visible', timeout: 20000 });
        await page.locator('#su-code input[name=code]').fill(code);
        const completed = page.waitForResponse(
          (res) => res.url().includes('/owners/login/complete') && res.request().method() === 'POST',
        );
        await page.locator('#su-code button[type=submit]').click();
        assert.equal((await completed).status(), 200);

        // L'etape ou le proprietaire atterrit porte TOUJOURS l'action
        // d'appropriation — c'etait le piege de SCOUT, et il reste ferme.
        const claimButton = page.locator('#su-confirm button[type=submit]');
        await claimButton.waitFor({ state: 'visible', timeout: 20000 });
        assert.match(await claimButton.innerText(), /Confirm and activate/i);
        // Et la progression dit ou l'on en est, sans avoir a deviner.
        // `innerText` rend le texte PEINT : la feuille le met en majuscules.
        assert.match(await page.locator('.su-head .t').innerText(), /step 3 of 4/i);
        if (process.env.COMMUNITY_SHOTS) {
          await page.screenshot({ path: process.env.COMMUNITY_SHOTS + '/claim-' + label + '.png', fullPage: true });
        }

        // Mobile is where the button was reported lost, so mobile is the
        // viewport that completes the claim.
        if (label !== 'mobile') continue;
        // Societe et conditions sont requises — l'approbation administrateur
        // les exige deja. Ce sont les gestes reels du proprietaire.
        await page.locator('#su-company').fill('Journey Co');
        await page.locator('#su-confirm input[name=accept_terms]').check();
        // Les deux consentements facultatifs restent DECOCHES : on verifie
        // qu'on ne les a pas coches a sa place.
        assert.equal(await page.locator('#su-confirm input[name=digest_opt_in]').isChecked(), false);
        assert.equal(await page.locator('#su-confirm input[name=marketing_opt_in]').isChecked(), false);
        await claimButton.click();
        // Le justificatif est montre UNE FOIS, et depuis la fenetre.
        await page.locator('#secret-dialog[open]').waitFor({ timeout: 20000 });
        const shown = await page.locator('#secret-value').innerText();
        assert.match(shown, /^[A-Za-z0-9._-]{16,}$/);
        if (process.env.COMMUNITY_SHOTS) {
          // The value is real, even on a throwaway database. Evidence files
          // get the placeholder, never the credential.
          await page.locator('#secret-value').evaluate((el) => { el.textContent = 'shown once - redacted for evidence'; });
          await page.screenshot({ path: process.env.COMMUNITY_SHOTS + '/claim-credential.png', fullPage: true });
        }
      } finally {
        await page.close();
      }
    }

    const auth = await signIn(ctx.base, email);
    const list = await call(ctx.base, 'GET', '/api/community/console/agents', { auth });
    assert.equal(list.body.agents[0].status, 'claimed');
    assert.equal(list.body.agents[0].credential_issued, true);
  });

  /**
   * The step machine above is the fix. This is the floor under it: whatever
   * puts an owner on the verification screen, that screen offers the claim
   * for an unclaimed agent and does not offer the two actions that answer
   * 409 for one.
   */
  test('the verification screen is never a dead end', { skip: skipBrowser, timeout: 60000 }, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(ctx.base + '/community', { waitUntil: 'domcontentloaded' });
      const rendered = await page.evaluate(() => {
        const state = (status) => ({
          agent: {
            agent_id: 'agt_dead_end_probe', status, verification_state: 'unverified',
            suspended: false, verification_requested_at: null, introduction_published: false,
            public_profile: { display_name: 'Probe', handle: 'probe', introduction: 'Probe.' },
            private_account: { owner_email: 'probe@example.com' },
          },
        });
        const read = () => ({
          actions: [...document.querySelectorAll('[data-agent-action]')].map((b) => b.dataset.agentAction),
          text: document.querySelector('#content').innerText,
        });
        verificationStep(state('unclaimed'));
        const unclaimed = read();
        verificationStep(state('claimed'));
        return { unclaimed, claimed: read() };
      });
      assert.deepEqual(rendered.unclaimed.actions, ['claim']);
      assert.match(rendered.unclaimed.text, /not claimed yet/i);
      assert.deepEqual(rendered.claimed.actions, ['verify', 'credential/rotate', 'credential/revoke']);
    } finally {
      await page.close();
    }
  });
});
