import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@rg/ui";
import "@rg/ui/styles.css";
import { UPDATES, momentOf, shouldReload } from "./updates";

// Plain registration — deliberately not `virtual:pwa-register`, whose
// autoUpdate client force-reloads the page the moment a fresh worker
// activates, yanking it mid-interaction (2026-08 audit P1). Navigations are
// network-first (vite.config.ts), so the new build paints on the next
// normal reload; the refreshed worker just swaps in silently.
//
// An installed PWA resumed from the app switcher performs no navigation, so
// the browser never re-checks sw.js on its own — deploys silently never
// reached the user (2026-08-12 audit finding 5). Check on launch, hourly,
// and every time the app returns to the foreground.
//
// A new worker that takes over still left this page on the old bundle until
// iOS dropped the app from memory. It now reloads into the new build at a
// safe moment: right after the app comes into view, never mid-session or
// mid-typing (src/updates.ts). Otherwise it waits for the next return.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  // The very first install also fires controllerchange (clientsClaim): that
  // page already runs the newest bundle, so only a swap counts.
  let hadController = sw.controller !== null;
  let shownAt = Date.now();
  let pending = false;
  const tryReload = () => {
    if (pending && shouldReload(momentOf(document, window.location.pathname, Date.now(), shownAt))) {
      pending = false;
      window.location.reload();
    }
  };
  sw.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    pending = true;
    tryReload();
  });
  sw.register("/sw.js")
    .then((registration) => {
      const check = () => registration.update().catch(() => undefined);
      setInterval(() => {
        if (document.visibilityState === "visible") void check();
      }, UPDATES.CHECK_EVERY_MS);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        shownAt = Date.now();
        tryReload();
        void check();
      });
    })
    .catch(() => undefined); // registration is best-effort
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
