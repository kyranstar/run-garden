# Costs

Run Garden is designed to cost **$0–5/month** in infrastructure with a hard
**$10 per rolling 7 days** ceiling on the only metered variable (LLM), and to
degrade gracefully rather than surprise you. No paid notification, analytics,
or observability services are used anywhere — observability is the app's own
`sync_runs`/`sync_errors` tables and the diagnostics screen.

## Cloudflare (Workers + D1 + cron + assets)

A single-user deployment fits comfortably in Cloudflare's free tier
(100k requests/day; D1 free tier: 5M reads/100k writes per day, 5 GB):

| Load source | Scale |
|---|---|
| Cron: `*/30` calendar sync + hourly reconcile/garden + weekly review | ~72 scheduled runs/day |
| Bridge: snapshot every ~30 min + job poll every 45 s from one Mac | ~2k requests/day |
| Your own PWA usage | negligible |

The **$5/mo Workers Paid** plan is a worthwhile upgrade for headroom (higher
CPU limits, bigger D1 quotas) but is not required. Expected bill: **$0 on
free tier, $5 with the paid plan.** Static assets (the PWA) are free.

## LLM (Anthropic, optional)

The only LLM use is **one weekly-review narrative** (`claude-haiku-4-5`,
priced in code at $1/M input + $5/M output tokens, ≤ 400 output tokens,
20 s timeout, 1 retry, cached by facts fingerprint —
`apps/worker/src/services/llm.ts`). One review consumes on the order of a
thousand tokens: **fractions of a cent per week** in normal use.

Enforced budget per rolling 7 days (from `llm_usage` cost records):

| Threshold | Amount | Behavior |
|---|---|---|
| Warn | **$2** | Settings shows a warning |
| Cutoff | **$8** | AI calls disabled automatically; facts stored without narrative |
| Absolute max | **$10** | Never exceeded — the cutoff fires first |

AI can also be disabled globally (`AI_DEFAULT_ENABLED=0`) or per-user
(preferences). The app is fully functional with AI off.

### LifeOS research (hosted; `services/lifeos-research.ts`)

A research run is Opus 5.5 with Claude's web search and web fetch. It has its own caps, each checked against a call's
**worst case** before the call is made, in the same statement that writes the call's row (`llm.ts` `reserveWithin`):
**$6 a run, $15 a rolling week, $25 a calendar month**, inside the $60 month over every lane.

A call's worst case (`worstMicros`), at Opus 5.5's prices ($5 a million tokens written to the cache, $0.20 read,
$20 out):

| Part | Counted as |
|---|---|
| The prompt so far | its characters ÷ 3.5, all written to the cache |
| Each search already made, and each it may make (8 a call, 16 a run) | 30,000 tokens written, and $0.01 |
| Each page it may open (6 a call, 6 a run; a page is cut at 12,000 tokens) | 15,000 tokens written, and the whole prompt read once more from the cache |
| The answer | 64,000 tokens out ($1.28) |

A first call reserves about **$3.42** (about 332,000 prompt tokens: $1.66 written, $0.40 for six more readings, $1.28
out, $0.08 of searches). It was $2.56 before the run could open pages. Opening a page has no fee of its own: its text
is the call's input. A recorded eight-search call cost $0.37 (2026-11-30); six pages at their cap add at most about
$0.45 to such a call.

**The search allowance also pays for the searches' re-reading.** The formula counts one more reading of the prompt for
each page and none for each search, though the model makes each search with a call of its own too (the recorded
eight-search call wrote 30,551 tokens and read 123,396). Counted strictly in the formula's own units (30,000 tokens a
search, 15,000 a page, every tool call reading again what came before), a first call could reach **$3.59** against the
**$3.417** reserved: $0.17 short. It holds in practice because a search's results are far smaller than the 30,000
tokens allowed for them (about 4,000 each in the recording), and that slack covers their re-reading many times over. The
formula is left as it is on purpose: counting all fourteen readings would make a first call $3.95, and a second call
after a full first one would no longer fit the $6.

