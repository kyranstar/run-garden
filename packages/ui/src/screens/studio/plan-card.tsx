/**
 * A WHOLE PLAN, IN THE CONVERSATION (§8 §5, stream W). When the coach builds, extends, firms up, winds down or retires
 * a plan, the turn shows ONE card: a whole plan is one intention, never a checklist.
 *
 *   10K build                                  ← the plan's name, or what changes ("Extend 10K build")
 *   4 weeks · 4 sessions to start · race Sun 14 Jun
 *   · Mon 18 May · New plan: 10K build · …     ← what it holds, the coach's own lines (at most 8, "and N more")
 *   [ Approve plan ]  [ Not now ]
 *
 *  - Approve plan approves it — its own op, never the suggestion's other cards' workouts or changes — and keeps asking
 *    while the server says some remains (a plan goes on a part at a time); meanwhile the card says so ("Adding to your
 *    plan…"). Done: "Added to your plan" and a link to Plan.
 *  - A plan already part added (the app closed half way) says so and offers to finish ("Finish adding"); it is never
 *    declined half made, so Not now goes.
 *  - Not now declines it (its own op). What came of it otherwise in one plain line: not added, replaced, its day passed.
 *  - An older turn's card that is closed: one line of what came of it, its lines one tap down.
 *
 * Its state is the suggestion's own read (`GET /api/coach/proposals/:id`, the `plans` part), shared with the other
 * cards under one query key. Every text the coach wrote is data: rendered as text.
 *
 * A PROGRAMME CHANGE (§8 §5) is the same card in its own words (`PROGRAMME_WORDS`): "Mobility: new days", its new
 * pattern, a line a setting and where its next sessions go; Approve and Not now, each its own op (`card.opId`: a
 * suggestion may change two programmes); "Moving your sessions…" while its sessions are placed a request at a time;
 * "Programme updated" when done. Its state is the read's `programmes` part, its own line by its op.
 *
 * ONE CARD, NEVER TWO (plans with a purpose §4.1): a plan change in the same suggestion as a whole plan rides on the plan's
 * card — its lines after the plan's, one Approve and one Not now deciding every op the card names (`card.opIds`), one
 * outcome (plan-change-card.ts `foldPlanChanges`). A plan change alone is its own card, as follows.
 *
 * A CHANGE TO A PLAN'S PURPOSE, BRIEF, ENDING OR PAUSE (plans with a purpose) is the same card too, its words and its line's
 * selection in plan-change-card.ts: the plan's name and what changes, its ending, a line a changed field; Approve and
 * Not now, its own op; "Plan updated" when done. Its state is the read's `planChanges` part.
 *
 * THE PINS (saved-posts import, Task 18) are the same card in theirs (`PINS_WORDS`): the coach's title, line and lines —
 * one a placement, one a saved move left out, each with its move's name in bold, once, then its text (the saves flow
 * redesigned, §3.5: `pinLines`) — Approve and Not now, its own op; "Programme's pool updated" when done,
 * with a line for each move it left (archived since, not pinned) and no link: nothing of it is on Plan. Its state is
 * the read's `pins` part, its own line by its op.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { moveHref } from "./screen.js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  type CoachConversationCardDto,
  type DesignApproveRequest,
  type DesignApproveResponse,
  type DesignCorrectionLineDto,
  type DesignPinsCardLineDto,
  type DesignPinsLineDto,
  type DesignPlanChangeLineDto,
  type DesignPlanLineDto,
  type DesignProgrammeLineDto,
} from "@rg/api-client";
import { followApproved } from "../../components/watch-catch-up.js";
import { CONVERSATION_QUERY } from "./coach-conversation-model.js";
import { readProposal } from "./coach-tolerance.js";
import { cardOpIds, foldPlanChanges, mergedPlanChanges, ownPlanChange, PLAN_CHANGE_WORDS } from "./plan-change-card.js";
import { decisionError, designProposalQuery } from "./proposal-card.js";
import { ReviewLines } from "./review-lines.js";
import { COACH_CURRENT_QUERY } from "./run-keeper.js";
import { useOneTap } from "./use-one-tap.js";

/** The most approves one tap asks: a plan of forty sessions takes a handful; past this, the card asks for another tap. */
export const PLAN_APPROVE_ROUNDS_MAX = 40;
export const PLAN_ADDED = "Added to your plan";
export const PLAN_ADDING = "Adding to your plan…";
export const PLAN_PART_ADDED = "Part of it is on your plan already.";
export const PLAN_COULDNT = "Couldn't reach the coach — try again.";
/** A plan another request is adding: Finish adding goes on from where it got to. */
export const PLAN_IN_FLIGHT = "It's being added right now — Finish adding takes it on from there.";
/** A plan's note (the plan checks' words, stored as they wrote them) with its first letter a capital. */
export const noteWords = (message: string): string => message.charAt(0).toUpperCase() + message.slice(1);
/** A plan change's op id (the worker's `PLAN_STRUCTURE_ID`): the card's own when its read hasn't said yet. */
export const PLAN_OP_ID = "plan";

