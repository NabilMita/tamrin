// Offline support for the web version (the Android and iPhone apps do not use this).
// - Every file of the app is kept on the phone, and the app is always opened from these kept files,
//   with or without internet. So it never changes version on its own.
// - When a newer version is on the site and there is internet, the page asks for it (by itself, or when the
//   person taps "Load it" if automatic updates are off). The new version is downloaded in full next to the old
//   one; the switch happens only once every file is there. If the download fails, nothing changes.
// - The page that is open keeps working after the switch: the files of the version before stay kept until
//   the app is next opened on the new version.
// - What the person entered (profiles, workouts, runs, food) is in the browser's local storage, which this
//   file never touches: updating only swaps the app's own files.
const OLD = 'tamrin-v2'; // the name used up to version 1.7: it becomes the first "current" set of files
const META = 'tamrin-meta'; // remembers which set of files is the current one
const NEXT = 'tamrin-next'; // a new version being downloaded

// Files read fresh on every update, because their name stays the same when their content changes.
const FRESH = /\/(index\.html|manifest\.webmanifest|precache\.json)?$/;

let current = null;
const activeName = async () => {
  if (current) return current;
  const r = await (await caches.open(META)).match('active');
  current = r ? await r.text() : OLD;
  return current;
};
const setActive = async (name, build) => {
  const meta = await caches.open(META);
  await meta.put('active', new Response(name));
  if (build) await meta.put('build', new Response(build));
  current = name;
};
const active = async () => caches.open(await activeName());

self.addEventListener('install', (e) => {
  self.skipWaiting();
  // the very first visit: keep the page at once
  e.waitUntil(
    active().then(async (c) => {
      if (!(await c.match('./', { ignoreVary: true }))) await c.addAll(['./', './index.html']).catch(() => {});
    }),
  );
});

self.addEventListener('activate', (e) => {
  // only a half-finished download is removed; the files in use are never removed here
  e.waitUntil(caches.delete(NEXT).then(() => self.clients.claim()));
});

// Some hosts answer with a "Vary" header; without ignoreVary a file that is kept would not be found again.
// The current set first; then any kept set (a page still open on the version before an update needs its files).
const inUse = async (req) => (await active()).match(req, { ignoreVary: true });
const hit = async (req) => (await inUse(req)) || caches.match(req, { ignoreVary: true });

const keep = async (req, res) => {
  if (res && res.status === 200) (await active()).put(req, res.clone());
  return res;
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const p = new URL(req.url).pathname;
  // only the app's own folder: map packs (nabilmita.github.io/tamrin-maps/, same site) are never kept here, they
  // are fetched and kept by lib/mappacks.js
  if (!p.startsWith(new URL(self.registration?.scope || './', location.href).pathname)) return;
  // the newest version number and the file list are always asked from the site
  if (/\/(version|precache)\.json$/.test(p)) return;
  // "Get Tamrin" (get/) and the privacy policy (privacy/) are pages of their own, not the app: always from the site,
  // else the app would open in their place once the app has been visited (2.0.2 bug). Offline: a kept copy, else the app.
  if (/\/(get|privacy)\/(index\.html)?$/.test(p)) {
    e.respondWith(fetch(req).catch(() => hit(req).then((found) => found || hit('./'))));
    return;
  }
  if (req.headers.get('range')) {
    e.respondWith(ranged(req));
    return;
  }
  if (req.mode === 'navigate' || /\/(index\.html)?$/.test(p)) {
    // the kept page first: the app opens the same way online and offline. The address may carry extra
    // text ("?from=chat"), so fall back to the plain page. Only a first visit goes to the network.
    // The page always comes from the current set (never from the set of an older version).
    // Which set is current is read again at each opening: when this file changes (2.1.0), the new worker starts while
    // the old one is still downloading the new version, and only the old one learns of the switch.
    if (req.mode === 'navigate') current = null;
    e.respondWith(
      inUse(req)
        .then((found) => found || inUse('./'))
        .then((found) => found || inUse('./index.html'))
        .then((found) => found || fetch(req).then((res) => keep(req, res)))
        .catch(() => hit('./')),
    );
    return;
  }
  e.respondWith(hit(req).then((found) => found || fetch(req).then((res) => keep(req, res))));
});

