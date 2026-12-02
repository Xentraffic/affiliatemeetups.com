# Cutover to xenhive-amu — runbook, and what was done

**DONE on 2026-12-02.** AMU answers publicly from xenhive-amu
(159.203.143.195) on `cedd4e2`. The DNS change was applied at
2026-12-02T02:50:39Z; the evidence is in `CODEX/deliverables/amu/AMU_CUTOVER_2026-12-02.md`
and in `~/amu-home-redesign-20261125/CUTOVER-LOG.md`. What follows is the
procedure as executed, kept because the rollback still depends on it.

Steps, in the order they ran: s0 backup · s1 stage · s2 switch and attach pm2
to systemd · s3 GET/POST quota · s4 and s4login tests · `cron` · `open` ·
`verify-open` · DNS. One open item with a date on it: the renewal of
xenhive-main's certificate, §9.

**The original text follows, unedited.** Read it as the plan it was: where it
says nothing has been applied, or that a step waits for approval, that was true
when it was written on 1 December and is no longer true now. Steps s0 to s4,
`cron`, `open` and the DNS change have all run.

Target: **xenhive-amu, 159.203.143.195**. Single reference procedure — there is no second
runbook; revise this file rather than forking it.

Revision of 2026-12-01, against the reads taken on the host at 04:10 UTC. The earlier
revision assumed the target was still on `d8a4390` and planned a full first deploy. It is
not, and that plan is withdrawn: §7 lists what no longer applies so nobody runs it.

---

## 0. Observed state

| | Observed |
|---|---|
| Deployed, app | `/srv/amu-prod/current` → `/srv/amu-prod/releases/**84b69b8**`, git HEAD `84b69b8a937172d01f2fc1de6413f09c6606872e` |
| Deployed, docroot | `/var/www/amu-prod/current` → `/var/www/amu-prod/new-84b69b8` |
| `main` | `cedd4e2e8de92325117d5b7695d43384f4dda017` |
| Running app | `amu-prod-community`, pid under `PM2_HOME=/home/amu-prod/.pm2`, listening **127.0.0.1:3871**, health 200 |
| Staging | `amu-staging-community` on **127.0.0.1:3861**, own pm2 home, release `d8a4390` — **untouched by everything here** |
| systemd | `pm2-amu-prod` and `pm2-amu-staging`: **enabled, inactive**, while both daemons run — see §2 |
| Database | `/srv/amu-prod/data/community.db`, dir `0700 amu-prod`, backups in `/srv/amu-prod/data/backups` (`0700`) |
| Cron | `amu-prod` crontab **empty** — no production backup, no maintenance |
| Public access | `allow 50.21.23.142; allow 70.53.147.238; deny all;` in the vhost, plus `X-Robots-Tag: noindex` marked `PRE-CUTOVER ONLY` |
| Certificate | affiliatemeetups.com + www, valid to **2027-01-26**, served fingerprint identical to the file on disk |

`84b69b8` is the merge of PR #17: **the whole redesign is already live on the target.**

---

## 1. What is left to deliver

`84b69b8` is an ancestor of `cedd4e2`. The gap is PR #18 and nothing else:

```
2ba0660  AMU: hold each community hero scene for 10 seconds
287b83a  AMU: rotate the community hero through the three campaign scenes
```

```
 platform/community/public/app.js       | 121 ++++++++++++++++------
 platform/community/public/index.html   |  46 ++++++---
 platform/community/public/style.css    |  48 +++++++++
 platform/community/test/photos.test.js |  77 ++++++++++++++
 4 files changed, 261 insertions(+), 31 deletions(-)
```

Four consequences, all of them simplifications:

- **Nothing under `site/` changes**, so the docroot tree is byte-identical between the two
  commits. The two-part switch is not needed for this release; only the app tree moves.
- **`welcome.css` and `welcome.js` are unchanged**, so the stale-unversioned-asset hazard
  does not apply here. The cache-revalidation edit becomes hygiene, not a prerequisite
  (§7).
- **No migration**: nothing under `db/migrations/`. The database is not touched.
- **A restart is still required.** `lib/release.js` does
  `COMMUNITY_INDEX_HTML = fs.readFileSync(... 'index.html')` at module load, so the shell
  HTML is cached in memory at startup; `app.js` and `style.css` are read per request.

---

## 2. Next executable step — settle the pm2 attachment, before touching anything

Both units are `enabled` yet `inactive` while their daemons run. That is two different
situations needing opposite handling, and the cgroup of the running daemon separates them:

- **A — started outside systemd.** systemd never tracked it, `systemctl stop` would not
  stop it, and the next boot would resurrect a *second* daemon beside it.