/** What a card of this shape says, for a whole plan or a programme change. */
export interface PlanCardWords {
  /** Done: "✓ <done>" and a link to Plan. */
  done: string;
  /** While its approves run. */
  doing: string;
  /** Part of it applied (the app closed half way), offered to finish. */
  part: string;
  /** Another request is applying it. */
  inFlight: string;
  approve: string;
  finish: string;
  /** Asked past the most rounds one tap asks. */
  unfinished: string;
  declined: string;
  superseded: string;
  /** Refused, the server's words missing. */
  refused: string;
  /** Done: where to see it ("See it on Plan"); null when nothing of it is on a screen of its own. */
  link: { to: string; label: string } | null;
  /** R1.7 (m1): an approve found the card's dates read otherwise now, applied nothing and showed them anew; a plan change's. */
  refreshed?: string;
}

const SEE_PLAN = { to: "/plan", label: "See it on Plan" };

export const PLAN_WORDS: PlanCardWords = {
  done: PLAN_ADDED,
  doing: PLAN_ADDING,
  part: PLAN_PART_ADDED,
  inFlight: PLAN_IN_FLIGHT,
  approve: "Approve plan",
  finish: "Finish adding",
  unfinished: "Not all of it was added yet — tap again to finish.",
  declined: "Not added",
  superseded: "Replaced by a newer plan",
  refused: "It couldn't be added.",
  link: SEE_PLAN,
};

/** A programme change's words (§8 §5): its sessions are moved, as the settings sheet's own save says. */
export const PROGRAMME_WORDS: PlanCardWords = {
  done: "Updated the programme",
  doing: "Moving your sessions…",
  part: "Its settings are saved; some sessions are still to be moved.",
  inFlight: "It's being applied right now — Finish takes it on from there.",
  approve: "Approve",
  finish: "Finish",
  unfinished: "Not all of its sessions have been moved yet — tap again to finish.",
  declined: "Not changed",
  superseded: "Replaced by a newer change",
  refused: "It couldn't be changed.",
  link: SEE_PLAN,
};

/** The pins' words (saved-posts import, Task 18): one write, done at once — one an approve claimed and didn't finish (the
 * app closed) is finished by Approve; nothing of it is on Plan. A pin puts a move in the pool the programme plans from
 * (a core lift stays; other moves become eligible): it schedules nothing. */
export const PINS_WORDS: PlanCardWords = {
  done: "Updated the programme's pool",
  doing: "Updating your programme's pool…",
  part: "It was interrupted — Finish saves it.",
  inFlight: "It's being saved right now — Finish takes it on from there.",
  approve: "Approve",
  finish: "Finish",
  unfinished: "It isn't done yet — tap again.",
  declined: "Not changed",
  superseded: "Replaced by a newer suggestion",
  refused: "It couldn't be saved.",
  link: null,
};

