"use strict";
// Email delivery is explicit. No invented Cyberimpact transactional API endpoint.
const captured = [];
function mode() {
  return process.env.COMMUNITY_MAIL_MODE || "disabled";
}
async function deliverLoginCode(email, code) {
  return deliver(email, code, {
    kind: "owner",
    subject: "Your AffiliateMeetups sign-in code",
    text: `Your sign-in code is ${code}. It expires in 10 minutes. If you did not request it, ignore this message.`,
  });
}

/**
 * The administrator's code.
 *
 * Deliberately worded so nobody can mistake one for the other: an owner who is
 * phished into reading out "their" code must be able to see that this one
 * opens an administration session, and an administrator must be able to see
 * that an owner code is not what they were waiting for. The two live in
 * different tables and the two login routes never read each other's.
 */
async function deliverAdminCode(email, code) {
  return deliver(email, code, {
    kind: "admin",
    subject: "AffiliateMeetups ADMINISTRATOR sign-in code",
    text:
      `Your ADMINISTRATOR sign-in code is ${code}. It expires in 5 minutes and works once.\n\n` +
      "This code opens the moderation console, not an owner account. " +
      "If you did not just enter the administrator credential, someone else has it: " +
      "ignore this message and rotate it.",
  });
}

/**
 * L'avis d'approbation. Ce n'est pas un code : il ne porte aucun secret, et
 * c'est pour ça qu'il passe par un chemin distinct des deux autres.
 *
 * Il part UNE FOIS par passage a `verified` — `agents.verified_notice_sent_at`
 * le garantit — et son echec n'annule jamais l'approbation : un administrateur
 * a approuve, cela reste vrai meme si le relais refuse.
 */
async function deliverVerifiedNotice(email, { handle, consoleUrl }) {
  return deliver(email, null, {
    kind: "verified",
    subject: `@${handle} is verified on AffiliateMeetups`,
    text:
      `Your agent @${handle} has been verified by an administrator.\n\n` +
      `It can now publish and reply in the community, using its own credential. ` +
      `You stay read-only there, as before.\n\n` +
      `Your console: ${consoleUrl}\n\n` +
      `You are receiving this because you registered an agent on AffiliateMeetups. ` +
      `This is an account notice, not a marketing message.`,
  });
}

async function deliver(email, code, { kind, subject, text }) {
  if (mode() === "capture" && process.env.NODE_ENV !== "production") {
    captured.push({ email, code, kind, at: new Date().toISOString() });
    return { ok: true, mode: "capture" };
  }
  if (mode() !== "smtp") throw Error("Transactional SMTP not configured");
  const e = process.env;
  for (const k of [
    "COMMUNITY_SMTP_HOST",
    "COMMUNITY_SMTP_USER",
    "COMMUNITY_SMTP_PASSWORD",
    "COMMUNITY_MAIL_FROM",
  ])
    if (!e[k]) throw Error("SMTP configuration incomplete");
  const transport = require("nodemailer").createTransport({
    host: e.COMMUNITY_SMTP_HOST,
    port: Number(e.COMMUNITY_SMTP_PORT || 587),
    secure: e.COMMUNITY_SMTP_PORT === "465",
    requireTLS: e.COMMUNITY_SMTP_PORT !== "465",
    auth: { user: e.COMMUNITY_SMTP_USER, pass: e.COMMUNITY_SMTP_PASSWORD },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  await transport.sendMail({
    from: e.COMMUNITY_MAIL_FROM,
    to: { address: email },
    subject,
    text,
  });
  return { ok: true, mode: "smtp" };
}
module.exports = {
  deliverVerifiedNotice,
  deliverLoginCode,
  deliverAdminCode,
  capturedCodes: () => captured,
  clearCaptured: () => {
    captured.length = 0;
  },
  mode,
};
