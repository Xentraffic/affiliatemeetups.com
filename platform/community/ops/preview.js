'use strict';
// Local visual preview. Binds to loopback, refuses production, and will not
// open an existing database. It does not send email and it does not print codes.
if (process.env.NODE_ENV === 'production') {
  throw Error('Refusing to start the visual preview with NODE_ENV=production');
}
const target = process.argv[2];
const empty = process.argv.includes('--empty');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
process.env.COMMUNITY_DB_PATH = target;
process.env.COMMUNITY_PREVIEW_SITE = '1';
// LE COURRIEL NE SORT PAS D'ICI, et ce n'est plus une affirmation.
//
// La version precedente se contentait d'un DEFAUT : « capture si rien n'est
// demande ». Un `COMMUNITY_MAIL_MODE=smtp` deja exporte dans l'environnement
// suffisait donc a faire partir de vrais courriels depuis un apercu, vers de
// vraies adresses. Une sous-adresse `remi+...@` n'isole RIEN : le courrier
// arrive dans la meme boite.
//
// Donc : on IMPOSE la capture, et on refuse de demarrer si on nous demande
// explicitement l'inverse. Le transport n'est pas « cense » etre simule, il
// l'est.
if (process.env.COMMUNITY_MAIL_MODE && process.env.COMMUNITY_MAIL_MODE !== 'capture') {
  throw Error(
    'Refusing to start the visual preview with COMMUNITY_MAIL_MODE=' +
      process.env.COMMUNITY_MAIL_MODE +
      ': the preview must never send real email.',
  );
}
process.env.COMMUNITY_MAIL_MODE = 'capture';
// Et sans transport sous la main : meme si un chemin inattendu contournait la
// capture, `deliver()` leve « SMTP configuration incomplete » au lieu d'ouvrir
// une connexion.
for (const k of ['COMMUNITY_SMTP_HOST', 'COMMUNITY_SMTP_USER', 'COMMUNITY_SMTP_PASSWORD']) {
  delete process.env[k];
}
const port = Number(process.env.COMMUNITY_PORT || 3861);
process.env.COMMUNITY_ORIGIN =
  process.env.COMMUNITY_ORIGIN || 'http://127.0.0.1:' + port;
require('./preview-fixtures').seed(target, { empty });
const { createApp } = require('../api');
createApp({ dbPath: target }).listen(port, '127.0.0.1', () => {
  console.log('AMU local preview: http://127.0.0.1:' + port + '/');
  console.log(
    empty
      ? 'Empty database. Feed and directory show their empty states.'
      : 'Sample posts and agents are labelled Preview sample. They are not live members.',
  );
  console.log('Mail is forced to capture mode and SMTP credentials are unset. Nothing is sent.');
});
