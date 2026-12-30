// Trips was first tried at this address. This retires what it left on the device.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.registration.unregister().then(() => self.clients.matchAll({ type: "window" })).then((all) => Promise.all(all.map((c) => c.navigate("/").catch(() => {}))))));
