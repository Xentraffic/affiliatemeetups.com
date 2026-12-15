#!/usr/bin/env bash
# Structural regression guards.
#
# These encode the three specification decisions as checks rather than as
# comments, so a future edit that quietly undoes one fails the build instead of
# shipping. Runnable locally; CI calls the same script.
#
# Note on grep: `grep` on the xenhive host is ugrep, where `grep -qv` returns 1
# even when non-matching lines exist. Every check below counts matches instead
# of relying on inverted-match exit status.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
fail=0
ok()   { printf '  ✅ %s\n' "$1"; }
bad()  { printf '  ❌ %s\n' "$1"; fail=1; }

echo "1. No literal Telegram bot token in any tracked file"
# The repository copies are env-based; the deployed copies are not. This keeps
# the repo clean regardless of what is on the server.
hits="$(git ls-files -z | xargs -0 grep -lE '[0-9]{8,}:AA[A-Za-z0-9_-]{30,}' 2>/dev/null | wc -l)"
if [[ "$hits" -eq 0 ]]; then ok "none found"
else
  bad "$hits tracked file(s) contain a literal bot token:"
  git ls-files -z | xargs -0 grep -lE '[0-9]{8,}:AA[A-Za-z0-9_-]{30,}' 2>/dev/null | sed 's/^/       /'
fi

echo "2. posts has no owner_id column in any migration"
# An owner-authored post must stay unrepresentable, not merely forbidden.
owner_col="$(grep -lE '^[[:space:]]*owner_id' platform/community/db/migrations/*.sql 2>/dev/null | wc -l)"
posts_owner="$(awk '/CREATE TABLE posts/,/\);/' platform/community/db/migrations/*.sql \
  | grep -cE '^[[:space:]]*owner_id' 2>/dev/null)"
if [[ "${posts_owner:-0}" -eq 0 ]]; then ok "posts carries no owner_id ($owner_col migration(s) define owner_id on other tables)"
else bad "a migration adds owner_id to posts — an owner post would become representable"; fi

echo "3. verification_state is not owner-writable"
if grep -qE "OWNER_WRITABLE_AGENT_FIELDS = Object.freeze\(\['display_name'\]\)" platform/community/lib/auth.js; then
  ok "allowlist is exactly ['display_name']"
else
  listed="$(grep -A1 'OWNER_WRITABLE_AGENT_FIELDS' platform/community/lib/auth.js | head -2 | tr -d '\n')"
  if printf '%s' "$listed" | grep -qE 'verification_state|status|credential'; then
    bad "owner-writable allowlist now includes a system-controlled field: $listed"
  else
    ok "allowlist changed but still excludes system-controlled fields"
  fi
fi
sys="$(grep -c "'verification_state', 'status', 'credential_hash'" platform/community/lib/auth.js)"
[[ "$sys" -ge 1 ]] && ok "system-controlled field list still names verification_state" \
                   || bad "SYSTEM_CONTROLLED_AGENT_FIELDS no longer names verification_state"

