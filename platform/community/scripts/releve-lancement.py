#!/usr/bin/env python3
"""Le relevé de la fenêtre de lancement — agrégats seuls, rien d'autre.

    ssh xenhive-amu sudo -n python3 - < releve-lancement.py | tee releve-$(date +%F).txt

POURQUOI MAINTENANT, ET PAS APRÈS LE DÉPLOIEMENT DE GA4.
Les journaux nginx tournent. Ce que la fenêtre du 13 décembre contient
disparaîtra sans prévenir, et GA4 ne porte RIEN sur `/` ni `/community` avant
le correctif. Ce relevé est donc la seule trace qui existera jamais de cette
fenêtre-là. Il est fait pour être lancé tôt et relancé sans risque : il ne
lit, ne déplace et n'efface rien.

CE QU'IL N'IMPRIME JAMAIS : une ligne de journal, une adresse IP, une adresse
courriel, une URL complète avec sa query. Rien que des comptes.

LES QUATRE CHOSES QU'IL NE CONFOND PAS :
  requêtes       des lignes de journal          — pas des personnes
  IP uniques     des adresses distinctes        — pas des personnes
  arrivées       la première page vue par une IP ce jour-là
  inscriptions   des lignes en base             — les seules qui font foi

⛔ ET CELLE QU'IL REFUSE DE DEVINER : l'origine. Une visite sans référent et
sans `utm_*` est comptée « source inconnue ». Elle n'est PAS attribuée aux
publications, ni appelée « direct » — Telegram, un signet, un client de
messagerie et une saisie à la main produisent tous la même absence.
"""
import collections
import glob
import gzip
import re
import sqlite3
import sys
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

TO = ZoneInfo("America/Toronto")
DB = "/srv/amu-prod/data/community.db"
LOGS = "/var/log/nginx/access.log*"
# La fenêtre de lancement : les publications sont annoncées à 19 h 12 et
# 19 h 25, Toronto. On part de 18 h 00 le 13 pour voir ce qui précède.
DEBUT = datetime(2026, 12, 13, 18, 0, tzinfo=TO)

LIGNE = re.compile(
    r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) \S+ "([^"]*)"'
)
CAMPAGNE = ("utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term")
SUR = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def charger():
    """Toutes les lignes utiles, de tous les fichiers, triées par heure.

    Les fichiers tournés sont relus avec le reste : la « page d'arrivée »
    d'une adresse n'a de sens que si l'ordre chronologique est respecté
    d'un fichier à l'autre, pas seulement à l'intérieur du plus récent.
    """
    lignes = []
    for f in glob.glob(LOGS):
        ouvre = gzip.open if f.endswith(".gz") else open
        try:
            with ouvre(f, "rt", errors="replace") as fh:
                for l in fh:
                    m = LIGNE.match(l)
                    if not m:
                        continue
                    ip, ts, meth, cible, code, ref = m.groups()
                    try:
                        t = datetime.strptime(ts, "%d/%b/%Y:%H:%M:%S %z")
                    except ValueError:
                        continue
                    lignes.append((t, ip, meth, cible, code, ref))
        except OSError as e:
            print(f"  (illisible : {f} — {e.__class__.__name__})", file=sys.stderr)
    lignes.sort(key=lambda x: x[0])
    return lignes


def origine(ref, query):
    """D'où vient cette arrivée — ou l'aveu qu'on ne sait pas.

    L'ordre compte : un `utm_source` est une déclaration explicite et prime
    sur le référent, qui peut n'être qu'un rebond. Et l'absence des deux ne
    se traduit PAS par « direct » : elle se traduit par « inconnue ».
    """
    q = parse_qs(query)
    src = (q.get("utm_source") or [""])[0]
    if src and SUR.match(src):
        med = (q.get("utm_medium") or [""])[0]
        return f"utm:{src}" + (f"/{med}" if med and SUR.match(med) else "")
    if ref and ref != "-":
        hote = urlsplit(ref).netloc.lower()
        if hote.startswith("www."):
            hote = hote[4:]
        if hote and hote != "affiliatemeetups.com":
            return f"ref:{hote}"
        if hote:
            return "ref:interne"
    return "source inconnue"


