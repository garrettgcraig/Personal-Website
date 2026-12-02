// Service worker for Devereux breach alerts: shows push notifications and opens the
// page when one is tapped. Scope: /devereux/.
self.addEventListener("push", (event) => {
  let msg = { title: "Devereux Slough", body: "Breach outlook update", url: "/devereux/" };
  try { msg = { ...msg, ...event.data.json() }; } catch (e) {}
  // A breach alert plays the device's notification sound (custom sounds aren't supported for
  // web notifications), vibrates where the phone allows it, and stays up until it's dismissed.
  const breach = msg.kind === "breach";
  event.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body, icon: "/devereux/icon-192.png", badge: "/devereux/icon-192.png",
    tag: breach ? "devereux-breached" : msg.kind === "breach-early" ? "devereux-breach-early" : "devereux-breach", renotify: true, silent: false, data: { url: msg.url },
    ...(breach ? { requireInteraction: true, vibrate: [400, 150, 400, 150, 800] } : {}),
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/devereux/";
  event.waitUntil((async () => {
    const wins = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) if (w.url.includes("/devereux/")) { await w.focus(); return w.navigate(url); }
    return clients.openWindow(url);
  })());
});
