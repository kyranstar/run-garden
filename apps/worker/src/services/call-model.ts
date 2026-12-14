import { eq, type SQL } from "drizzle-orm";
import { llmUsage } from "@rg/database";
import { newId } from "@rg/domain";
import type { Env } from "../env.js";
import type { Db } from "./db.js";
import { gatewayRouting } from "./gateway-route.js";
import { LLM_BUDGET, ownerUsageSql, RESERVATION_MARK, reserveUsage } from "./llm.js";
import { MODEL_PRICES, messagesCostMicros } from "./llm-messages.js";
import { utf8Bytes } from "./utf8.js";

/**
 * THE ONE WAY A CHAT-COMPLETIONS CALL IS MADE (the weekly review, the Studio, the coach's activity reads, the wake, the
 * playlists' tags). Before this, each of them read the week, called the model, and wrote its `llm_usage` row only after an
 * answer came back — so a call that stalled, broke off mid-stream or timed out was billed by the provider and never
 * counted, and two calls could each pass a cap that only one of them fit. Now every call is, in order:
 *
 *  1. RESERVED at its worst case — the prompt (its bytes at PROMPT_BYTES_PER_TOKEN) plus the whole output ceiling, priced
 *     as its answer will be — in ONE conditional INSERT (llm.ts `reserveUsage`, the machinery the coach's runs and LifeOS
 *     research already use): written only while its lane's window, the month over every lane and, for the athlete's own
 *     lane, `LLM_BUDGET.absoluteMaxMicros` all have room for it. No room: no call, and `OVER_BUDGET` comes back — which
 *     each caller treats exactly as it treated its cutoff before.
 *  2. MADE — and each in-place retry is a call of its own, reserved again before it is sent (refused: no retry).
 *  3. SETTLED, in one UPDATE of the same row: an answer at what its usage says it cost; a call that threw, timed out,
 *     stalled, broke off or came back unreadable at the worst case it was reserved at (it may well have been billed, and
 *     nothing says for how much less); a request the gateway refused with an error status — not billed, as
 *     `RETRYABLE_STATUSES` says — is deleted, as if never made.
 *
 * A Worker killed between 1 and 3 leaves the row at its worst case, still marked (`RESERVATION_MARK`): counted, never lost.
 * Each lane's usage `kind` is the caller's, unchanged, so the lanes' SQL (`ownerUsageSql`, `devUsageSql`, …) reads the rows
 * exactly as before.
 */

const DEFAULT_GATEWAY = "https://ai-gateway.vercel.sh/v1";

/** A prompt's bytes per token, for its worst case: as the coach's runs count theirs (coach-runs.ts `PROMPT_BYTES_PER_TOKEN`). */
export const PROMPT_BYTES_PER_TOKEN = 3.5;
/** Pause before an in-place retry. */
export const RETRY_BACKOFF_MS = 1500;
/** Gateway statuses worth one resend (a failed request is not billed). */
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
/** A streamed answer silent this long is wedged, not thinking (studio-llm.ts's reasoning, kept). */
export const STREAM_STALL_MS = 150_000;

/** The call was refused before it was made: no room in its lane, the month or the athlete's absolute ceiling. */
export const OVER_BUDGET = "over_budget";

export type ChatRole = "system" | "user" | "assistant";
export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/** How a call's tokens are priced. `haiku`: the weekly review's flat $1 / $5 per 1M (llm.ts; the playlists' tags too).
 * `strong` / `edit`: the model's own price when the table lists it (llm-messages.ts `MODEL_PRICES`; this surface sends no
 * cache markers, so every input token is uncached), else the tier's flat rate. */
export type ChatPricing = "haiku" | "strong" | "edit";

const FLAT_RATES: Record<ChatPricing, { input: number; output: number }> = {
  haiku: { input: 1, output: 5 },
  strong: { input: 5, output: 25 },
  edit: { input: 1, output: 5 },
};