/** A suggestion's corrections to imported data alone (import trail phase 3): the same card in their own words — approved
 * together, one atomic write each, done at once. */
export const CORRECTIONS_WORDS: PlanCardWords = {
  done: "Corrected",
  doing: "Correcting your saves…",
  part: "It was interrupted — Finish saves it.",
  inFlight: "It's being saved right now — Finish takes it on from there.",
  approve: "Approve",
  finish: "Finish",
  unfinished: "It isn't done yet — tap again.",
  declined: "Not changed",
  superseded: "Replaced by a newer suggestion",
  refused: "It couldn't be corrected.",
  link: null,
};

/** The coach's changes to the athlete's objectives (audit fixes, E6): approved together, each one atomic write, done at
 * once; the board one tap away. */
export const OBJECTIVES_WORDS: PlanCardWords = {
  done: "Updated your objectives",
  doing: "Updating your objectives…",
  part: "It was interrupted — Finish saves it.",
  inFlight: "It's being saved right now — Finish takes it on from there.",
  approve: "Approve",
  finish: "Finish",
  unfinished: "It isn't done yet — tap again.",
  declined: "Not changed",
  superseded: "Replaced by a newer suggestion",
  refused: "It couldn't be changed.",
  // The board is Growth's quests (app.tsx: /studio/objectives only redirects there).
  link: { to: "/growth", label: "See your objectives" },
};

/** An op of a card of corrections or objective changes, as its outcome reads. */
type OutcomeOnly = { outcome: { status: string; why?: string; lines?: string[] } | null };

/** A correction (or an objective change) still the athlete's to decide (none yet, refused, or claimed and not finished). */
const openCorrection = (c: OutcomeOnly): boolean => !c.outcome || c.outcome.status === "refused" || c.outcome.status === "applying";

/** The corrections' outcome, as one card's: all applied; one refused (its why); all declined; all replaced; else open.
 * An objective changes card's the same way (E6). */
function correctionsOutcome(cs: readonly OutcomeOnly[]): CardLine["outcome"] {
  if (cs.length === 0) return null;
  const st = cs.map((c) => c.outcome?.status ?? null);
  if (st.every((x) => x === "applied")) return { status: "applied" };
  const refused = cs.find((c) => c.outcome?.status === "refused");
  if (refused && !st.includes(null)) return { status: "refused", why: refused.outcome!.why ?? "" };
  if (st.every((x) => x === "declined")) return { status: "declined" };
  if (st.every((x) => x === "superseded" || x === "declined")) return { status: "superseded" };
  if (st.includes("applying")) return { status: "applying" };
  // Nothing left to decide (one done, another not changed or replaced): done, never an Approve of nothing (the
  // controller's fix pass, E22).
  if (!cs.some(openCorrection)) return st.includes("applied") ? { status: "applied" } : { status: "declined" };
  return null;
}

/** What the card reads of its op's line: a plan's, a programme change's or the moves in rotation's (whose lines name
 * their moves, and whose applied outcome has its lines: a move left). */
type CardLine = Pick<DesignPlanLineDto | DesignProgrammeLineDto | DesignPlanChangeLineDto | DesignPinsLineDto, "opId" | "issues"> & {
  lines: ReadonlyArray<string | DesignPinsCardLineDto>;
  outcome: { status: string; why?: string; lines?: string[] } | null;
};

/** A line as the card draws it: a move's name, in bold, once, then its text (the moves in rotation's, §3.5) — or its text. */
interface DrawnLine {
  name: string | null;
  moveId?: string;
  text: string;
}
const drawn = (l: string | DesignPinsCardLineDto): DrawnLine => (typeof l === "string" ? { name: null, text: l } : { name: l.name ?? null, ...(l.moveId ? { moveId: l.moveId } : {}), text: l.text });

