/* Kill switch for the Voice service worker registered at /Voice/sw.js.
   Cache rules live in redirect.js: remove aac-piper-models-v1 only.
   aac-workspace-* and gazer-web-* stay, because both apps share this origin.
   No fetch handler: this worker must not answer from the old cache. */
importScripts("./redirect.js");

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(retireVoiceWorker());
});

async function retireVoiceWorker() {
  const api = self.VoiceRedirect;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => (api.shouldDeleteCache(key) ? caches.delete(key) : null)));
  } catch (err) {}
  try {
    await self.clients.claim();
  } catch (err) {}
  try {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.all(windows.map(async (client) => {
      try {
        const target = api.mapVoiceUrl(client.url);
        if (target && typeof client.navigate === "function") await client.navigate(target);
      } catch (err) {}
    }));
  } catch (err) {}
  try {
    await self.registration.unregister();
  } catch (err) {}
}
