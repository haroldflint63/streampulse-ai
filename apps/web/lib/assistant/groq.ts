import 'server-only';

/** One place that talks to Groq. The key stays on the server. */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}
export interface Ask {
  messages: Message[];
  tools?: unknown[];
  json?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}
export type Chat = (ask: Ask) => Promise<Message>;

/** The provider's own limit, which waiting a second does not fix. */
export class QuotaError extends Error {}

export const groqReady = (): boolean => Boolean(process.env.GROQ_API_KEY?.trim());

const CURRENT = 'openai/gpt-oss-20b';
/** Set when Groq no longer has the model in GROQ_MODEL, so an old setting cannot switch the AI off. */
let retired = '';

const RETRY = new Set([408, 429, 500, 502, 503, 504]);
let failures = 0;
let closedUntil = 0;

/** Tries twice. After four failures in a row it stops asking for half a minute. */
export const groq: Chat = async ({ messages, tools, json, maxTokens = 700, timeoutMs = 9_000 }) => {
  if (Date.now() < closedUntil) throw new Error('Groq is resting after repeated failures.');
  const until = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    const wanted = process.env.GROQ_MODEL?.trim() || CURRENT;
    const model = wanted === retired ? CURRENT : wanted;
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${process.env.GROQ_API_KEY?.trim()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          // These models think first. Little thought is enough for choosing a tool.
          ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
          temperature: 0.2,
          max_completion_tokens: maxTokens,
          messages,
          ...(tools ? { tools, tool_choice: 'auto' } : {}),
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(Math.max(500, until - Date.now())),
      });
      status = res.status;
      if (!res.ok) {
        const why = await res.text().catch(() => '');
        if (model !== CURRENT && /model_not_found|model_decommissioned/.test(why)) {
          retired = model;
          continue;
        }
        if (status === 429 && /per day|\(RPD\)|\(TPD\)/.test(why))
          throw new QuotaError('Daily quota used up.');
        throw new Error(`Groq answered ${status}: ${why.slice(0, 200)}`);
      }
      const body = (await res.json()) as { choices?: Array<{ message?: Message }> };
      const message = body.choices?.[0]?.message;
      if (!message) throw new Error('Groq sent an empty answer.');
      failures = 0;
      return message;
    } catch (e) {
      if (
        !(e instanceof QuotaError) &&
        attempt === 0 &&
        (status === 0 || RETRY.has(status)) &&
        until - Date.now() > 1_500
      ) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      failures += 1;
      if (failures >= 4) {
        closedUntil = Date.now() + 30_000;
        failures = 0;
      }
      throw e;
    }
  }
};
