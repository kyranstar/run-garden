/**
 * `GET /api/wrapped?year=YYYY` — Run Garden Wrapped: the year looked back on (services/wrapped.ts). No year reads the
 * one in season (December: this year so far; January: last year), or out of season the last whole year. A year not
 * begun, or not a year, is refused (400 `bad_year`).
 *
 * Signed in. The app's own look back, not the coach's: it answers with the coach designer off too.
 */
import { Hono } from "hono";
import { todayInZone, wrappedWindowFor, wrappedWindowOn } from "@rg/domain";
import type { AppContext } from "../auth/middleware.js";
import { requireUser } from "../auth/middleware.js";
import { loadPreferences } from "../services/calendar-sync.js";
import { readWrapped } from "../services/wrapped.js";

export const wrappedRoutes = new Hono<AppContext>();
wrappedRoutes.use("*", requireUser);

wrappedRoutes.get("/", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const prefs = await loadPreferences(db, userId);
  const today = todayInZone(prefs.timezone);
  const asked = c.req.query("year");
  const window = asked
    ? /^\d{4}$/.test(asked)
      ? wrappedWindowFor(Number(asked), today)
      : null
    : (wrappedWindowOn(today) ?? wrappedWindowFor(Number(today.slice(0, 4)) - 1, today));
  if (!window) return c.json({ error: "bad_year" }, 400);
  return c.json(await readWrapped(db, userId, prefs.timezone, window));
});
