'use strict';

self.addEventListener('push', (event) => {
  const kind = event.data?.text();
  const body = kind === 'comment' ? '새 댓글이 달렸어요.' : '새 게시물이 올라왔어요.';
  event.waitUntil(self.registration.showNotification('가족스타그램', {
    body,
    icon: new URL('family-logo-192.png', self.registration.scope).href,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const app = self.registration.scope;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => client.url.startsWith(app));
    if (existing) await existing.focus();
    else await self.clients.openWindow(app);
  })());
});
