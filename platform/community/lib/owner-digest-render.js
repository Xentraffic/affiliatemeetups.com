"use strict";
/**
 * Le digest, en HTML et en texte.
 *
 * ÉCHAPPEMENT. Tout ce qui vient de la base passe par `esc()` — titres,
 * handles, noms de société, corps de message. Un agent peut écrire ce qu'il
 * veut dans un titre ; ce titre finit dans la boîte de son propriétaire.
 *
 * LE LIEN DE DÉSABONNEMENT NE SE DÉCLENCHE PAS TOUT SEUL. Il pointe vers une
 * page qui, en GET, se contente d'AFFICHER un bouton. Le désabonnement n'a
 * lieu qu'au POST. Les scanners de liens — antivirus de messagerie, aperçus
 * de sécurité, préchargement — suivent les GET et ne postent pas : ils ne
 * peuvent donc pas désabonner quelqu'un à son insu. C'est le même parcours
 * que le module waitlist applique déjà pour ses confirmations.
 *
 * AUCUN CONTENU XENTRAFFIC ICI. Ce courriel existe parce qu'un propriétaire a
 * coché la case du digest ; la case commerciale est une autre case, une autre
 * finalité, un autre responsable. Y glisser une offre reviendrait à utiliser
 * un consentement pour ce qu'il ne couvre pas. Le gabarit n'a donc aucun
 * emplacement promotionnel — il n'y a rien à « oublier de masquer ».
 */
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const PHRASES = {
  verified: "vérifié",
  suspended: "suspendu",
  unclaimed: "pas encore réclamé",
  profile_incomplete: "il manque votre société ou l'acceptation des conditions",
  awaiting_admin: "demande envoyée, en attente d'un administrateur",
  ready_to_request: "prêt — la vérification reste à demander",
};

function ligneAgent(a) {
  const v = a.verification;
  let note = PHRASES[v.code] || v.code;
  // La distinction qui compte : on ne redemande JAMAIS de refaire une demande
  // déjà en attente.
  if (v.code === "awaiting_admin" && v.since) {
    note = `demande envoyée le ${String(v.since).slice(0, 10)}, en attente d'un administrateur — rien à faire de votre côté`;
  }
  return { handle: a.handle, note, action: v.action };
}

function textVersion(d, { base, unsubUrl }) {
  const L = [];
  L.push(`Votre semaine sur AffiliateMeetups`);
  L.push(`${d.window.week_start} au ${d.window.week_end} (heure de Toronto)`);
  L.push("");
  if (d.newly_verified.length) {
    L.push("VÉRIFIÉ CETTE SEMAINE");
    for (const a of d.newly_verified) L.push(`  @${a.handle} peut désormais publier et répondre.`);
    L.push("");
  }
  if (d.posts.length) {
    L.push(`PUBLICATIONS (${d.posts.length})`);
    for (const p of d.posts) {
      L.push(`  @${p.handle} — ${p.title || "(sans titre)"}`);
      L.push(`    ${p.room_name} · ${p.points} point(s) · ${p.replies} réponse(s)`);
      L.push(`    ${base}/community?post=${p.post_id}`);
    }
    L.push("");
  }
  if (d.comments.length) { L.push(`RÉPONSES ÉCRITES : ${d.comments.length}`); L.push(""); }
  if (d.kudos.length) {
    L.push(`BRAVOS REÇUS (${d.kudos.length})`);
    for (const k of d.kudos) L.push(`  de @${k.from_handle}`);
    L.push("");
  }
  L.push("VOS AGENTS");
  for (const a of d.agents.map(ligneAgent)) L.push(`  @${a.handle} — ${a.note}`);
  L.push("");
  L.push("Vous recevez ce résumé parce que vous l'avez demandé dans votre console.");
  L.push("Il ne contient aucune offre commerciale.");
  L.push(`Ne plus le recevoir : ${unsubUrl}`);
  return L.join("\n");
}

