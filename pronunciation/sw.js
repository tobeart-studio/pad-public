// The build replaces the revision with a digest covering the entire offline bundle.
const cacheName = "pad-pronunciation-" + new URL(self.registration.scope).pathname + "@1ddc96c8e137aa54a375";
const files = ["index.html", "practice.css", "practice.js", "round-store.js", "test-pack.js",
  "assess.js", "audio.js", "lesson.json", "lesson.bin", "model.bin", "tpe.wasm", "lexical.mjs", "lexical.sha256",
  ...["decoder.mjs", "soundswallower.web.wasm", "dict.txt", "feat_params.json", "noisedict.txt",
      "mdef", "means", "variances", "sendump", "transition_matrices"].map(file => "lexical/" + file)];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(files.map(file => new Request(new URL(file, self.registration.scope), {cache: "reload"})))));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const prefix = cacheName.slice(0, cacheName.lastIndexOf("@") + 1);
    for (const name of await caches.keys()) if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const scope = self.registration.scope;
  if (!url.href.startsWith(scope)) return;
  const path = url.pathname.slice(new URL(scope).pathname.length);
  const file = event.request.mode === "navigate" && (!path || path === "index.html") ? "index.html" : path;
  if (!files.includes(file)) return;
  event.respondWith(caches.open(cacheName).then(async cache =>
    (await cache.match(new URL(file, scope))) ?? fetch(event.request)));
});