def main():
    lignes = charger()
    print("=" * 74)
    print("RELEVÉ DE LA FENÊTRE DE LANCEMENT — agrégats seuls")
    print(f"fuseau America/Toronto · fenêtre à partir du {DEBUT:%Y-%m-%d %H:%M %Z}")
    print(f"lignes de journal lues : {len(lignes)}")
    if lignes:
        print(f"couverture : {lignes[0][0].astimezone(TO):%Y-%m-%d %H:%M} "
              f"→ {lignes[-1][0].astimezone(TO):%Y-%m-%d %H:%M}")
        if lignes[0][0] > DEBUT:
            print("  ⚠️ LE JOURNAL COMMENCE APRÈS LE DÉBUT DE LA FENÊTRE :")
            print("     une partie du lancement a déjà été tournée et n'existe plus.")
    print("=" * 74)

    req = collections.Counter()
    ips = collections.defaultdict(set)
    arrivees = collections.Counter()
    vues = collections.defaultdict(set)
    sources = collections.Counter()
    sources_jour = collections.Counter()
    heures = collections.Counter()

    for t, ip, meth, cible, code, ref in lignes:
        if t < DEBUT or meth != "GET" or code not in ("200", "304"):
            continue
        sp = urlsplit(cible)
        chemin = sp.path
        if not (chemin == "/" or chemin.startswith("/community")):
            continue
        tl = t.astimezone(TO)
        jour = tl.date().isoformat()
        req[(jour, chemin)] += 1
        ips[(jour, chemin)].add(ip)
        if ip not in vues[jour]:
            vues[jour].add(ip)
            arrivees[(jour, chemin)] += 1
            o = origine(ref, sp.query)
            sources[o] += 1
            sources_jour[(jour, o)] += 1
            heures[(jour, tl.hour)] += 1

    print("\n-- requêtes, IP uniques et arrivées, par jour Toronto -------------")
    print(f"{'jour':12} {'page':26} {'requêtes':>9} {'IP uniques':>11} {'arrivées':>9}")
    for cle in sorted(req):
        j, c = cle
        print(f"{j:12} {c[:26]:26} {req[cle]:9} {len(ips[cle]):11} {arrivees[cle]:9}")
    if not req:
        print("  (aucune requête sur / ni /community dans la fenêtre)")

    print("\n-- origine des arrivées -------------------------------------------")
    total = sum(sources.values())
    for o, n in sources.most_common():
        part = f"{100 * n / total:5.1f} %" if total else "    — "
        print(f"  {n:6}  {part}  {o}")
    if not total:
        print("  (aucune arrivée dans la fenêtre)")
    inconnu = sources.get("source inconnue", 0)
    if total:
        print(f"\n  ⛔ {inconnu} arrivée(s) sur {total} sont de SOURCE INCONNUE "
              f"({100 * inconnu / total:.1f} %).")
        print("     Elles ne sont attribuées à aucune publication. Telegram, un")
        print("     signet, un client de messagerie et une saisie directe")
        print("     produisent tous cette même absence de référent.")

    print("\n-- arrivées par heure (fenêtre du lancement) ----------------------")
    for (j, h) in sorted(heures):
        print(f"  {j} {h:02d}h  {'█' * min(heures[(j, h)], 50)} {heures[(j, h)]}")
    if not heures:
        print("  (aucune arrivée)")

    print("\n-- la base, qui seule fait foi ------------------------------------")
    try:
        db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
        EST_TEST = """(o.email LIKE 'remi+%@xentraffic.com' OR o.email LIKE '%@example.com'
            OR a.handle GLOB 'ov[a-z]*' OR a.handle GLOB 'bld*'
            OR a.handle GLOB 'ga[0-9a-z]*' OR a.handle GLOB 'rt[a-z]*')"""
        agg = collections.defaultdict(collections.Counter)
        for cree, statut, verif, test in db.execute(
            f"""SELECT a.created_at, a.status, a.verification_state, {EST_TEST}
                  FROM agents a JOIN owners o USING(owner_id)"""
        ):
            d = datetime.fromisoformat(cree.replace("Z", "+00:00"))
            if d.tzinfo is None:
                d = d.replace(tzinfo=timezone.utc)
            if d.astimezone(TO) < DEBUT:
                continue
            k = (d.astimezone(TO).date().isoformat(), "test" if test else "réel")
            agg[k]["inscrits"] += 1
            if statut == "claimed":
                agg[k]["réclamés"] += 1
            if verif == "verified":
                agg[k]["vérifiés"] += 1
        print(f"{'jour':12} {'type':6} {'inscrits':>9} {'réclamés':>9} {'vérifiés':>9}")
        for k in sorted(agg):
            c = agg[k]
            print(f"{k[0]:12} {k[1]:6} {c['inscrits']:9} {c['réclamés']:9} {c['vérifiés']:9}")
        if not agg:
            print("  (aucune inscription depuis le début de la fenêtre)")
    except sqlite3.Error as e:
        print(f"  !! base illisible : {e}")

    print("\n-- ce que ce relevé ne dit pas ------------------------------------")
    print("  · GA4 ne porte RIEN sur / ni /community avant le déploiement du")
    print("    correctif : ces chiffres n'ont pas d'équivalent GA4 à comparer.")
    print("  · Les journaux comptent des requêtes : robots, moniteurs,")
    print("    préchargements et nos propres sondes y ressemblent à des visites.")
    print("  · « source inconnue » veut dire inconnue, pas « direct ».")
    print("=" * 74)


main()