- **B — systemd started it and lost the forked pid** (`Type=forking` with a `PIDFile` that
  no longer matches). Repairable without killing anything.

`enabled` means the next boot will start the unit, so reboot persistence is probably
already fine; what is unknown is whether today's process is the one systemd thinks it
owns. Read first:

```
/home/remi/amu-home-redesign-20261125/PM2-ATTACH-READ-xenhive-amu.sh
sha256  7cf746da18243797b5b7f22d2a70b4d1ab663cb111de0b3875c83ddfebc1c34c
```

It reports `is-enabled`/`is-active`, `MainPID`/`PIDFile`, what `systemd-cgls` accounts to
each unit, the cgroup each running God daemon actually sits in, pid files versus live
processes, and the staging health on **the right path** (§6). It starts nothing: `pm2
list` and `pm2 jlist` are never called, because with no daemon they start one.

---

## 3. Release switch, app-only — prepared, not applied

```bash
ssh root@159.203.143.195 'bash -s' <<'EOS'
set -euo pipefail
REL=cedd4e2
install -d -o amu-prod -g amu-prod -m 0755 /srv/amu-prod/releases/$REL
# from a bundle built with: git archive --format=tar --prefix=amu-cedd4e2/ cedd4e2
tar -xzf /tmp/amu-release-$REL.tgz -C /tmp
rsync -a --delete /tmp/amu-$REL/platform/ /srv/amu-prod/releases/$REL/platform/
rsync -a          /tmp/amu-$REL/site/     /srv/amu-prod/releases/$REL/site/
printf '%s\n' "$REL" > /srv/amu-prod/releases/$REL/.release
chown -R amu-prod:amu-prod /srv/amu-prod/releases/$REL
sudo -u amu-prod npm --prefix /srv/amu-prod/releases/$REL/platform/community ci --omit=dev

readlink -f /srv/amu-prod/current > /srv/amu-prod/PREVIOUS   # /srv/amu-prod/releases/84b69b8
ln -sfn /srv/amu-prod/releases/$REL /srv/amu-prod/.current.new
chown -h amu-prod:amu-prod /srv/amu-prod/.current.new
mv -T /srv/amu-prod/.current.new /srv/amu-prod/current
readlink -f /srv/amu-prod/current
EOS
```

The docroot symlink stays on `new-84b69b8`: its content is identical at `cedd4e2`, and
moving it would only create a release directory nobody needs.

Then the restart. **Delete and start, not restart**: the saved script path is pinned to
`/srv/amu-prod/releases/84b69b8/...`, so `pm2 restart` would keep executing the old
release through a symlink that has already moved. Starting through `current` ends that for
good.

The environment is in the pm2 dump (35 keys) and nowhere else, so it must be carried
across the delete. `pm2 save` writes the dump; the restart below re-supplies the same
environment from the live process rather than from a file that does not exist:

```bash
ssh root@159.203.143.195 'bash -s' <<'EOS'
set -euo pipefail
# Capture the live environment into a root-only file first — key names only on screen.
install -d -o amu-prod -g amu-prod -m 0750 /srv/amu-prod/shared
python3 - <<'PY'
import json, os
app = next(a for a in json.load(open('/home/amu-prod/.pm2/dump.pm2'))
           if a.get('name') == 'amu-prod-community')
env = {k: v for k, v in (app.get('env') or {}).items()
       if k.startswith('COMMUNITY_') or k == 'NODE_ENV'}
fd = os.open('/srv/amu-prod/shared/community.env', os.O_WRONLY|os.O_CREAT|os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as fh:
    for k in sorted(env): fh.write('%s=%s\n' % (k, env[k]))
print('captured', len(env), 'keys:', ', '.join(sorted(env)))
PY
chown amu-prod:amu-prod /srv/amu-prod/shared/community.env

sudo -u amu-prod PM2_HOME=/home/amu-prod/.pm2 bash -lc '
  set -a; . /srv/amu-prod/shared/community.env; set +a
  pm2 delete amu-prod-community || true
  pm2 start /srv/amu-prod/current/platform/community/api.js \
    --name amu-prod-community --cwd /srv/amu-prod/current/platform/community
  pm2 save
'
sleep 2
ss -ltnp "( sport = :3871 )"
ss -ltnp "( sport = :3861 )"      # staging must still be listening
curl -s -o /dev/null -w 'prod health %{http_code}\n' http://127.0.0.1:3871/api/community/health
EOS
```

Check `COMMUNITY_PORT=3871` and `COMMUNITY_ORIGIN=https://affiliatemeetups.com` in the
captured file on the host before the restart.

**Rollback**: point `current` back at the path in `/srv/amu-prod/PREVIOUS` and repeat the
delete/start. Seconds, and no DNS has moved.