The run's cap on pages is 6, not 10: with 10, a second call no longer fit under the $6 ceiling after a first call that
used everything a call may. Take that first call at $1.13 (8 searches and 6 pages at their cap, 110,000 tokens written,
900,000 read back, 16,000 out): the second call's worst case is then $4.62 with no pages left to open ($5.75 in all),
and would be $5.49 with four left ($6.62). The ceiling was kept and the cap lowered
(`lifeos-research-pages.test.ts` pins the second call).

**To watch: a run that ends `run_ceiling` with a cost above zero.** After a first call that used everything ($1.13)
and paused, a second call that costs $0.27 and pauses again (or submits a result that doesn't read, so a repair is due)
leaves the third call's worst case at $4.62, and $1.41 + $4.62 = $6.03: the run ends `run_ceiling` with $1.41 spent and
nothing shown. The lasting fix is to stop counting the searches already in the conversation twice (once as its text,
once at 30,000 tokens each), which is older than page reading and is not changed here.

**Not held by the reservation: a fetched file** (a PDF; the page cap applies to text only). What stands against it:

- The prompt forbids opening one.
- A file whose event in the answer passes 512 KB (about 380 KB of PDF) is never read: the reader stops there, the run
  ends (`fetched_file`) with no retry, and the call counts at its reservation, never below. Before 2026-12-02 such a
  file killed the step while it was still being read.
- A smaller file is read. It can be small in bytes and large in tokens (a text-only PDF of hundreds of pages), so this
  is the one way a call can cost more than was reserved. **The bound is the model's context of a million tokens: about
  $7.36 for the call** ($5.00 written, about $1.00 read again by the samplings after it, $1.28 out, $0.08 of searches)
  against $3.42 reserved. The call is settled at what it cost, so the week and the month see it. The run takes no
  further call, so a run's worst is the $6 ceiling less that call's reservation, plus the call itself. The Worker logs
  `lifeos-research: a call settled above its reservation` with both figures.

**A step that dies mid-call** (the Worker's CPU limit, a deploy) counts $0.50 against its run; its row keeps its
reservation for 15 minutes and then counts $0.50 in the week and the month. Its call may have opened pages nobody
counted, so every page it was allowed counts as opened: the calls after it open none on top of them.

## Why there is no Strava line here

Strava's developer program has required a paid subscription (~$12/mo) for API
access since 2026-06-01 — a recurring fee to read your own training data. Run
Garden dropped the integration in 2026-08 rather than pay it. COROS supplies
every metric the app uses, for free, and additionally supplies the daily-health
and plan-link data Strava never had. See the README's "Why COROS is the only
source".


## Scenarios

| Scenario | What happens | Cost impact |
|---|---|---|
| **Normal week** | Cron + one bridge + one weekly review | $0–5 infra, ~$0.01 LLM |
| **Heavy historical backfill** (importing months of activities) | A burst of D1 writes + garden checkpoint replay; bounded by D1 daily quotas — worst case the backfill spreads across a second day | $0 extra on paid plan; free tier may throttle for a day |
| **Increased AI usage** (re-running reviews, future AI features) | Budget enforcement: warn at $2, hard stop at $8/rolling week | Capped ≤ $10/week by construction |
| **Desktop offline for several days** | Jobs wait (`Waiting for Mac`), moves stay calendar-only, no missed-run misreads (grace periods) — nothing retries hot | $0 |
| **Large garden history** (years) | Replay uses Monday checkpoints, so resimulation reads stay proportional to one week + the affected span | $0 |

## Summary

| Line item | Monthly |
|---|---|
| Cloudflare Workers + D1 | $0 (free tier) or $5 (paid plan) |
| LLM (weekly review) | ≈ $0.05 typical; ≤ $10/**week** hard ceiling |

| Google Calendar API, COROS MCP, PWA hosting | $0 |
