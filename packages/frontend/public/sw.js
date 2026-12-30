// Plain JS on purpose: it is served as-is from /sw.js (no bundling).
// A new name drops the old cache on activate.
const CACHE = 'agg-v2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== CACHE) {
          await caches.delete(key);
        }
      }
      await self.clients.claim();
    })(),
  );
});

// The cache is written in the background: one shared by every tab, it must never hold up a response (a stuck
// cache once stalled every request of every tab, before any reached the network).
function keep(event, request, response) {
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(
      caches
        .open(CACHE)
        .then((cache) => cache.put(request, copy))
        .catch(() => {}),
    );
  }
  return response;
}

// A cache that doesn't answer in time counts as empty.
const lookup = (request) =>
  Promise.race([
    caches.match(request, { cacheName: CACHE }).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);

async function networkFirst(event, request) {
  try {
    return keep(event, request, await fetch(request));
  } catch (error) {
    const cached = await lookup(request);
    if (cached) {
      return cached;
    }
    throw error;
  }
}

async function cacheFirst(event, request) {
  const cached = await lookup(request);
  return cached ?? keep(event, request, await fetch(request));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) {
    return;
  }
  // Live streams, auth redirects and the socket are never cached.
  if (
    url.pathname.endsWith('/events') ||
    url.pathname.startsWith('/api/auth/') ||
    url.pathname.startsWith('/ws/') ||
    // Widget frames: the backend's sandboxed page, never the SPA shell, never cached (their address expires).
    url.pathname.startsWith('/w/')
  ) {
    return;
  }
  // Opening an image or file link is a navigation too; it must reach the server, not the SPA shell.
  if (request.mode === 'navigate' && !url.pathname.startsWith('/api/')) {
    event.respondWith(
      networkFirst(event, new Request('/index.html')).catch(() =>
        Response.error(),
      ),
    );
    return;
  }
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.includes('/artifacts/')
  ) {
    event.respondWith(cacheFirst(event, request));
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirst(event, request));
  }
});

self.addEventListener('message', (event) => {
  // Sent on logout: cached transcripts must not outlive the session on a shared device.
  if (event.data === 'clear') {
    event.waitUntil(caches.delete(CACHE));
  }
});

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(
    (async () => {
      const tag = data.tag ?? 'pimux';
      // Every push must show a notification, or Chrome shows its own generic one under the Chrome
      // icon. When that session is already on screen, show it and take it away right after.
      await self.registration.showNotification(data.title ?? 'pimux', {
        body: data.body ?? '',
        tag,
        renotify: true,
        data: { url: data.url ?? '/' },
        icon: '/icon-192.png',
        badge: '/badge-96.png',
      });
      const windows = await self.clients.matchAll({ type: 'window' });
      const watching = windows.some(
        (c) =>
          c.visibilityState === 'visible' &&
          new URL(c.url).pathname === data.url,
      );
      if (watching) {
        for (const n of await self.registration.getNotifications({ tag })) {
          n.close();
        }
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url ?? '/';
  event.waitUntil(
    (async () => {
      for (const client of await self.clients.matchAll({ type: 'window' })) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) {
            await client.navigate(url);
          }
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