export function chatCostMicros(model: string, pricing: ChatPricing, inputTokens: number, outputTokens: number): number {
  if (pricing !== "haiku" && MODEL_PRICES[model]) {
    return messagesCostMicros(model, { inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens });
  }
  const rate = FLAT_RATES[pricing];
  return Math.ceil(inputTokens * rate.input + outputTokens * rate.output);
}

/** A lane a call is counted in and capped by: its rows (`sql`), its cap over its window (default 7 days). */
export interface CallLane {
  sql: SQL;
  capMicros: number;
  windowDays?: number;
}

/** The athlete's own week (`ownerUsageSql`), capped at the cutoff — or lower, as the automatic reads' reserve is. */
export const athleteLane = (capMicros: number = LLM_BUDGET.cutoffMicros): CallLane => ({ sql: ownerUsageSql(), capMicros });

export interface CallModelSpec {
  db: Db;
  /** Where the request goes (`AI_GATEWAY_BASE_URL`, `AI_GATEWAY_API_KEY`). */
  env: Env;
  fetchImpl: typeof fetch;
  userId: string;
  /** The `llm_usage` kind, exactly as the lane's SQL classifies it. */
  kind: string;
  model: string;
  maxTokens: number;
  lane: CallLane;
  pricing: ChatPricing;
  /** The row's `request_fingerprint` once settled. */
  fingerprint: string | null;
  /** `true`: Anthropic only. `"account"`: whatever the account's switch A says (device-sharing.ts `sharesDaySql`), read by
   * the very statement that reserved this call. Omitted: routed as before, never pinned. */
  anthropicOnly?: boolean | "account";
  /** Streamed (SSE) — load-bearing for a long answer (studio-llm.ts). */
  stream: boolean;
  /** The whole call's patience: the request and the reading of its answer. */
  timeoutMs: number;
  /** 1, or 2 for one in-place retry on a transient failure. */
  attempts?: 1 | 2;
  /** The log lines' prefix ("studio", "llm", "music tags"). */
  logAs: string;
}

export type CallModelResult =
  | { ok: true; content: string; inputTokens: number; outputTokens: number; truncated: boolean; costMicros: number }
  | { ok: false; reason: string };

/** One attempt's outcome, before it is settled. `billed`: whether it may have cost anything without saying how much. */
type Attempt =
  | { ok: true; content: string; inputTokens: number; outputTokens: number; truncated: boolean }
  | { ok: false; reason: string; retry: boolean; billed: boolean; usage?: { inputTokens: number; outputTokens: number } };

/** Race a promise against a timer without leaking the timer. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "timed_out"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timed_out">((resolve) => {
    timer = setTimeout(() => resolve("timed_out"), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The call's worst case: every prompt byte a fraction of a token, and the whole output ceiling. */
export function worstCase(spec: Pick<CallModelSpec, "model" | "maxTokens" | "pricing">, messages: readonly ChatMessage[]): { inputTokens: number; outputTokens: number; costMicros: number } {
  const bytes = messages.reduce((n, m) => n + utf8Bytes(m.content), 0);
  const inputTokens = Math.ceil(bytes / PROMPT_BYTES_PER_TOKEN);
  return { inputTokens, outputTokens: spec.maxTokens, costMicros: chatCostMicros(spec.model, spec.pricing, inputTokens, spec.maxTokens) };
}

/**
 * Make one chat-completions call under the budget: reserve its worst case, call, settle (see the head of this file).
 * Never throws for the model's sake — a failure is `{ ok: false, reason }` (`gateway_<status>`, `llm_error`,
 * `gateway_bad_response`, `OVER_BUDGET`); a database error is the caller's, as it was.
 */
