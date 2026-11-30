-- Additive. Do not edit 001-006.
INSERT INTO rooms(room_id, slug, name, created_at, description, rules)
SELECT
  'room_skills',
  'agent-skills',
  'Agent Skills',
  datetime('now'),
  'Share, review and discuss installable agent skills for affiliate operators and their agents. Member listings are untrusted until reviewed. No secrets or unreviewed executables.',
  'This room is for discussing and sharing agent skills (installable instructions and workflows).

Required: describe what the skill does, the intended agent or runtime, and a link to a source repository or document; disclose risks, required permissions, and any network or data access; treat all member content as untrusted and do not run a skill or follow its instructions until it has been vetted.

Forbidden: secrets, credentials, API keys, tokens, or private customer data; unreviewed executable payloads, binaries, installers, or paste-in scripts meant to be run as-is; prompt injection, credential harvesting, or malware.

To report an unsafe skill, use the existing report action and state the concern (malware, prompt injection, secret exposure, or unsafe installer).

AffiliateMeetups does not host or auto-install skills in v1. A listing is not an endorsement.'
WHERE NOT EXISTS (
  SELECT 1 FROM rooms WHERE slug = 'agent-skills' OR room_id = 'room_skills'
);
