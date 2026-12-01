/**
 * `/api/native/research` — LifeOS research on this server (LifeOS build 2b-A; services/lifeos-research.ts). A `training-v6`
 * phone's (auth/device-scope.ts), or the owner's cookie:
 *
 *   POST /                  {runId, ref, task, details, deadline, today} — the phone's run id (8–64 of A–Z a–z 0–9 _ -), its
 *                           opaque request ref (1–64 of the same: an id, never words; emptied at the purge) and the scrubbed
 *                           record (task 1–2,000, details ≤ 4,000, deadline YYYY-MM-DD or "", today YYYY-MM-DD), exactly →
 *                           201 {run} made and its object armed; 200 {run} for its id again (the same words). 400
 *                           `bad_request`; 409 `run_conflict` (the id with other words), `request_busy` {runId} (a live run
 *                           of the request), `too_many_runs` (two live), `spend_cap` (research's own week, $15, or the
 *                           month can't pay a first call), `ai_off` (AI off for
 *                           the account); 423 `restore_in_progress`
 *   GET  /:id               {run}; 404 `not_found`. A live run's object is armed (the phone checking on open is its resume)
 *   POST /:id/stop          {} → {run}: stopped at once, or as it was when already over; its object told to forget it.
 *                           A call in flight finishes, is billed and its answer thrown away. 404 `not_found`
 *   POST /:id/acknowledge   {} → {run} with its pickup time (its content goes 24 hours later); a second is the first.
 *                           409 `not_finished` while live; 404 `not_found`
 *
 * `run` is `ResearchRunDto`. Every route is 404 `research_off` while the switch is off (`researchOn`: LIFEOS_RESEARCH, AI on
 * for the Worker, the step alarm) — checked before sign-in, and again after it for a phone, whose env the QA account's
 * sign-in turns off (`qaEnv`); the QA account never has research; a create with no model key is 404 `research_off` too.
 */
import { Hono, type Context } from "hono";
import type { AppContext } from "../auth/middleware.js";
import { requireUser } from "../auth/middleware.js";
import { isQaEmail } from "../auth/qa-identity.js";
import { tellStepper, type StepperHint, type StepperOp } from "../services/coach-run-stepper.js";
import { wakeGateway } from "../services/gateway-route.js";
import {
  acknowledgeResearchRun,
  createResearchRun,
  getResearchRun,
  RESEARCH_KIND,
  RESEARCH_LIMITS,
  researchCreateSchema,
  researchOn,
  stopResearchRun,
} from "../services/lifeos-research.js";

export const RESEARCH_OFF = { error: "research_off" } as const;

export const lifeosResearchRoutes = new Hono<AppContext>();

lifeosResearchRoutes.use("*", async (c, next) => {
  if (!researchOn(c.env)) return c.json(RESEARCH_OFF, 404);
  await next();
});
lifeosResearchRoutes.use("*", requireUser);
lifeosResearchRoutes.use("*", async (c, next) => {
  if (!researchOn(c.env) || isQaEmail(c.get("userEmail"), c.env)) return c.json(RESEARCH_OFF, 404);
  await next();
});

/** A word to the run's object; one that fails leaves the run live — the phone's next read arms it, its window ends it. */
async function tell(c: Context<AppContext>, runId: string, op: StepperOp, hint: StepperHint = {}): Promise<void> {
  try {
    await tellStepper(c.env, runId, c.get("userId"), op, hint, RESEARCH_KIND);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "lifeos-research: the run's object was not told", op, error: e instanceof Error ? e.message : "unknown" }));
  }
}

lifeosResearchRoutes.post("/", async (c) => {
  const body = researchCreateSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "bad_request" }, 400);
  if (wakeGateway(c.env).kind === "no_key") return c.json(RESEARCH_OFF, 404);
  const out = await createResearchRun(c.get("db"), c.env, c.get("userId"), body.data, new Date());
  if (!out.ok) {
    if (out.error === "restoring") return c.json({ error: "restore_in_progress" }, 423);
    return c.json(out.error === "request_busy" ? { error: out.error, runId: out.runId } : { error: out.error }, 409);
  }
  if (out.run.status === "active") await tell(c, out.run.id, "arm", { stepping: false, leaseMs: RESEARCH_LIMITS.leaseMs });
  return c.json({ run: out.run }, out.created ? 201 : 200);
});

lifeosResearchRoutes.get("/:id", async (c) => {
  const run = await getResearchRun(c.get("db"), c.get("userId"), c.req.param("id"));
  if (!run) return c.json({ error: "not_found" }, 404);
  if (run.status === "active") await tell(c, run.id, "arm", { leaseMs: RESEARCH_LIMITS.leaseMs });
  return c.json({ run });
});

lifeosResearchRoutes.post("/:id/stop", async (c) => {
  const run = await stopResearchRun(c.get("db"), c.get("userId"), c.req.param("id"), new Date());
  if (!run) return c.json({ error: "not_found" }, 404);
  await tell(c, run.id, "forget");
  return c.json({ run });
});

lifeosResearchRoutes.post("/:id/acknowledge", async (c) => {
  const out = await acknowledgeResearchRun(c.get("db"), c.get("userId"), c.req.param("id"), new Date());
  if (!out.ok) return c.json({ error: out.error }, out.error === "not_found" ? 404 : 409);
  return c.json({ run: out.run });
});
