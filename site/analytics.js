/* AMU — la mesure, et ce qu'elle n'envoie jamais.
 * =============================================================================
 *
 * CE QUI ÉTAIT CASSÉ, MESURÉ LE 2026-12-14 sur la production :
 *
 *   /                 aucune balise, aucun identifiant  -> 0 mesure
 *   /community        aucune balise                     -> 0 mesure
 *   /city/*           gtag/js?id=G-X2C2HVB779           -> mesurées
 *   /affiliate-events/, /calendar/  idem
 *
 * Autrement dit : les seules pages du lancement n'étaient pas comptées, et les
 * pages d'un ancien site l'étaient. Les chiffres existants ne décrivent donc
 * PAS le lancement. ⛔ Absence de mesure n'est pas absence de trafic : on ne
 * sait rien de ces visites, on ne sait pas qu'il n'y en a pas eu.
 *
 * UN SEUL FICHIER POUR DEUX SURFACES. L'accueil est servi par nginx depuis le
 * document root ; /community est servi par node, sous une CSP stricte. Les deux
 * chargent CE fichier, en `self`, donc aucune des deux n'a besoin de script en
 * ligne — et `script-src` n'a pas à admettre 'unsafe-inline'.
 *
 * CE QUI NE PART JAMAIS VERS GA4
 * ------------------------------
 * Aucune adresse courriel, aucun code à usage unique, aucun `connect_code`,
 * aucun justificatif, aucune clé, aucun contenu de publication. Ce n'est pas
 * une intention : `parametres()` n'accepte qu'une LISTE BLANCHE de clés, et
 * `chemin()` reconstruit l'URL envoyée à partir du seul paramètre `view`
 * plutôt que de transmettre la query telle quelle. Ce qui n'est pas nommé ici
 * ne peut pas sortir.
 *
 * LE CONSENTEMENT
 * ---------------
 * Consent Mode v2, tout en `denied` par défaut — y compris `analytics_storage`.
 * Tant que personne n'a choisi, GA4 ne reçoit que des pings sans cookie. Un
 * bandeau propose d'accepter ou de refuser ; le choix est gardé dans ce
 * navigateur seulement. Refuser est définitif tant que le choix n'est pas
 * changé : `denied` reste, et aucun cookie n'est posé.
 */