---

## 4. nginx — the signup limit still catches the homepage's own reads · **APPROVAL**

Confirmed on the host, `/etc/nginx/sites-available/affiliatemeetups-prod:68`:

```nginx
location = /api/community/agents  { limit_req zone=amu_prod_signup burst=3 nodelay; ... }
```

An exact-match location matches on the path alone, so `GET /api/community/agents?limit=12`
— which the homepage issues on every load — spends a token from the 5 r/m signup bucket.
Reproduced with nginx 1.24.0 in a loopback sandbox using these zone definitions: the fifth
read inside a minute returns 503 and the agent rail silently falls back.

```diff
  # /etc/nginx/conf.d/amu-prod-limits.conf
+ map $request_method $amu_prod_write_key {
+     default "";                  # empty key: nginx does not account the request
+     POST    $binary_remote_addr;
+ }
  limit_req_zone $binary_remote_addr  zone=amu_prod_api:10m    rate=60r/m;
- limit_req_zone $binary_remote_addr  zone=amu_prod_signup:10m rate=5r/m;
+ limit_req_zone $amu_prod_write_key  zone=amu_prod_signup:10m rate=5r/m;

  # sites-available/affiliatemeetups-prod, lines 68 and 69
  location = /api/community/agents {
      limit_req zone=amu_prod_signup burst=3 nodelay;
+     limit_req zone=amu_prod_api    burst=30 nodelay;
```

Proven in the same sandbox: twelve reads all 200, POSTs still cut off after the burst, the
two buckets independent.

**The limit is not spoofable and not shared.** `snippets/amu-prod-app.conf` sets
`X-Forwarded-For $remote_addr` — assignment, not `$proxy_add_x_forwarded_for` — so a
client-supplied header is replaced, and the app's `trust proxy: loopback` then reads the
real address. The nginx zones key on `$binary_remote_addr` at the edge. Both sides see the
true client.

Apply with `nginx -t`, `systemctl reload nginx`, then prove the reload happened:
`systemctl show nginx -p ActiveEnterTimestamp` plus a real request. `nginx -t` only parses
the file on disk.

---

## 5. Production backup and maintenance · **APPROVAL**

`/srv/amu-prod/data/backups` exists and is `0700 amu-prod`, but the `amu-prod` crontab is
empty: nothing writes into it. Staging has both jobs; production has neither.

No env file is needed. `backup-db.sh` takes the database and the directory as arguments,
and `maintenance.js` reads only `COMMUNITY_DB_PATH`:

```bash
cat > /etc/cron.d/amu-prod <<'CRON'
# AMU production: nightly verified backup, then cache and session maintenance.
# An hour before staging's 04:17/04:42 so the two never overlap on one vCPU.
SHELL=/bin/bash
17 3 * * * amu-prod bash /srv/amu-prod/current/platform/community/ops/backup-db.sh "/srv/amu-prod/data/community.db" /srv/amu-prod/data/backups >> /srv/amu-prod/backup.log 2>&1
42 3 * * * amu-prod COMMUNITY_DB_PATH=/srv/amu-prod/data/community.db /usr/bin/node /srv/amu-prod/current/platform/community/ops/maintenance.js >> /srv/amu-prod/maintenance.log 2>&1
CRON
chmod 644 /etc/cron.d/amu-prod
install -o amu-prod -g amu-prod -m 0640 /dev/null /srv/amu-prod/backup.log
install -o amu-prod -g amu-prod -m 0640 /dev/null /srv/amu-prod/maintenance.log
```

Prove it once by hand rather than waiting for 03:17:

```bash
sudo -u amu-prod bash /srv/amu-prod/current/platform/community/ops/backup-db.sh \
  /srv/amu-prod/data/community.db /srv/amu-prod/data/backups && \
  ls -lt /srv/amu-prod/data/backups | head -3
```

`community.db` is mode 644 inside a `0700` directory, so it is not reachable by other
accounts today. Tightening it to 600 is worth doing with the cron change, but it is
hygiene, not an exposure.

---

## 6. Verification — from an allowlisted address, not from the host

The vhost allows **50.21.23.142** and **70.53.147.238** and denies everything else, so a
probe from the target's own loopback gets 403 on every path. **Identical 403 bodies for
`/` and `/community` prove nothing**: they are nginx's own error page, not the
application's answer. The 30 Nov reads showed exactly that, and the matching hashes there
are an artifact of the allowlist.

Run these **from the Mac** (its public address is in the allowlist):

```bash
T=159.203.143.195
R="--resolve affiliatemeetups.com:443:$T"
```