export async function callModel(spec: CallModelSpec, messages: ChatMessage[]): Promise<CallModelResult> {
  const worst = worstCase(spec, messages);
  const attempts = spec.attempts ?? 1;
  let last: CallModelResult = { ok: false, reason: "llm_error" };
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS));
    const now = new Date(Date.now());
    const usageId = newId();
    const reserved = await reserveUsage(
      spec.db,
      {
        id: usageId,
        userId: spec.userId,
        kind: spec.kind,
        model: spec.model,
        inputTokens: worst.inputTokens,
        outputTokens: worst.outputTokens,
        costMicros: worst.costMicros,
        requestFingerprint: `${spec.fingerprint ?? spec.kind}${RESERVATION_MARK}${worst.costMicros}`,
        createdAt: now.toISOString(),
      },
      { lane: spec.lane.sql, capMicros: spec.lane.capMicros, windowDays: spec.lane.windowDays },
      now,
    );
    if (!reserved) return { ok: false, reason: OVER_BUDGET };
    const anthropicOnly = spec.anthropicOnly === "account" ? reserved.sharesDay : spec.anthropicOnly === true;

    let out: Attempt;
    try {
      out = await sendOnce(spec, messages, anthropicOnly, attempt);
    } catch {
      out = { ok: false, reason: "llm_error", retry: false, billed: true };
    }

    if (out.ok) {
      const costMicros = chatCostMicros(spec.model, spec.pricing, out.inputTokens, out.outputTokens);
      await settle(spec.db, usageId, { inputTokens: out.inputTokens, outputTokens: out.outputTokens, costMicros, fingerprint: spec.fingerprint });
      return { ok: true, content: out.content, inputTokens: out.inputTokens, outputTokens: out.outputTokens, truncated: out.truncated, costMicros };
    }
    if (!out.billed) {
      // The gateway refused it with an error status: nothing was generated, nothing billed — as if never made.
      await spec.db.delete(llmUsage).where(eq(llmUsage.id, usageId));
    } else if (out.usage) {
      // Broke off after the answer said what it cost: that, or the worst case if it somehow said more.
      const costMicros = Math.min(worst.costMicros, chatCostMicros(spec.model, spec.pricing, out.usage.inputTokens, out.usage.outputTokens));
      await settle(spec.db, usageId, { ...out.usage, costMicros, fingerprint: spec.fingerprint });
    } else {
      // Threw, timed out, stalled, broke off, unreadable: it may have been billed in full — counted at what was reserved.
      await settle(spec.db, usageId, { inputTokens: worst.inputTokens, outputTokens: worst.outputTokens, costMicros: worst.costMicros, fingerprint: spec.fingerprint });
    }
    last = { ok: false, reason: out.reason };
    if (!out.retry) return last;
  }
  return last;
}

/** The reservation's row, now what the call cost; its mark gone. */
async function settle(db: Db, usageId: string, c: { inputTokens: number; outputTokens: number; costMicros: number; fingerprint: string | null }): Promise<void> {
  await db
    .update(llmUsage)
    .set({ inputTokens: c.inputTokens, outputTokens: c.outputTokens, costMicros: c.costMicros, requestFingerprint: c.fingerprint })
    .where(eq(llmUsage.id, usageId));
}

/**
 * One request to the gateway's OpenAI-compatible chat completions, its answer read (moved here from studio-llm.ts
 * `chatCompletion`; the surface's probe write-up stays above `chatCompletion`'s old home there). Never throws.
 */
