/**
 * ANTHROPIC'S SERVER TOOLS THROUGH THE MODEL CLIENT (LifeOS build 2b-A, step 2; the spec review §1.6).
 *
 * Claude's web search (`web_search_20260209`, with dynamic filtering) answers inside the turn: a `server_tool_use` block —
 * `code_execution` writing the queries, its input streamed as `input_json_delta` like a tool's, and each `web_search` it
 * makes — then the result blocks, all of which go back to the model exactly as they came. Pinned:
 *  - a server tool's streamed input is assembled and parsed when its block stops, by the fast path and by the whole parse
 *    (it used to go back as `{}`); a search's own input, given whole at its start, is kept as given;
 *  - result blocks (`web_search_tool_result`, `code_execution_tool_result`) pass through verbatim;
 *  - the searches the answer reports (`usage.server_tool_use.web_search_requests`) are charged at $0.01 each, on an answer
 *    and on one cut off midway;
 *  - an answer with no searches is priced exactly as before.
 * The shapes are those of a real recorded reply (2026-11-30), with synthetic values. No key and no network.
 */
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { callMessages, messagesCostMicros, WEB_SEARCH_MICROS, type MessagesUsage } from "../src/services/llm-messages.js";

const ENV = { AI_GATEWAY_API_KEY: "k", FIXTURE_MODE: "0" } as unknown as Env;
const MODEL = "anthropic/claude-opus-5.5";

const line = (e: Record<string, unknown>) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`;
const fetchOf = (text: string, cut = false) =>
  (async () => {
    const bytes = new TextEncoder().encode(text);
    let sent = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true;
            c.enqueue(bytes);
          } else if (cut) c.error(new Error("connection reset"));
          else c.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  }) as unknown as typeof fetch;

const CODE = { code: 'import asyncio\nres = await asyncio.gather(*[web_search({"query": q}) for q in ["a", "b"]])' };
const RESULT = { type: "web_search_result", url: "https://example.org/a", title: "A page", encrypted_content: "EqQNCioI".repeat(40), page_age: null };

function events(searches: number, end = true): Array<Record<string, unknown>> {
  const evs: Array<Record<string, unknown>> = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], usage: { input_tokens: 169, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1, server_tool_use: { web_search_requests: 0 } } } },
    { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "srvtoolu_c", name: "code_execution", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(CODE) } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "server_tool_use", id: "srvtoolu_w", name: "web_search", input: {} } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "web_search_tool_result", tool_use_id: "srvtoolu_w", content: [RESULT] } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 3, content_block: { type: "code_execution_tool_result", tool_use_id: "srvtoolu_c", content: { type: "encrypted_code_execution_result", encrypted_stdout: "Er0B", stderr: "", return_code: 0, content: [] } } },
    { type: "content_block_stop", index: 3 },
    // A server tool's input in pieces, the whole parse's way (a line the fast path doesn't take: a key before `delta`).
    { type: "content_block_start", index: 4, content_block: { type: "server_tool_use", id: "srvtoolu_d", name: "code_execution", input: {} } },
    { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '{"code":"print(' }, index: 4 },
    { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '1)"}' }, index: 4 },
    { type: "content_block_stop", index: 4 },
    { type: "content_block_start", index: 5, content_block: { type: "tool_use", id: "toolu_s", name: "submit_result", input: {} } },
    { type: "content_block_delta", index: 5, delta: { type: "input_json_delta", partial_json: '{"summary":"x"}' } },
    { type: "content_block_stop", index: 5 },
  ];
  if (!end) return evs;
  return [
    ...evs,
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5508, cache_read_input_tokens: 123_396, cache_creation_input_tokens: 30_551, server_tool_use: { web_search_requests: searches } } },
    { type: "message_stop" },
  ];
}

describe("server tools in a streamed answer", () => {
  it("assembles a server tool's streamed input, keeps a search's as given, and passes the result blocks through verbatim", async () => {
    const r = await callMessages(ENV, { system: [], messages: [{ role: "user", content: "x" }], tools: [], maxTokens: 64_000 }, fetchOf(events(8).map(line).join("")));
    if (!r.ok) throw new Error(r.reason);
    expect(r.content).toEqual([
      { type: "server_tool_use", id: "srvtoolu_c", name: "code_execution", input: CODE },
      { type: "server_tool_use", id: "srvtoolu_w", name: "web_search", input: {} },
      { type: "web_search_tool_result", tool_use_id: "srvtoolu_w", content: [RESULT] },
      { type: "code_execution_tool_result", tool_use_id: "srvtoolu_c", content: { type: "encrypted_code_execution_result", encrypted_stdout: "Er0B", stderr: "", return_code: 0, content: [] } },
      { type: "server_tool_use", id: "srvtoolu_d", name: "code_execution", input: { code: "print(1)" } },
      { type: "tool_use", id: "toolu_s", name: "submit_result", input: { summary: "x" } },
    ]);
  });

  it("charges each search the answer reports at $0.01", async () => {
    const r = await callMessages(ENV, { system: [], messages: [{ role: "user", content: "x" }], tools: [], maxTokens: 64_000 }, fetchOf(events(8).map(line).join("")));
    if (!r.ok) throw new Error(r.reason);
    const tokens: MessagesUsage = { inputTokens: 169, cacheReadTokens: 123_396, cacheWriteTokens: 30_551, outputTokens: 5508 };
    expect(r.usage).toEqual({ ...tokens, webSearches: 8 });
    expect(WEB_SEARCH_MICROS).toBe(10_000);
    expect(r.costMicros).toBe(messagesCostMicros(MODEL, tokens) + 8 * 10_000);
    // The recorded reply's own figures: $0.288 of tokens and eight searches.
    expect(r.costMicros).toBe(368_271);
  });

  it("charges the searches of an answer cut off midway, as far as the stream reported them", async () => {
    const reported = [...events(0, false), { type: "message_delta", delta: {}, usage: { output_tokens: 900, server_tool_use: { web_search_requests: 3 } } }];
    const r = await callMessages(ENV, { system: [], messages: [{ role: "user", content: "x" }], tools: [], maxTokens: 64_000 }, fetchOf(reported.map(line).join(""), true));
    expect(r.ok).toBe(false);
    if (r.ok || r.kind !== "retryable") throw new Error("expected a retryable cut");
    expect(r.usage?.webSearches).toBe(3);
    expect(r.costMicros).toBe(messagesCostMicros(MODEL, { ...r.usage!, webSearches: 0 }) + 3 * 10_000);
  });

  it("an answer with no searches is priced as before, and its usage has no searches key", () => {
    const u: MessagesUsage = { inputTokens: 1000, cacheReadTokens: 2000, cacheWriteTokens: 300, outputTokens: 400 };
    expect(messagesCostMicros(MODEL, u)).toBe(Math.ceil((1000 * 4_000_000 + 2000 * 200_000 + 300 * 5_000_000 + 400 * 20_000_000) / 1_000_000));
    expect(messagesCostMicros(MODEL, { ...u, webSearches: 0 })).toBe(messagesCostMicros(MODEL, u));
  });
});
