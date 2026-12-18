// Anonymous counts for the website pages (get/, privacy/): page views and the APK download, through GoatCounter
// (no cookies, no personal data). Same code as src/lib/sitecount.js (the web app); tests/sitecount.test.js keeps
// GOAT equal in both. While GOAT is empty, or off the real site (localhost, tests), nothing is sent.
(function () {
  var GOAT = 'tamrin-app'; // the GoatCounter site code, e.g. 'tamrin' for tamrin.goatcounter.com
  var HOST = 'nabilmita.github.io';
  var on = !!GOAT && location.hostname === HOST && !navigator.webdriver;
  function flag(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; }
  }
  // path: '/get' (a page) or 'apk-download' (an event); ok: called once GoatCounter answered
  function send(path, event, ok) {
    if (!on) return;
    // no-cors: the answer is not read; the promise fails only when the request never got there (offline)
    fetch('https://' + GOAT + '.goatcounter.com/count?p=' + encodeURIComponent(path) + '&t=' +
      encodeURIComponent(document.title) + (event ? '&e=true' : '&r=' + encodeURIComponent(document.referrer)) +
      '&rnd=' + Math.random().toString(36).slice(2), { mode: 'no-cors', keepalive: true, credentials: 'omit' })
      .then(function () { if (ok) ok(); }, function () {});
  }
  // once: counted a single time per browser (the "unique" numbers); the mark is set only after a success
  function once(path, key) {
    if (flag(key)) return;
    send(path, true, function () { flag(key, '1'); });
  }
  window.tamrinCount = { page: function (p) { send(p, false); }, event: function (p) { send(p, true); }, once: once };
})();