| # | Check | Expected |
|---|---|---|
| D1 | `curl -s $R https://affiliatemeetups.com/ \| grep -o '<title>[^<]*'` | `The Affiliate Agent Community` |
| D2 | `sha256sum` of `/` versus `/community` | **differ** — and both must be 200 first, or the check is meaningless |
| D3 | `curl -sI $R .../photos/amu-scene-studio-day-1120.webp` | `200`, `image/webp` |
| D4 | `curl -so /dev/null -w '%{http_code}' $R .../photos/hero-rome-hd.jpg` | `404`, accepted |
| D5 | `/api/community/rooms`, `/api/community/feed?limit=8` | JSON `"ok":true` |
| D6 | `curl -so /dev/null -w '%{http_code}' -X POST $R .../api/community/agents` | `400`/`403` from the app, never `503` |
| D7 | `/api/health` | the module's health JSON (the vhost maps it to `/api/community/health`) |
| D8 | `/api/members` → 401 · `/digest` → dated JSON · `/api/no-such-path` → `{"ok":false,"error":"not found"}` | the legacy proxies still reach xenhive-main, and the body shape says which service answered |
| D9 | **`/staging/api/community/health`** on 3861, and 3861 still listening | staging untouched. The earlier 404 came from probing `/api/community/health` without the `/staging` prefix — the app mounts under `COMMUNITY_BASE_PATH=/staging` |
| D10 | `cat /srv/amu-prod/current/.release` and `readlink -f` both `current` | app `cedd4e2`, docroot `new-84b69b8` (unchanged, identical content) |

The hero rotator is the visible point of this release: open the community page at 1440×900
and watch one full cycle — three scenes, ten seconds each.

---

## 7. Withdrawn — do not run

- **Anything keyed to `d8a4390`.** The target left it on 22 Nov; the app and docroot are
  both on `84b69b8`. Only `/srv/amu-staging` still runs `d8a4390`, and staging is out of
  scope.
- **The two-part atomic docroot switch**, for this release only: `site/` is unchanged
  between `84b69b8` and `cedd4e2`.
- **The `welcome.css` / `welcome.js` revalidation**, as a prerequisite. Still worth doing
  before a release that *does* change them; `location = /welcome.css { add_header
  Cache-Control "no-cache" always; try_files $uri =404; }` beats the regex block, proven in
  the sandbox.
- **Re-reading the certificates.** Done on 30 Nov: valid to 2027-01-26, served equals
  on-disk, key matches.
- **Re-auditing Host/SNI on the legacy proxy.** `amu-legacy-proxy.conf` sets
  `Host affiliatemeetups.com` explicitly, with TLS verification; that question is closed.

---

## 8. Open

1. **No credential to the target from the workstation.** Every command here is written for
   someone who has one; none has been run against the host.
2. **The pre-cutover allowlist and `X-Robots-Tag: noindex` must come off at cutover**, and
   that removal is the moment the site becomes public. It is a separate approval from the
   DNS change, and it should happen first so the surface can be verified wide open.
3. **DNS** — the two A records to `159.203.143.195`, after D1–D10 pass. Not covered here.
4. **The legacy backends stay on xenhive-main** behind the proxy routes; `/api/` is a
   webhook receiver, so if that proxy breaks after the DNS move, third-party POSTs are lost
   with no error anywhere. D8 is the check.


---

## 9. Après la bascule — le seul point ouvert

Le relais des routes historiques (`/api/members`, `/api/stats`,
`/api/leaderboard`, `/digest`, `/links`, `/saved`, fourre-tout `/api/`) part de
xenhive-amu vers `161.35.248.213` en TLS **avec vérification de certificat**.
Il dépend donc du certificat de xenhive-main pour `affiliatemeetups.com` :
`notAfter = 2027-01-26`, fenêtre de renouvellement ouverte le **2026-12-27**.

Depuis la bascule, une validation HTTP-01 pour ce nom n'arrive plus sur main.
Le vhost de la cible relaie `/.well-known/acme-challenge/` vers main ; le
mécanisme est en place mais **non prouvé** (une sonde sur un jeton inexistant
renvoie 301 des deux côtés).

Avant le 27 décembre : `sudo certbot renew --cert-name affiliatemeetups.com
--dry-run` sur xenhive-main. Si l'essai échoue, donner au relais un nom qui
reste sur main (`legacy.affiliatemeetups.com` → 161.35.248.213, certificat
propre) plutôt que de désactiver la vérification TLS.

Retour arrière DNS : remettre `@` et `www` sur `161.35.248.213`, effectif en
~5 minutes (TTL 300). L'ancien serveur tourne toujours, aucune base n'a été
déplacée ni restaurée, la Reserved IP n'a pas bougé.
