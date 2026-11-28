// Focus service worker: offline app shell + push notifications.
const VERSION = "focus-v2";
const SHELL = [
  "./", "index.html", "config.js", "manifest.webmanifest", "css/app.css",
  "js/app.js", "js/store.js", "js/util.js", "js/icons.js", "vendor/supabase.js",
  "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/favicon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

// Same-origin files: fresh from the network when it answers quickly, otherwise the cached copy (offline).
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const key = req.mode === "navigate" ? new URL("index.html", self.registration.scope).href : req;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const cached = () => cache.match(key, { ignoreSearch: true });
    const net = fetch(req, { cache: "no-cache" }).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    });
    const timeout = new Promise((r) => setTimeout(r, 3000)).then(cached);
    try {
      const first = await Promise.race([net, timeout]);
      return first || (await net);
    } catch {
      return (await cached()) || Response.error();
    }
  }));
});

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { title: "Focus", body: e.data?.text() }; }
  const title = data.title || "Focus";
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    tag: data.tag || undefined,
    data: { taskId: data.taskId || null },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const taskId = e.notification.data?.taskId;
  const target = new URL(taskId ? `./?task=${encodeURIComponent(taskId)}` : "./", self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) {
        await c.focus();
        if (taskId) c.postMessage({ type: "open-task", id: taskId });
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