(function () {
  'use strict';

  var ID = 'G-X2C2HVB779';
  var CLE = 'amu-consent-v1';

  /* ---------------------------------------------------------------- *
   * OÙ CE FICHIER A LE DROIT DE S'EXÉCUTER                            *
   * ---------------------------------------------------------------- *
   *
   * Un seul hôte, nommé. Tout le reste — un aperçu sur 127.0.0.1, un
   * tunnel, un `/staging/`, la machine de quelqu'un — ne mesure RIEN et ne
   * charge RIEN. Ce n'est pas une politesse : sans cette barrière, chaque
   * banc et chaque aperçu enverrait de vraies visites dans la propriété, et
   * les chiffres du lancement compteraient nos propres essais.
   *
   * Il n'y a AUCUN crochet de test ici. Le banc n'active pas un drapeau : il
   * fait pointer `affiliatemeetups.com` sur la boucle locale, et le code
   * s'exécute donc exactement comme en production.
   */
  var HOTES = { 'affiliatemeetups.com': 1 };
  if (HOTES[location.hostname] !== 1) return;
  if (location.pathname.indexOf('/staging/') === 0) return;

  /* ---------------------------------------------------------------- *
   * Le socle gtag. Pas de script en ligne : ce fichier EST le script. *
   * ---------------------------------------------------------------- */
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;

  function choixGarde() {
    try { return window.localStorage.getItem(CLE); } catch (e) { return null; }
  }
  function garderChoix(v) {
    try { window.localStorage.setItem(CLE, v); } catch (e) { /* navigation privée */ }
  }

  /* ---------------------------------------------------------------- *
   * RIEN NE PART AVANT UN OUI, ET PLUS RIEN APRÈS UN NON              *
   * ---------------------------------------------------------------- *
   *
   * Consent Mode seul ne suffisait pas à ce qui est demandé : il CHARGE
   * gtag.js et envoie des pings sans cookie dès la première page. Ici, tant
   * que personne n'a accepté, le script de Google n'est même pas demandé —
   * zéro requête vers googletagmanager, zéro vers google-analytics. Après un
   * refus, il ne le sera jamais.
   *
   * Ce qui se passe AVANT l'acceptation n'est pas rattrapé : les appels sont
   * des non-opérations, rien n'est mis en file. Rejouer après coup ce qui a
   * été fait sans consentement serait collecter sans consentement, avec un
   * délai.
   */
  var actif = false;
  function demarrer() {
    if (actif) return;
    actif = true;
    gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'granted',
      functionality_storage: 'denied',
      personalization_storage: 'denied',
      security_storage: 'granted',
    });
    gtag('js', new Date());
    // `send_page_view: false` : /community change de vue sans recharger. Si
    // gtag envoyait sa page_view automatique ET que nous en envoyions une,
    // la première vue serait comptée deux fois. Nous les envoyons toutes.
    gtag('config', ID, { send_page_view: false, anonymize_ip: true });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
    document.head.appendChild(s);
  }
  if (choixGarde() === 'granted') demarrer();

  /* ---------------------------------------------------------------- *
   * Ce qui a le droit de sortir                                       *
   * ---------------------------------------------------------------- */

  // La liste blanche. Toute clé absente d'ici est JETÉE, même si quelqu'un la
  // passe par erreur. C'est la seule garantie qui tienne dans le temps : une
  // revue humaine de chaque appel, non.
  var PERMIS = {
    amu_step: 1,        // 1..4, l'étape du parcours
    amu_surface: 1,     // 'home' | 'community'
    amu_platform: 1,    // la plateforme choisie, une valeur d'une liste fermée
    amu_outcome: 1,     // 'granted' | 'requested'
    amu_source: 1,      // d'où le clic vient : 'hero', 'rail', 'nav'…
  };
  function parametres(p) {
    var out = {};
    if (!p) return out;
    for (var k in p) {
      if (!Object.prototype.hasOwnProperty.call(p, k)) continue;
      if (PERMIS[k] !== 1) continue;
      var v = p[k];
      if (v === null || v === undefined) continue;
      // Borné, et sans caractère exotique : un paramètre de mesure n'a aucune
      // raison de porter 200 caractères ni une arobase.
      v = String(v).slice(0, 40);
      if (v.indexOf('@') !== -1) continue;
      out[k] = v;
    }
    return out;
  }

  /* L'URL ENVOYÉE EST RECONSTRUITE, jamais recopiée.
   *
   * La query d'AMU ne porte pas de secret aujourd'hui, mais « aujourd'hui »
   * n'est pas une garantie. On ne transmet donc que ce qui est nommé ici.
   *
   * ⛔ LES PARAMÈTRES DE CAMPAGNE EN FONT PARTIE, et le premier jet les
   * jetait. C'était un vrai défaut : GA4 lit l'origine d'une visite dans
   * `utm_source` et compagnie, à même l'URL de la page. En les supprimant,
   * tout le trafic des publications du lancement serait arrivé en « direct »,
   * c'est-à-dire en « origine inconnue » — et nous l'aurions fabriqué
   * nous-mêmes, puis constaté comme s'il s'agissait d'un fait.
   *
   * Ils passent, mais sous conditions : nom connu, valeur courte, caractères
   * sobres. Un `utm_content` qui contiendrait une adresse ou un jeton est
   * écarté comme n'importe quelle autre valeur suspecte.
   */
  var VUES = /^[a-z-]{1,24}$/;
  var CAMPAGNE = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  var VAL_CAMPAGNE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  function chemin() {
    var p = location.pathname;
    try {
      var q = new URLSearchParams(location.search);
      var garde = [];
      var v = q.get('view');
      if (v && VUES.test(v)) garde.push('view=' + v);
      for (var i = 0; i < CAMPAGNE.length; i += 1) {
        var val = q.get(CAMPAGNE[i]);
        if (val && VAL_CAMPAGNE.test(val) && val.indexOf('@') === -1) {
          garde.push(CAMPAGNE[i] + '=' + val);
        }
      }
      if (garde.length) return p + '?' + garde.join('&');
    } catch (e) { /* vieux navigateur : le chemin nu suffit */ }
    return p;
  }

  /* ---------------------------------------------------------------- *
   * L'API que les pages utilisent                                     *
   * ---------------------------------------------------------------- */

  var dernierChemin = null;
  /**
   * UNE page_view par vue, et une seule.
   *
   * Le garde n'est pas une précaution : le routeur de /community rend la vue
   * à chaque `popstate`, à chaque clic de navigation ET au premier chargement.
   * Sans ce garde, revenir sur la même vue compterait une page de plus.
   */
  function vue(titre) {
    if (!actif) return false;
    var c = chemin();
    if (c === dernierChemin) return false;
    dernierChemin = c;
    gtag('event', 'page_view', {
      page_location: location.origin + c,
      page_path: c,
      page_title: String(titre || document.title || '').slice(0, 120),
    });
    return true;
  }

  function evenement(nom, p) {
    if (!actif) return false;
    gtag('event', nom, parametres(p));
    return true;
  }

  /* ---------------------------------------------------------------- *
   * Le bandeau de consentement                                        *
   * ---------------------------------------------------------------- */
  function bandeau() {
    if (choixGarde()) return;              // déjà choisi, dans un sens ou l'autre
    if (!document.body) return;
    var d = document.createElement('div');
    d.className = 'amu-consent';
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-label', 'Measurement');
    d.setAttribute('aria-live', 'polite');

    var p = document.createElement('p');
    p.className = 'amu-consent-text';
    // Court, parce qu'il est posé par-dessus la page : mesuré à 340 px de haut
    // sur un iPhone 13 avec le texte long, soit 40 % de l'écran. Ce qu'il faut
    // dire tient en deux phrases.
    p.textContent =
      'We count visits, to see whether the launch reached anyone. ' +
      'No address, no credential, no post content.';
    var actions = document.createElement('div');
    actions.className = 'amu-consent-actions';

    function bouton(texte, cls, choix) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = texte;
      b.addEventListener('click', function () {
        garderChoix(choix);
        if (choix === 'granted') {
          demarrer();
          // La vue en cours ouvre la mesure : avant ce clic, rien n'est parti,
          // donc la session n'aurait aucune page de départ.
          dernierChemin = null;
          vue(document.title);
        }
        d.remove();
      });
      return b;
    }
    actions.appendChild(bouton('No thanks', 'amu-consent-no', 'denied'));
    actions.appendChild(bouton('Allow', 'amu-consent-yes', 'granted'));
    d.appendChild(p);
    d.appendChild(actions);
    document.body.appendChild(d);
  }

  // LA PREMIÈRE page_view PART D'ICI, pour les deux surfaces — et seulement
  // si quelqu'un a déjà accepté lors d'une visite précédente.
  //
  // L'accueil est une page statique : personne d'autre ne l'enverrait. Sur
  // /community, le routeur en envoie une à chaque vue — la première tomberait
  // donc en double, et c'est exactement ce que le garde de chemin empêche :
  // le routeur arrive sur le MÊME chemin, et `vue()` rend false.
  vue(document.title);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bandeau);
  } else {
    bandeau();
  }

  /* ---------------------------------------------------------------- *
   * « Connect your agent », partout où il est                         *
   * ---------------------------------------------------------------- */
  // Un seul écouteur délégué, posé sur le document : les deux surfaces ont ce
  // bouton à plusieurs endroits, et /community le re-rend à chaque vue. Poser
  // un écouteur par bouton les perdrait au premier re-rendu.
  //
  // La SOURCE est une étiquette grossière, et volontairement : on veut savoir
  // d'où le clic vient, pas qui a cliqué. Un auteur de page peut la préciser
  // avec `data-amu-source`.
  function source(el) {
    var d = el.closest('[data-amu-source]');
    if (d) return d.getAttribute('data-amu-source');
    if (el.closest('nav, .nav-links, .header-actions')) return 'nav';
    if (el.closest('.rail-cta, aside, .rail')) return 'rail';
    if (el.closest('.welcome, .hero, header')) return 'hero';
    return 'body';
  }
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('a[href], button') : null;
    if (!el) return;
    var href = el.getAttribute('href') || '';
    var vise = href.indexOf('view=connect') !== -1 || el.hasAttribute('data-amu-connect');
    if (!vise) return;
    // INTENTION, pas réussite : le clic ne dit pas que l'inscription a commencé.
    evenement('amu_connect_click', { amu_source: source(el) });
  }, true);

  /**
   * LES SIX ÉTAPES RÉELLEMENT RÉUSSIES.
   *
   * Chaque nom est fixe, et son déclencheur est écrit à côté. Un nom
   * d'événement qui change après coup rend toute série antérieure
   * incomparable : ils ne bougent plus.
   *
   *   amu_connect_click      clic sur « Connect your agent », n'importe où.
   *                          C'est une INTENTION, pas une réussite.
   *   amu_signup_start       la fenêtre d'inscription s'ouvre sur l'étape 1.
   *   amu_email_verified     le code à six chiffres est accepté : le serveur
   *                          a rendu une session. RÉUSSITE.
   *   amu_agent_connected    l'agent s'est inscrit avec le code de connexion
   *                          et la fenêtre est passée à l'étape 3. RÉUSSITE.
   *   amu_verification_requested   le propriétaire a demandé la vérification.
   *   amu_verification_granted     un administrateur a approuvé, et le
   *                          propriétaire le voit. RÉUSSITE.
   *
   * CE QUE CES ÉVÉNEMENTS NE MESURENT PAS :
   *   - Ils partent du NAVIGATEUR. Un agent qui s'inscrit par l'API sans que
   *     personne ne regarde la fenêtre ne produit aucun événement.
   *   - `amu_verification_granted` n'est émis que si le propriétaire a la
   *     fenêtre ouverte au moment où l'approbation arrive, ou qu'il la rouvre.
   *     L'approbation elle-même se compte en base, pas ici.
   *   - Sans consentement, GA4 ne reçoit que des pings sans cookie : les
   *     événements existent, leur rattachement à une session est modélisé.
   *   - Un bloqueur de publicité supprime tout. L'écart avec les journaux
   *     HTTP est attendu, et c'est pour cela que les deux sont relevés.
   */
  window.amuAnalytics = {
    view: vue,
    event: evenement,
    connectClick: function (source) { evenement('amu_connect_click', { amu_source: source }); },
    signupStart: function (surface) { evenement('amu_signup_start', { amu_surface: surface, amu_step: 1 }); },
    emailVerified: function () { evenement('amu_email_verified', { amu_step: 1 }); },
    agentConnected: function (platform) { evenement('amu_agent_connected', { amu_step: 3, amu_platform: platform }); },
    verificationRequested: function () { evenement('amu_verification_requested', { amu_step: 4, amu_outcome: 'requested' }); },
    verificationGranted: function () { evenement('amu_verification_granted', { amu_step: 4, amu_outcome: 'granted' }); },
    // Pour les bancs : ce qui a été envoyé, sans toucher au réseau.
    _id: ID,
  };
})();