async function sendOnce(spec: CallModelSpec, messages: ChatMessage[], anthropicOnly: boolean, attempt: number): Promise<Attempt> {
  const { env, model } = spec;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), spec.timeoutMs);
  try {
    let response: Response;
    try {
      response = await spec.fetchImpl(`${env.AI_GATEWAY_BASE_URL || DEFAULT_GATEWAY}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${env.AI_GATEWAY_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          max_tokens: spec.maxTokens,
          ...gatewayRouting(model, anthropicOnly ? { anthropicOnly: true } : {}),
          messages,
          // No response_format (the surface rejects json_object: studio-llm.ts) — prompts demand JSON only.
          ...(spec.stream ? { stream: true } : {}),
        }),
      });
    } catch {
      // A request that may have reached the model — and, unstreamed, may have run to the end — before it was cut.
      return { ok: false, reason: "llm_error", retry: !controller.signal.aborted, billed: true };
    }
    if (!response.ok) {
      // Surface the gateway's own error message in `wrangler tail` — a bare status code is undebuggable from outside.
      const detail = await response.text().catch(() => "");
      console.warn(
        JSON.stringify({ level: "warn", msg: `${spec.logAs}: ai gateway error`, status: response.status, model, attempt, detail: detail.slice(0, 600) }),
      );
      return { ok: false, reason: `gateway_${response.status}`, retry: RETRYABLE_STATUSES.has(response.status), billed: false };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream") && response.body) return await readStream(spec, messages, response.body, controller);

    // A plain completion — the unstreamed calls' answer, and a stream request's fallback.
    const body = (await response.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    } | null;
    if (!body) return { ok: false, reason: "gateway_bad_response", retry: true, billed: true };
    return {
      ok: true,
      content: body.choices?.[0]?.message?.content ?? "",
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
      // OpenAI-compatible convention: finish_reason "length" means cut off by max_tokens.
      truncated: body.choices?.[0]?.finish_reason === "length",
    };
  } finally {
    clearTimeout(timer);
  }
}

/** An SSE answer, assembled: `data:` lines of chunk objects, content in choices[0].delta.content, finish_reason and usage
 * on the last chunks. A silence of STREAM_STALL_MS is a wedged connection (an abort alone was live-verified not to cut a
 * body read loose in workerd), so each read is raced against it. */
async function readStream(spec: CallModelSpec, messages: ChatMessage[], stream: ReadableStream<Uint8Array>, controller: AbortController): Promise<Attempt> {
  const { model } = spec;
  let content = "";
  let finishReason: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let usageSeen = false;
  const startedAt = Date.now();
  let chunks = 0;
  let stalled = false;
  const reader = stream.getReader();
  try {
    const decoder = new TextDecoder();
    let buffered = "";
    for (;;) {
      const elapsed = Date.now() - startedAt;
      const next = await withTimeout(reader.read(), Math.max(1000, Math.min(STREAM_STALL_MS, spec.timeoutMs - elapsed)));
      if (next === "timed_out") {
        stalled = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      const { done, value } = next;
      if (done) break;
      chunks += 1;
      if (chunks === 1) console.warn(JSON.stringify({ level: "info", msg: `${spec.logAs}: llm stream first byte`, model, ms: elapsed }));
      buffered += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let chunk: {
          choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        try {
          chunk = JSON.parse(data) as typeof chunk;
        } catch {
          continue; // partial or non-JSON keepalive line
        }
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) content += choice.delta.content;
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (chunk.usage) {
          usageSeen = true;
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
        }
      }
    }
  } catch {
    // Died mid-read (a network blip, or our own timeout's abort): billed as far as it got, which nothing says.
    return { ok: false, reason: "llm_error", retry: !controller.signal.aborted, billed: true };
  }
  console.warn(
    JSON.stringify({ level: "info", msg: `${spec.logAs}: llm stream done`, model, ms: Date.now() - startedAt, chunks, chars: content.length, stalled, finishReason: finishReason ?? null }),
  );
  if (stalled) return { ok: false, reason: "llm_error", retry: true, billed: true };
  if (content.length === 0) {
    // Ended with nothing to show — thinking may still have been billed: what the stream said, or the worst case.
    return { ok: false, reason: "gateway_bad_response", retry: true, billed: true, ...(usageSeen ? { usage: { inputTokens, outputTokens } } : {}) };
  }
  // Accounting must never break a working answer: a stream with no usage chunk is over-estimated at ~4 chars a token.
  if (outputTokens === 0) outputTokens = Math.ceil(content.length / 4);
  if (inputTokens === 0) inputTokens = Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4);
  return { ok: true, content, inputTokens, outputTokens, truncated: finishReason === "length" };
}
