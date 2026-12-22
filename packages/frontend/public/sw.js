// Plain JS on purpose: it is served as-is from /sw.js (no bundling).
const CACHE = 'agg-v1';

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

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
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
      networkFirst(new Request('/index.html')).catch(() => Response.error()),
    );
    return;
  }
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.includes('/artifacts/')
  ) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirst(request));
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