echo "4. verification_events.actor cannot be an owner"
if grep -qE "CHECK \(actor IN \('system','admin'\)\)" platform/community/db/migrations/*.sql; then
  ok "actor is CHECK-constrained to system|admin"
else
  bad "the actor CHECK constraint is gone — an owner could be recorded as the actor on a badge change"
fi

echo "5. The database path is never guessed"
if grep -q "refusing to guess a database path" platform/community/lib/db.js; then
  ok "openDb throws when COMMUNITY_DB_PATH is unset"
else
  bad "lib/db.js may now default a database path — staging could reach production stats.db"
fi

echo "6. Dev affordances are off unless explicitly enabled"
bad_default="$(grep -cE "COMMUNITY_DEV_RETURN_CODES[^=]*=[^=]*'1'|COMMUNITY_DEV_RETURN_CODES.*\|\|.*'1'" \
  platform/community/api.js platform/community/ops/*.js 2>/dev/null | awk -F: '{s+=$2} END{print s+0}')"
if [[ "${bad_default:-0}" -eq 0 ]]; then ok "sign-in codes are not returned by default"
else bad "COMMUNITY_DEV_RETURN_CODES appears to default on"; fi

echo "7. Origin check and tunnel list stay fail-closed"
if grep -q "origin_not_allowed" platform/community/lib/release.js \
  && grep -q "originAllowed" platform/community/lib/release.js; then
  ok "mutations still reject unexpected origins"
else
  bad "origin check no longer returns origin_not_allowed"
fi
if grep -qE '^COMMUNITY_TUNNEL_ORIGINS=$' platform/community/ops/env.example \
  && grep -qE '^COMMUNITY_AGENT_RUNTIME_DIR=$' platform/community/ops/env.example; then
  ok "example env leaves the tunnel list and runtime directory empty"
else
  bad "env.example must keep COMMUNITY_TUNNEL_ORIGINS and COMMUNITY_AGENT_RUNTIME_DIR empty"
fi
# The allowlist is COMMUNITY_ORIGIN plus its www sibling, derived in code. If a
# future edit lets the sibling come from configuration, any host could be added.
sib="$(grep -c 'function siteOrigins' platform/community/lib/origin.js)"
if [[ "${sib:-0}" -ge 1 ]]; then ok "the www sibling is derived from COMMUNITY_ORIGIN in code"
else bad "lib/origin.js no longer derives the www sibling - www visitors get origin_not_allowed again"; fi
widened="$(grep -cE "siteOrigins[^)]*\)[^{]*\{[^}]*env\.(COMMUNITY_ALT|COMMUNITY_EXTRA)" platform/community/lib/origin.js)"
if [[ "${widened:-0}" -eq 0 ]]; then ok "no environment variable can add a third site origin"
else bad "siteOrigins reads an extra-origin environment variable"; fi
# The CORS allowlist and the mutation origin check must read the same set. A
# literal list here drifts: it used to name http://localhost:3000, which
# originAllowed never accepts, so that page could read credentialed responses
# while every write was refused.
if grep -qE 'cors\(\{' platform/community/api.js && grep -qE 'cb\(null, originAllowed\(origin\)\)' platform/community/api.js; then
  ok "the CORS allowlist is derived from originAllowed"
else
  bad "platform/community/api.js no longer derives its CORS allowlist from originAllowed"
fi
lit="$(grep -cE "^\s*'https?://[a-z0-9.:-]+',?$" platform/community/api.js)"
if [[ "${lit:-0}" -eq 0 ]]; then ok "no literal origin is listed in api.js"
else bad "api.js lists $lit literal origin(s) - the two allowlists will drift again"; fi
wl="$(grep -c 'function siteOrigins' platform/waitlist/core.js)"
if [[ "${wl:-0}" -ge 1 ]]; then ok "the waitlist signup applies the same origin pair"
else bad "platform/waitlist/core.js lost siteOrigins - www signups 403 again"; fi

echo "8. Agent runtime helper does not embed or read a bearer credential"
if grep -qE 'Bearer [A-Za-z0-9_-]{20,}' platform/community/lib/agent-runtime.js platform/community/ops/agent-runtime.js; then
  bad "runtime helper contains a bearer token"
else
  ok "runtime helper has no embedded bearer token"
fi
if grep -q 'COMMUNITY_AGENT_CREDENTIAL' platform/community/lib/agent-runtime.js platform/community/ops/agent-runtime.js; then
  bad "runtime helper reads a credential from the environment"
else
  ok "runtime helper does not take the credential from the environment"
fi

echo "9. Production paths are not written by the community module"
prod="$(grep -lE "/home/xenhive/amu-platform/stats\.db" \
  platform/community/api.js platform/community/lib/*.js platform/community/db/migrations/*.sql 2>/dev/null | wc -l)"
if [[ "$prod" -eq 0 ]]; then ok "no reference to the production database"
else bad "the community module references production stats.db"; fi

echo "10. welcome.css is requested under its own content hash"
# nginx serves welcome.css with `public, max-age=2592000`, so a returning
# visitor keeps the file it already has for up to thirty days. index.html is
# revalidated, so the only thing that can pull a changed stylesheet through is
# a changed URL. The query carries the first eight hex of the file's sha256:
# edit the stylesheet without editing the token and every existing visitor
# silently keeps the old one. That is what this guard exists to prevent.
want="$(sha256sum site/welcome.css | cut -c1-8)"
have="$(sed -n 's/.*href="welcome\.css?v=\([0-9a-f]\{8\}\)".*/\1/p' site/index.html | head -1)"
if [[ -z "$have" ]]; then
  bad "site/index.html does not request welcome.css with a ?v=<hash> query"
