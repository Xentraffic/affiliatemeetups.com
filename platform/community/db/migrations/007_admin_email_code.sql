-- A second factor for the administrator that does not depend on an
-- authenticator app being enrolled.
--
-- The existing TOTP stays exactly as it is. This table carries an ALTERNATIVE
-- second factor, e-mailed to one configured address, and the login route
-- accepts either. Nothing here removes or weakens the TOTP path.
--
-- It is a SEPARATE table from owner_login_codes on purpose, and the admin
-- login reads only this one. An owner's six digits and an administrator's six
-- digits must never be interchangeable: they authorise different things, and
-- an owner's mailbox is a much softer target than an administrator's.
--
-- Only the SHA-256 of the code is stored. The digits exist in one e-mail and
-- in memory for the few seconds it takes to send them.
CREATE TABLE IF NOT EXISTS admin_email_codes (
  code_hash   TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT
);

-- The sweep that burns everything older than its window, and the lookup the
-- login does on every attempt.
CREATE INDEX IF NOT EXISTS admin_email_codes_expiry ON admin_email_codes(expires_at);
