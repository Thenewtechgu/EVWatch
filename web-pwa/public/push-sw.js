/* eslint-disable no-undef */
// Custom Web Push Service Worker script imported by Workbox (vite-plugin-pwa)

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "BatterySafe", body: event.data.text() };
  }

  const title = payload.title || "BatterySafe Alert";
  const isFire = payload.status === 3;

  const options = {
    body: payload.body || "",
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag: payload.tag || "batterysafe-emergency",
    renotify: true,
    requireInteraction: Boolean(payload.requireInteraction ?? isFire),
    vibrate: isFire ? [300, 150, 300, 150, 500] : [200, 100, 200],
    data: {
      url: payload.url || "/",
      device_id: payload.device_id || null,
      status: payload.status || 2,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
