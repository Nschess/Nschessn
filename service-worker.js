// Bump this name whenever the shipped shell changes. Precache the small local
// chess rules and Stockfish runtime too, so a fresh install can start guest AI
// play before the player has opened a game online.
const CACHE_NAME = "nschess-shell-v192-offline-play-ai";
const APP_SHELL = [
  "./",
  "./index.html",
  "./offline.html",
  "./favicon.svg",
  "./assets/app.css?v=review-v220-release-readiness-ux",
  "./assets/auth-redirect-policy.js?v=review-v203-focus-fit-pieces",
  "./assets/app.js?v=play-multiplayer-truth-v241-release-readiness-ux",
  "./assets/vendor/chess.js-1.0.0.mjs",
  "./assets/stockfish/stockfish-nnue-16-single.js",
  "./assets/stockfish/stockfish-nnue-16-single.wasm",
  "./site.webmanifest",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith("nschess-") && key !== CACHE_NAME)
    .map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.includes("/api/")) return;

  const isPieceAsset = url.pathname.includes("/assets/pieces/");
  const isStoreAudioAsset = url.pathname.includes("/assets/audio/");
  const isReviewShellAsset = ["/index.html", "/assets/app.css", "/assets/app.js"].some((path) => url.pathname.endsWith(path));
  if (request.mode === "navigate" || isReviewShellAsset || isPieceAsset || isStoreAudioAsset) {
    event.respondWith(fetch(request)
      .then((response) => {
        const copy = response.clone();
        void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || (request.mode === "navigate" ? caches.match("./offline.html") : Response.error()))));
    return;
  }

  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)
    .then((response) => {
      if (!response || response.status !== 200 || response.type !== "basic") return response;
      const copy = response.clone();
      void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      return response;
    })));
});
