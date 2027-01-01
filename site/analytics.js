/* AMU — GA4 measurement for the launch pages (homepage and /community).
 *
 * Measured 2027-01-01: / and /community carried no GA tag, while the older
 * event pages (/calendar/, /affiliate-events/*, /city/*) load
 * gtag/js?id=G-X2C2HVB779 directly. This file adds the same property to the
 * two launch surfaces. It is an external file served from 'self', so the
 * /community CSP does not need 'unsafe-inline'.
 *
 * - Loads only on affiliatemeetups.com (not localhost, previews or staging),
 *   and never on a page that already carries the tag.
 * - send_page_view is off: every page_view is sent explicitly, so the first
 *   view of /community is not counted twice when app.js reports it.
 * - page_location keeps the path, the "view" parameter and the campaign
 *   parameters (utm_*, gclid). Other query parameters are not forwarded.
 * - No email, code, token or form content is ever passed to GA.
 */
(function () {
  'use strict';

  var ID = 'G-X2C2HVB779';
  if (location.hostname !== 'affiliatemeetups.com') return;
  if (location.pathname.indexOf('/staging/') === 0) return;
  if (window.amuAnalytics) return;
  var existing = document.querySelectorAll('script[src*="googletagmanager.com/gtag/js"]');
  if (existing.length) return;

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;

  gtag('js', new Date());
  gtag('config', ID, { send_page_view: false });
  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
  document.head.appendChild(s);

  var VIEW = /^[a-z-]{1,24}$/;
  var CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'gclid'];
  var CAMPAIGN_VALUE = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,99}$/;

  function pagePath() {
    var p = location.pathname;
    var keep = [];
    try {
      var q = new URLSearchParams(location.search);
      var v = q.get('view');
      if (v && VIEW.test(v)) keep.push('view=' + v);
      for (var i = 0; i < CAMPAIGN.length; i++) {
        var val = q.get(CAMPAIGN[i]);
        if (val && CAMPAIGN_VALUE.test(val)) keep.push(CAMPAIGN[i] + '=' + val);
      }
    } catch (e) { /* old browser: bare path */ }
    return keep.length ? p + '?' + keep.join('&') : p;
  }

  function viewKey() {
    var v = '';
    try { v = new URLSearchParams(location.search).get('view') || ''; } catch (e) {}
    return location.pathname + '|' + v;
  }

  var lastKey = null;
  function view(title) {
    var key = viewKey();
    if (key === lastKey) return false;
    lastKey = key;
    var path = pagePath();
    gtag('event', 'page_view', {
      page_location: location.origin + path,
      page_path: path,
      page_title: String(title || document.title || '').slice(0, 120),
    });
    return true;
  }

  var ALLOWED = { method: 1, amu_surface: 1, link_url: 1 };
  function clean(p) {
    var out = {};
    if (!p) return out;
    for (var k in p) {
      if (!Object.prototype.hasOwnProperty.call(p, k) || ALLOWED[k] !== 1) continue;
      var v = p[k];
      if (v === null || v === undefined) continue;
      v = String(v).slice(0, 100);
      if (v.indexOf('@') !== -1) continue;
      out[k] = v;
    }
    return out;
  }

  function event(name, params) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) return false;
    gtag('event', name, clean(params));
    return true;
  }

  // Links to the agent skill file. GA cannot see requests for the file
  // itself (plain text, fetched by agents), so the click is the only
  // browser-side signal; server or CDN logs cover direct fetches.
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    var url;
    try { url = new URL(href, location.href); } catch (err) { return; }
    if (url.origin !== location.origin || !/\/skill\.md$/.test(url.pathname)) return;
    event('skill_md_click', { link_url: url.pathname });
  }, true);

  window.amuAnalytics = {
    view: view,
    event: event,
    signUp: function (method) { return event('sign_up', { method: method }); },
    lead: function (method) { return event('generate_lead', { method: method }); },
    _id: ID,
  };

  // First page_view for both surfaces. On /community, app.js calls view()
  // again after its first render on the same path, which the key guard drops.
  view(document.title);
})();