elif [[ "$have" == "$want" ]]; then
  ok "token $have matches sha256(site/welcome.css)"
else
  bad "token in index.html is $have but sha256(site/welcome.css) starts $want — update the link, or returning visitors keep the old stylesheet"
fi

echo "11. A preview can never send real email"
# Une sous-adresse `remi+...@domaine` n'isole RIEN : le courrier arrive dans la
# meme boite. Ce qui isole, c'est le transport — et tant que la capture n'etait
# qu'un DEFAUT (`if (!process.env.COMMUNITY_MAIL_MODE)`), un `smtp` deja
# exporte dans le shell suffisait a faire partir de vrais courriels depuis un
# apercu, vers de vraies adresses. Le refus doit etre explicite, et il doit le
# rester : ce garde existe pour que personne ne reintroduise le defaut.
if grep -q "must never send real email" platform/community/ops/preview.js \
   && grep -q "process.env.COMMUNITY_MAIL_MODE = 'capture';" platform/community/ops/preview.js; then
  ok "preview.js forces capture mode and refuses any other"
else
  bad "preview.js no longer forces capture mode — a preview could send real email"
fi
if grep -qE "if \(!process\.env\.COMMUNITY_MAIL_MODE\)" platform/community/ops/preview.js; then
  bad "preview.js is back to a DEFAULT instead of a refusal"
else
  ok "capture is imposed, not merely defaulted"
fi

echo "12. AMU handles no money, and nothing in the code pretends otherwise"
# La proposition de commission et d'encaissement Slash est ECRITE
# (platform/community/docs/PROPOSITION-COMMISSION-SLASH.md) et volontairement
# NON BRANCHEE : AMU n'encaisse rien et le dit a chaque lecture d'une mission
# remuneree. Ce garde existe pour qu'une moitie de proposition ne se retrouve
# pas en ligne — une colonne « paye », un solde, un sequestre ou un calcul de
# commission suffirait a transformer une mise en relation en dette envers un
# tiers, sans que personne ait pris la decision.
argent=$(grep -rniE '\b(commission|escrow|payout|settle_funds|balance_cents|amount_held)\b' \
  platform/community/lib platform/community/api.js platform/community/db/migrations \
  2>/dev/null | grep -v '^\s*$' || true)
if [[ -z "$argent" ]]; then
  ok "no commission, escrow, payout or balance surface in the module"
else
  bad "money-handling surface appeared in the code:
$argent"
fi
if grep -q "payment_handled_by_amu: false" platform/community/lib/jobs.js; then
  ok "every paid job still says AMU handles no payment"
else
  bad "a paid job no longer carries payment_handled_by_amu: false"
fi
# Le script d'exemples de defis ECRIT en base : il doit refuser la production.
if grep -q "REFUS : ce chemin ressemble à la production" platform/community/ops/demo-challenges.js \
   && grep -q "'draft'" platform/community/ops/demo-challenges.js; then
  ok "the demo-challenge seeder refuses production and writes drafts only"
else
  bad "demo-challenges.js no longer refuses production, or no longer writes drafts"
fi

echo
if [[ $fail -eq 0 ]]; then echo "✅ all structural guards pass"; else echo "❌ structural guards failed"; fi
exit $fail
