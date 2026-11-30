// LLM wrapper — use muse-memory with an existing OpenAI-compatible client
// in two lines:
//
//   import { MuseMemory, withMemory } from "muse-memory";
//   const client = withMemory(openai, new MuseMemory());
//
// On every call the wrapper recalls relevant memories and injects them as
// context, then retains what the exchange taught (user corrections, new
// facts) so the agent gets smarter over time. Works with any client shaped
// like { chat: { completions: { create(params) } } } — OpenAI, OpenRouter,
// Ollama, or a local stub. Streaming (stream: true) is NOT wrapped: the
// wrapper passes streaming calls straight through without recall/retain.

import type { MuseMemory } from "./index.js";

export interface ChatCompletionsClient {
  chat: {
    completions: {
      create(params: Record<string, unknown>): Promise<Record<string, unknown>>;
    };
  };
}

export interface WithMemoryOptions {
  containerTag?: string;
  /** How many memories to inject per call. Default 5. */
  recallLimit?: number;
  /** Retain the exchange after each call. Default true. */
  storeExchanges?: boolean;
  /** Header for the injected context block. */
  contextHeader?: string;
}

function messageText(m: unknown): string {
  if (typeof m === "string") return m;
  if (m && typeof m === "object") {
    const o = m as Record<string, unknown>;
    if (typeof o.content === "string") return o.content;
    if (Array.isArray(o.content)) {
      return o.content
        .map((p) =>
          p && typeof p === "object" && "text" in p
            ? String((p as Record<string, unknown>).text)
            : "",
        )
        .join(" ");
    }
  }
  return "";
}

function assistantText(choice: unknown): string {
  if (!choice || typeof choice !== "object") return "";
  const msg = (choice as Record<string, unknown>).message;
  return messageText(msg);
}

export function withMemory<T extends ChatCompletionsClient>(
  client: T,
  mem: MuseMemory,
  opts: WithMemoryOptions = {},
): T {
  const tag = opts.containerTag ?? "default";
  const limit = opts.recallLimit ?? 5;
  const store = opts.storeExchanges ?? true;
  const header = opts.contextHeader ?? "Relevant memories about the user:";

  const wrapped = Object.create(Object.getPrototypeOf(client));
  Object.assign(wrapped, client);
  const originalCreate = client.chat.completions.create.bind(client.chat.completions);
  wrapped.chat = {
    ...client.chat,
    completions: {
      ...client.chat.completions,
      create: async (params: Record<string, unknown>) => {
        if (params.stream) return originalCreate(params);
        const messages = (Array.isArray(params.messages) ? params.messages : []) as unknown[];
        const userTurns = messages
          .filter((m) => (m as Record<string, unknown>).role === "user")
          .map(messageText)
          .filter(Boolean);
        const query = userTurns.join("\n");
        let outMessages = messages;
        if (query) {
          try {
            const hits = await mem.recall(query, { containerTag: tag, limit });
            if (hits.length > 0) {
              const context = `${header}\n${hits.map((h) => `- ${h.text}`).join("\n")}`;
              outMessages = [
                { role: "system", content: context },
                ...messages,
              ];
            }
          } catch {
            // Recall is best-effort; a failed recall must not break the call.
          }
        }
        const res = await originalCreate({ ...params, messages: outMessages });
        if (store && query) {
          try {
            const reply = ((res as Record<string, unknown>).choices as unknown[] | undefined)?.[0];
            const replyText = assistantText(reply);
            await mem.retain({
              content: query,
              containerTag: tag,
              source: "llm",
            });
            if (replyText) {
              await mem.retain({
                content: replyText,
                containerTag: tag,
                source: "llm",
              });
            }
          } catch {
            // Retain is best-effort; never fail the call on a storage error.
          }
        }
        return res;
      },
    },
  };
  return wrapped as T;
}
