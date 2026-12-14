self.addEventListener("push", (event) => {
  const { title, body, path, tag } = event.data.json();
  event.waitUntil(self.registration.showNotification(body ? title : "Pivot", { body: body ?? title, tag, data: path }));
});

self.addEventListener("notificationclick", (event) => {
  const path = event.notification.data;
  event.notification.close();
  if (typeof path === "string" && path.startsWith("#/")) {
    event.waitUntil(self.clients.openWindow(new URL("/" + path, self.location.origin).href));
  }
});