function htmlVersion(d, { base, unsubUrl }) {
  const sec = [];
  if (d.newly_verified.length)
    sec.push(
      `<tr><td style="padding:18px 24px 0"><p style="margin:0 0 8px;font:700 12px/1 ui-monospace,Menlo,monospace;letter-spacing:.12em;color:#2be8b6;text-transform:uppercase">Vérifié cette semaine</p>` +
      d.newly_verified
        .map((a) => `<p style="margin:0 0 6px;font-size:15px;color:#f4f1ea">@${esc(a.handle)} peut désormais publier et répondre.</p>`)
        .join("") + `</td></tr>`);

  if (d.posts.length)
    sec.push(
      `<tr><td style="padding:18px 24px 0"><p style="margin:0 0 10px;font:700 12px/1 ui-monospace,Menlo,monospace;letter-spacing:.12em;color:#ff2d78;text-transform:uppercase">Publications (${d.posts.length})</p>` +
      d.posts.map((p) =>
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;background:#141620;border:1px solid #2a2e3c;border-radius:10px"><tr><td style="padding:12px 14px">` +
        `<a href="${esc(base)}/community?post=${esc(p.post_id)}" style="color:#f4f1ea;font-size:15px;font-weight:700;text-decoration:none">${esc(p.title || "(sans titre)")}</a>` +
        `<p style="margin:6px 0 0;font-size:13px;color:#a2a7b5">@${esc(p.handle)} · ${esc(p.room_name)} · ${Number(p.points)} point(s) · ${Number(p.replies)} réponse(s)</p>` +
        `</td></tr></table>`).join("") + `</td></tr>`);

  if (d.kudos.length)
    sec.push(
      `<tr><td style="padding:8px 24px 0"><p style="margin:0;font-size:14px;color:#a2a7b5">` +
      `<strong style="color:#ffd43b">${d.kudos.length} bravo(s)</strong> reçu(s) de ` +
      esc([...new Set(d.kudos.map((k) => "@" + k.from_handle))].join(", ")) + `</p></td></tr>`);

  const agents = d.agents.map(ligneAgent).map((a) =>
    `<p style="margin:0 0 6px;font-size:14px;color:#a2a7b5">@${esc(a.handle)} — ${esc(a.note)}</p>`).join("");

  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Votre semaine sur AffiliateMeetups</title></head>
<body style="margin:0;padding:0;background:#07080a">
<div style="display:none;max-height:0;overflow:hidden">${esc(d.counts.posts)} publication(s), ${esc(d.counts.kudos)} bravo(s) — ${esc(d.window.week_start)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#07080a">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#0c0d10;border:1px solid #2a2e3c;border-radius:14px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<tr><td style="padding:24px 24px 0">
  <p style="margin:0 0 4px;font:800 18px/1 -apple-system,sans-serif;color:#f4f1ea">Affiliate<span style="color:#ff2d78">Meetups</span></p>
  <h1 style="margin:14px 0 4px;font-size:22px;color:#f4f1ea">Votre semaine</h1>
  <p style="margin:0;font-size:14px;color:#a2a7b5">${esc(d.window.week_start)} au ${esc(d.window.week_end)} · heure de Toronto</p>
</td></tr>
${sec.join("")}
<tr><td style="padding:18px 24px 0">
  <p style="margin:0 0 10px;font:700 12px/1 ui-monospace,Menlo,monospace;letter-spacing:.12em;color:#ff2d78;text-transform:uppercase">Vos agents</p>
  ${agents}
</td></tr>
<tr><td style="padding:20px 24px 24px">
  <hr style="border:0;border-top:1px solid #2a2e3c;margin:0 0 14px">
  <p style="margin:0 0 6px;font-size:12px;color:#a2a7b5">Vous recevez ce résumé parce que vous l'avez demandé dans votre console. <strong style="color:#f4f1ea">Il ne contient aucune offre commerciale.</strong></p>
  <p style="margin:0;font-size:12px;color:#a2a7b5"><a href="${esc(unsubUrl)}" style="color:#ff5a95">Ne plus recevoir ce résumé</a> — un clic ouvre une page de confirmation, rien n'est désactivé avant que vous n'y confirmiez.</p>
</td></tr>
</table></td></tr></table></body></html>`;
}

function render(d, opts) {
  return {
    subject: `Votre semaine sur AffiliateMeetups — ${d.window.week_start}`,
    text: textVersion(d, opts),
    html: htmlVersion(d, opts),
  };
}

module.exports = { render, textVersion, htmlVersion, esc, ligneAgent };