// A video player asks for a file in pieces ("bytes 0-1000"). iPhone refuses to play unless it gets exactly that piece,
// so cut it out of the kept file. If the file is not kept yet, let the network answer.
async function ranged(req) {
  const full = await hit(req.url);
  if (!full) return fetch(req);
  const buf = await full.arrayBuffer();
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || '');
  if (!m || (!m[1] && !m[2])) return new Response(buf, { status: 200, headers: full.headers });
  const size = buf.byteLength;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': full.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

// Runs `todo` four at a time. Returns how many succeeded.
async function inParallel(todo, one) {
  let ok = 0;
  const list = [...todo];
  const worker = async () => {
    while (list.length) {
      const item = list.pop();
      try {
        if (await one(item)) ok++;
      } catch {}
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return ok;
}

const fileList = async () => {
  const list = await (await fetch('./precache.json', { cache: 'no-store' })).json();
  return new Set(list.map((f) => new URL(f, self.registration.scope).href));
};

// After the first visit: keeps every file of the version in use. Files already kept are skipped.
// The file list is only used when it belongs to the version in use (a newer list on the site would mix two versions).
async function keepAll(build) {
  const cache = await active();
  const meta = await caches.open(META);
  const mine = await meta.match('build');
  const kept = mine ? await mine.text() : null;
  // the app was opened on the current set: the sets of older versions are no longer needed
  if (build && kept === build) {
    const now = await activeName();
    for (const k of await caches.keys()) if (k !== now && k !== META && k !== NEXT && k.startsWith('tamrin-')) await caches.delete(k);
  }
  const site = await (await fetch('./version.json', { cache: 'no-store' })).json().catch(() => null);
  if (site && build && site.build !== build) return { done: 0, total: 0, later: true };
  if (!mine && build) await meta.put('build', new Response(build));
  const wanted = await fileList();
  // files of an older version (kept before 1.8, when the page still updated by itself) are no longer needed
  if (site && build) {
    for (const req of await cache.keys()) {
      const p = new URL(req.url).pathname;
      if (!wanted.has(req.url) && !/\/(index\.html)?$/.test(p)) await cache.delete(req);
    }
  }
  const done = await inParallel(wanted, async (url) => {
    if (await cache.match(url, { ignoreVary: true })) return true;
    const res = await fetch(url, { cache: 'no-cache' });
    if (res.ok) await cache.put(url, res);
    return res.ok;
  });
  return { done, total: wanted.size };
}

// The person tapped "load the new version": download all of it next to the old one, then switch.
let updating = null;
async function update(say) {
  const site = await (await fetch('./version.json', { cache: 'no-store' })).json();
  const wanted = await fileList();
  for (const page of ['./', './index.html']) wanted.add(new URL(page, self.registration.scope).href);
  const old = await active();
  if ((await activeName()) === 'tamrin-' + site.build) return site; // already done (another tab)
  await caches.delete(NEXT);
  const next = await caches.open(NEXT);
  let n = 0;
  const done = await inParallel(wanted, async (url) => {
    // photos and videos keep their name and content from one version to the next: reuse them
    const kept = !FRESH.test(new URL(url).pathname) && (await old.match(url, { ignoreVary: true }));
    const res = kept || (await fetch(url, { cache: 'no-cache' }));
    if (!res.ok) return false;
    await next.put(url, res);
    say({ progress: { done: ++n, total: wanted.size } });
    return true;
  });
  if (done < wanted.size) {
    await caches.delete(NEXT);
    throw new Error('incomplete');
  }
  // every file is there: copy the set under a name of its own, make it current, then remove the old one
  const name = 'tamrin-' + site.build;
  const fresh = await caches.open(name);
  for (const req of await next.keys()) await fresh.put(req, await next.match(req));
  await setActive(name, site.build);
  await caches.delete(NEXT);
  // the set before stays until the app is next opened (see keepAll): a page still open may need its files
  return site;
}

self.addEventListener('message', (e) => {
  const d = e.data;
  const say = (msg) => e.source && e.source.postMessage(msg);
  if (d === 'keep-all' || (d && d.type === 'keep-all')) {
    e.waitUntil(
      keepAll(d && d.build)
        .then((r) => say({ kept: r }))
        .catch(() => {}),
    );
  } else if (d && d.type === 'skip-waiting') {
    self.skipWaiting();
  } else if (d && d.type === 'update') {
    updating = updating || update(say).finally(() => (updating = null));
    e.waitUntil(updating.then((site) => say({ updated: site.version }), () => say({ updateFailed: true })));
  }
});