/** One drawn line: every text the coach or a post wrote is data, rendered as text. */
function lineItem(l: DrawnLine, i: number) {
  return (
    <li key={i}>
      {l.name ? <strong>{l.moveId ? <Link to={moveHref(l.moveId, "")}>{l.name}</Link> : l.name}</strong> : null}
      {l.name ? " " : null}
      {l.text}
    </li>
  );
}

/** Approve the plan's own ops (`opIds`, never `{}`: the suggestion may hold other cards' workouts and changes) until
 * nothing remains: every answer, in order. A write that met another (409 `proposal_changed`) is read again and asked once
 * more; one being applied elsewhere (409 `in_flight`) ends it, as an answer that names it. Past PLAN_APPROVE_ROUNDS_MAX:
 * "approve_unfinished". */
export async function approvePlanUntilDone(
  approve: (body: DesignApproveRequest) => Promise<DesignApproveResponse>,
  reread: () => Promise<unknown>,
  opIds: readonly string[],
  rounds = PLAN_APPROVE_ROUNDS_MAX,
): Promise<DesignApproveResponse[]> {
  const answers: DesignApproveResponse[] = [];
  let body: DesignApproveRequest = { opIds: [...opIds] };
  let retried = 0;
  for (let i = 0; i < rounds; i++) {
    let res: DesignApproveResponse;
    try {
      res = await approve(body);
    } catch (e) {
      const error = e instanceof ApiError && e.status === 409 ? (e.body as { error?: unknown; opIds?: unknown; status?: unknown } | null) : null;
      if (error?.error === "proposal_changed" && retried < 2) {
        retried += 1;
        await reread();
        continue;
      }
      if (error?.error === "in_flight" && Array.isArray(error.opIds)) {
        const status = typeof error.status === "string" ? (error.status as DesignApproveResponse["status"]) : "pending";
        answers.push({ ok: true, status, applied: [], changed: [], refused: [], settled: [], remaining: [], inFlight: error.opIds.filter((x): x is string => typeof x === "string") });
        return answers;
      }
      throw e;
    }
    answers.push(res);
    if (res.remaining.length === 0) return answers;
    body = { opIds: res.remaining };
  }
  throw new Error("approve_unfinished");
}

/** What came of a plan (or a programme change, in its words), in one line — or null while it is the athlete's to decide. */
export function planOutcomeLine(status: string, plan: CardLine | null, w: PlanCardWords = PLAN_WORDS): string | null {
  const o = plan?.outcome ?? null;
  if (o?.status === "applied" || status === "approved") return w.done;
  if (o?.status === "refused") return o.why || w.refused;
  if (o?.status === "declined" || status === "declined") return w.declined;
  if (o?.status === "superseded" || status === "superseded") return w.superseded;
  if (status === "expired") return "Its day is past";
  if (status === "pending" || status === "partially_approved") return null;
  return status.replace(/[_-]+/g, " ").trim() || null;
}

type PlanCardInput = Pick<CoachConversationCardDto, "proposalId" | "title" | "summary" | "status" | "lines"> &
  Partial<Pick<CoachConversationCardDto, "kind" | "opId" | "opIds" | "pinLines" | "count">>;

