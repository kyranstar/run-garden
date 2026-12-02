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
| Each page it may open (3 a call, 6 a run; a page is cut at 12,000 tokens) | 15,000 tokens written, and the whole prompt read once more from the cache |
| The answer | 64,000 tokens out ($1.28) |

A first call reserves about **$2.97** (about 287,000 prompt tokens: $1.43 written, $0.17 for three more readings,
$1.28 out, $0.08 of searches). It was $2.56 before the run could open pages. Opening a page has no fee of its own: its
text is the call's input. A recorded eight-search call cost $0.37 (2026-11-30); three pages at their cap add at most
about $0.23 to such a call.

**A call opens three pages, a run six** (since 2026-12-02; a call opened six before). The reason is the Worker's CPU,
not money: the largest step with six pages in one answer measured 6.2 to 7.2 ms against its 6 ms budget
(`research-cpu-bench.test.ts`). A run whose turn never pauses is one call, so it reads three pages; the other three
are for a second call.

**The search allowance also pays for the searches' re-reading.** The formula counts one more reading of the prompt for
each page and none for each search, though the model makes each search with a call of its own too (the recorded
eight-search call wrote 30,551 tokens and read 123,396). Counted strictly in the formula's own units (30,000 tokens a
search, 15,000 a page, every tool call reading again what came before), a first call could reach **$3.18** against the
**$2.966** reserved: $0.21 short. It holds in practice because a search's results are far smaller than the 30,000
tokens allowed for them (about 4,000 each in the recording), and that slack covers their re-reading many times over. The
formula is left as it is on purpose: counting all eleven readings would make a first call $3.43, and a second call
after a full first one ($6.08 by itself) would no longer fit the $6.

**A second call after a first that used everything a call may still fits the $6, by $0.05.** Take that first call
at $0.92 (8 searches and 3 pages at their cap: the eight searches as recorded and three pages of 13,000 tokens written,
70,000 in all, read back in full by each of twelve samplings, 840,000; 16,000 out). The second call may make eight more
searches and open the run's other three pages: its worst case is $5.03, **$5.95 in all**
(`lifeos-research-pages.test.ts` pins it). So a first call may cost up to $0.97 and leave room for a second one with
pages. With six pages a call that room was $1.38: the second call then had no page left to reserve ($4.62). A second
call that may open no page (a link in the request's words, or a dead step before it) is $4.41. The run's cap on pages
is 6, not the 10 first asked for: the ceiling was kept and the cap lowered.

**To watch: a run that ends `run_ceiling` with a cost above zero.** After a first call that used everything ($0.92)
and paused, a second call that costs $0.27 and pauses again without opening a page (or submits a result that doesn't
read, so a repair is due) leaves the third call's worst case at $5.03 or a little more, and $1.19 + $5.03 = $6.22: the
run ends `run_ceiling` with $1.19 spent and nothing shown. Had the second call opened the run's other three pages, the
third reserves none (about $4.62, $5.81 in all) and is made. The margin for this is thinner than it was with six pages
a call. Two fixes, neither made here: a call that doesn't fit with its pages reserved could be made without them
instead of ending the run; and, the lasting one, to stop counting the searches already in the conversation twice (once
as its text, once at 30,000 tokens each), which is older than page reading.

**Not held by the reservation: a fetched file** (a PDF; the page cap applies to text only). What stands against it:

- The prompt forbids opening one.
- A file whose event in the answer passes 512 KB (about 380 KB of PDF) is never read: the reader stops there, the run
  ends (`fetched_file`) with no retry, and the call counts at its reservation, never below. What that call really cost
  is not known to the Worker (the read stopped before the usage arrived); the gateway's bill has it, and it can be
  above the reservation, up to the same $7.36 as below. Before 2026-12-02 such a file killed the step while it was
  still being read.
- A smaller file is read. It can be small in bytes and large in tokens (a text-only PDF of hundreds of pages), so this
  is the one way a call can cost more than was reserved. **The bound is the model's context of a million tokens: about
  $7.36 for the call** ($5.00 written, about $1.00 read again by the samplings after it, $1.28 out, $0.08 of searches)
  against $2.97 reserved. The call is settled at what it cost, so the week and the month see it. The run takes no
  further call, so a run's worst is the $6 ceiling less that call's reservation, plus the call itself. The Worker logs
  `lifeos-research: a call settled above its reservation` with both figures.

**A step that dies mid-call** (the Worker's CPU limit, a deploy) counts $0.50 against its run; its row keeps its
reservation for 15 minutes and then counts $0.50 in the week and the month. Its call may have opened pages nobody
counted, so every page the run had left counts as opened: the calls after it open none.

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