export function PlanCard({ card, closed = false }: { card: PlanCardInput; closed?: boolean }) {
  const qc = useQueryClient();
  const headingId = useId();
  const linesId = useId();
  const oneTap = useOneTap();
  const read = useQuery({ queryKey: designProposalQuery(card.proposalId), queryFn: () => readProposal(card.proposalId), retry: false });
  const programme = card.kind === "programme";
  const planChange = card.kind === "plan_change";
  const pins = card.kind === "pins";
  // A suggestion's corrections to imported data (import trail phase 3): beside the pins card, approved with it; alone,
  // a card of their own.
  const fixesOnly = card.kind === "corrections";
  const corrections = pins || fixesOnly ? (read.data?.corrections ?? []) : [];
  // The coach's changes to the athlete's objectives (audit fixes, E6): a card of their own, each before → after.
  const goalsOnly = card.kind === "objectives";
  const goals = goalsOnly ? (read.data?.objectives ?? []) : [];
  const w = programme ? PROGRAMME_WORDS : planChange ? PLAN_CHANGE_WORDS : pins ? PINS_WORDS : fixesOnly ? CORRECTIONS_WORDS : goalsOnly ? OBJECTIVES_WORDS : PLAN_WORDS;
  // A programme change's line is its own op's (a suggestion may change two programmes) — a plan change's and the moves in
  // rotation's too; a plan's, the suggestion's one.
  const own = <T extends { opId: string }>(xs: readonly T[] | undefined): T | null => xs?.find((g) => g.opId === card.opId) ?? (card.opId ? null : (xs?.[0] ?? null));
  const fixesLine: CardLine | null =
    fixesOnly && corrections.length > 0 ? { opId: corrections[0]!.opId, issues: [], lines: corrections.map((c) => c.line), outcome: correctionsOutcome(corrections) } : null;
  const goalsLine: CardLine | null = goalsOnly && goals.length > 0 ? { opId: goals[0]!.opId, issues: [], lines: goals.map((g) => g.line), outcome: correctionsOutcome(goals) } : null;
  const plan: CardLine | null = programme
    ? own(read.data?.programmes)
    : planChange
      ? ownPlanChange(read.data?.planChanges, card.opId)
      : pins
        ? own(read.data?.pins)
        : fixesOnly
          ? fixesLine
          : goalsOnly
            ? goalsLine
            : // A plan's card may carry plan changes beside it (one card, never two): their lines and outcome fold into its own.
              foldPlanChanges(read.data?.plans?.[0] ?? null, mergedPlanChanges(read.data?.planChanges, card.opIds), PLAN_ADDED);
  /** The card's own op — a plan's, every op riding it; the moves in rotation's, the corrections that ride it — what its
   * buttons approve and decline, nothing else of the suggestion. */
  const openFixes = corrections.filter(openCorrection).map((c) => c.opId);
  const opIds = fixesOnly ? openFixes : goalsOnly ? goals.filter(openCorrection).map((g) => g.opId) : [...cardOpIds(card, plan?.opId ?? card.opId ?? PLAN_OP_ID), ...(pins ? openFixes : [])];
  const status = read.data?.status ?? card.status;
  const reread = () => qc.invalidateQueries({ queryKey: designProposalQuery(card.proposalId) });
  const after = async () => {
    await reread();
    // The saves too: a pins card closing ends its batch's fit either way — approved, it is fitted in; declined, Fit them
    // in comes back (the saves flow redesigned §12.1).
    // And the library (the controller's fix pass, E18): a pin, an unpin or a correction changes the Studio's moves.
    // And the objectives (audit fixes, E6 review): an approved change shows on the board, Growth and the coach's opening.
    for (const key of ["plan", "plan-week", "today", "coach-state", "coach-plans", "garden", "saves", "library", "objectives", "growth"]) void qc.invalidateQueries({ queryKey: [key] });
    void qc.invalidateQueries({ queryKey: COACH_CURRENT_QUERY });
    void qc.invalidateQueries({ queryKey: CONVERSATION_QUERY });
  };
  const [busyLine, setBusyLine] = useState<string | null>(null);
  const approve = useMutation({
    networkMode: "always",
    mutationFn: () => approvePlanUntilDone((body) => api.coachDesignApprove(card.proposalId, body), reread, opIds),
    onSuccess: (answers) => {
      // R1.7 (m1): the card's dates were worked out again and nothing was applied: say so, and the card asks once more.
      const refreshed = w.refreshed && answers.some((a) => (a.refreshed ?? []).some((r) => opIds.includes(r.opId)));
      setBusyLine(refreshed ? w.refreshed! : answers.some((a) => (a.inFlight ?? []).length > 0) ? w.inFlight : null);
      // The watch follows what it changed (the watch mirrors the plan §3.3; M1).
      followApproved(answers, () => qc.fetchQuery({ queryKey: ["today"], queryFn: api.today, staleTime: 0 }));
    },
    onSettled: after,
  });
  const decline = useMutation({
    networkMode: "always",
    mutationFn: () => api.coachDesignDecline(card.proposalId, { opIds }),
    onSettled: after,
  });
  // Once decided, the focus goes to what came of it (the buttons it was pressed on are gone).
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const [toOutcome, setToOutcome] = useState(false);
  useEffect(() => {
    if (!toOutcome) return;
    // Disarmed after every request that settles (review-3): with no outcome to show (met in flight), nothing takes the
    // focus later, when one does.
    outcomeRef.current?.focus();
    setToOutcome(false);
  });
  const [open, setOpen] = useState(false);

  const outcome = planOutcomeLine(status, plan, w);
  const started = plan?.outcome?.status === "applying";
  const decidable = outcome === null && (status === "pending" || status === "partially_approved");
  // The card's own lines — the moves in rotation's as drawn, each with its move's name — else the suggestion's read. A plan
  // change's read first (R1.7, m1): an approve may have worked its dates out again, and the read has them as they are now.
  const lines: DrawnLine[] =
    planChange && plan?.lines && plan.lines.length > 0
      ? plan.lines.map(drawn)
      : card.pinLines && card.pinLines.length > 0
        ? card.pinLines
        : card.lines && card.lines.length > 0
          ? card.lines.map(drawn)
          : (plan?.lines ?? []).map(drawn);
  // The coach's review (import trail phase 3, §3.3): lines that say in or out, with their evidence — drawn grouped, each
  // one tap from its evidence; a card stored before draws as it always did.
  const reviewLines: DesignPinsCardLineDto[] = pins
    ? ((plan?.lines?.some((l) => typeof l !== "string" && l.decision) ? (plan.lines as DesignPinsCardLineDto[]) : null) ??
      (card.pinLines ?? []).map((l) => ({ ...l, name: l.name ?? undefined })) as DesignPinsCardLineDto[])
    : [];
  const reviewed = fixesOnly || reviewLines.some((l) => !!l.decision) || corrections.length > 0;
  const ownPins = pins ? read.data?.pins?.find((g) => g.opId === plan?.opId) : undefined;
  const why = pins ? ((ownPins?.why ?? "").trim() || null) : null;
  // The count beneath the coach's headline (audit fixes, E4), in the card's own words: "5 in · 1 left out".
  const count = pins ? ((ownPins?.count ?? card.count ?? "").trim() || null) : null;
  /** What the approve left (the moves in rotation's: a move archived since, an unpin of one not in rotation). */
  const left = plan?.outcome?.status === "applied" ? (plan.outcome.lines ?? []) : [];
  const working = approve.isPending;

  if (closed) {
    return (
      <div className="coach-card-closed">
        <p className="coach-card-closed-line">
          {/* A review card's closed line names its count, not its two-sentence headline (E4): scannable. */}
          {[card.title, count ?? (card.summary.trim() || null)].filter(Boolean).join(" · ")} — {outcome ?? (started ? (programme ? "Part applied" : "Part added") : "Open")}{" "}
          <button type="button" className="linklike tap-pad" aria-expanded={open} aria-controls={linesId} onClick={() => setOpen((v) => !v)}>
            {open ? "Hide" : "Show"}
          </button>
        </p>
        {/* A decided review keeps its review one tap down (audit fixes, E3): In / Left out, the chips, the names that
            open the trail, Challenge — read-only; a card stored before keeps its plain lines. */}
        {reviewed ? (
          <div id={linesId} className="coach-review-closed" hidden={!open}>
            {open ? (
              <ReviewLines lines={fixesOnly ? [] : reviewLines.length > 0 ? reviewLines : lines.map((l) => ({ ...l, name: l.name ?? undefined }))} corrections={corrections} why={why} />
            ) : null}
          </div>
        ) : (
          <ul id={linesId} className="coach-plan-lines" hidden={!open}>
            {lines.map(lineItem)}
          </ul>
        )}
      </div>
    );
  }

  return (
    <section className="coach-changes coach-plan" aria-labelledby={headingId}>
      <h3 id={headingId} className="coach-changes-title">
        {card.title}
      </h3>
      {card.summary ? <p className={count ? "coach-changes-summary coach-changes-headline" : "coach-changes-summary"}>{card.summary}</p> : null}
      {count ? <p className="coach-changes-count">{count}</p> : null}
      {goalsOnly && goals.length > 0 ? (
        <ul className="coach-plan-lines coach-objective-changes">
          {goals.map((g) => (
            <li key={g.opId} className="coach-objective-change">
              <p className="coach-objective-line">
                {g.outcome?.status === "applied" ? "✓ " : ""}
                {g.line}
                {g.outcome?.status === "refused" && goals.length > 1 ? ` — ${g.outcome.why}` : ""}
              </p>
              {g.why ? (
                <p className="coach-objective-why">
                  {g.why}
                  {g.basis === "owner" ? " (your word)" : ""}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : reviewed ? (
        <ReviewLines lines={fixesOnly ? [] : reviewLines.length > 0 ? reviewLines : lines.map((l) => ({ ...l, name: l.name ?? undefined }))} corrections={corrections} why={why} />
      ) : lines.length > 0 ? (
        <ul className="coach-plan-lines">{lines.map(lineItem)}</ul>
      ) : null}
      {plan && plan.issues.length > 0 && decidable ? (
        <ul className="coach-plan-notes">
          {plan.issues.map((i, k) => (
            <li key={k}>{noteWords(i.message)}</li>
          ))}
        </ul>
      ) : null}
      {working ? (
        <p className="coach-changes-outcome" role="status">
          {w.doing}
        </p>
      ) : outcome !== null ? (
        <p ref={outcomeRef} className="coach-changes-outcome" role="status" tabIndex={-1}>
          {outcome === w.done ? `✓ ${w.done}` : outcome}
          {outcome === w.done && w.link ? (
            <>
              {" "}
              <Link className="linklike tap-pad" to={w.link.to}>
                {w.link.label}
              </Link>
            </>
          ) : null}
        </p>
      ) : started ? (
        <p className="coach-changes-outcome" role="status">
          {w.part}
        </p>
      ) : null}
      {left.length > 0 && !working ? (
        <ul className="coach-plan-notes">
          {left.map((l, k) => (
            <li key={k}>{l}</li>
          ))}
        </ul>
      ) : null}
      {busyLine && !working ? (
        <p className="coach-changes-outcome" role="status">
          {busyLine}
        </p>
      ) : null}
      {/* What went wrong, in the cards' shared words — none beside what came of it (a suggestion gone says its outcome). */}
      {(approve.isError || decline.isError) && outcome === null ? (
        <p className="coach-pc-error" role="status">
          {decisionError(approve.error ?? decline.error, { inFlight: w.inFlight, unfinished: w.unfinished })}
        </p>
      ) : null}
      {decidable ? (
        <div className="btn-row coach-changes-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={working || decline.isPending || !read.data}
            onClick={() => oneTap(() => approve.mutateAsync().then(() => setToOutcome(true)))}
          >
            {started ? w.finish : w.approve}
          </button>
          {started ? null : (
            <button type="button" className="btn" disabled={working || decline.isPending || !read.data} onClick={() => oneTap(() => decline.mutateAsync().then(() => setToOutcome(true)))}>
              Not now
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
