import { unsupported } from '@streampulse/analytics';
import type { AggregateMetrics, Insight } from '@streampulse/shared';
import { TtlCache } from '../util/cache.js';
import { CircuitBreaker } from '../util/circuitBreaker.js';
import { log } from '../util/logger.js';

const CURRENT = 'openai/gpt-oss-20b';
/** The model from GROQ_MODEL, once Groq has said that it is gone. */
let retired = '';

const breaker = new CircuitBreaker('groq', { failureThreshold: 3, cooldownMs: 60_000 });
// Insights only need to be ~fresh; we don't want to pay the LLM every poll.
const cache = new TtlCache<string, Insight>(45_000);

/**
 * Generate a 1-2 sentence insight about current dashboard state.
 * Falls back to a deterministic rule-based summary if Groq is unreachable
 * or unconfigured — the dashboard always shows *something*.
 */
export async function generateInsight(metrics: AggregateMetrics): Promise<Insight> {
  const fingerprint = `${metrics.activeUsers}|${metrics.eventsPerSecond.toFixed(1)}|${metrics.dropOffAlerts.length}|${metrics.topMovies[0]?.movieId ?? ''}`;
  const cached = cache.get(fingerprint);
  if (cached) return cached;

  const key = process.env.GROQ_API_KEY?.trim();
  const wanted = process.env.GROQ_MODEL?.trim() || CURRENT;
  const model = wanted === retired ? CURRENT : wanted;

  if (!key) {
    const fb = fallbackInsight(metrics);
    cache.set(fingerprint, fb);
    return fb;
  }

  const prompt = buildPrompt(metrics);
  try {
    const out = await breaker.run(async () => {
      const start = Date.now();
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          max_completion_tokens: 600,
          ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are an analytics assistant for a streaming platform. Respond with strict JSON: {"insight": "...", "recommendation": "..."}. Each field 1 sentence, plain English, no marketing. Use only numbers from the data.',
            },
            { role: 'user', content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) {
        if (/model_not_found|model_decommissioned/.test(await res.text())) retired = model;
        throw new Error(`groq ${res.status}`);
      }
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content ?? '';
      log.debug('groq latency', { ms: Date.now() - start });
      const parsed = JSON.parse(content) as { insight?: string; recommendation?: string };
      const invented = unsupported(`${parsed.insight} ${parsed.recommendation}`, prompt);
      if (invented.length) throw new Error(`invented numbers: ${invented.join(', ')}`);
      const insight: Insight = {
        insight: parsed.insight ?? 'No insight available.',
        recommendation: parsed.recommendation ?? 'Continue monitoring.',
        source: 'groq',
        generatedAt: Date.now(),
      };
      return insight;
    });
    cache.set(fingerprint, out);
    return out;
  } catch (err) {
    log.warn('groq insight failed, using fallback', { err: String(err) });
    const fb = fallbackInsight(metrics);
    cache.set(fingerprint, fb);
    return fb;
  }
}

function buildPrompt(m: AggregateMetrics): string {
  const top =
    m.topMovies
      .slice(0, 3)
      .map((t) => `${t.title} (${t.activeViewers} viewers)`)
      .join(', ') || 'none';
  const drops =
    m.dropOffAlerts
      .slice(0, 3)
      .map((d) => `${d.title} ${(d.dropOffRate * 100).toFixed(0)}%`)
      .join(', ') || 'none';
  return `Current platform state — ${m.activeUsers} active users, ${m.eventsPerSecond.toFixed(1)} events/s, total watch ${(m.totalWatchSeconds / 60).toFixed(0)}m. Top: ${top}. Drop-off alerts: ${drops}.`;
}

function fallbackInsight(m: AggregateMetrics): Insight {
  let insight = `${m.activeUsers} users active across ${m.topMovies.length} titles.`;
  let recommendation = 'Watch volume is steady — no action required.';

  if (m.dropOffAlerts.length > 0) {
    const worst = m.dropOffAlerts[0]!;
    insight = `${(worst.dropOffRate * 100).toFixed(0)}% of viewers drop "${worst.title}" before the 30% mark.`;
    recommendation = 'Surface a shorter alternative or trim the cold-open in the player thumbnail.';
  } else if (m.eventsPerSecond > 50) {
    insight = `Heavy traffic: ${m.eventsPerSecond.toFixed(1)} events/sec. Top title: ${m.topMovies[0]?.title ?? 'n/a'}.`;
    recommendation =
      'Pre-warm CDN edge caches for the top three titles before the next ingest spike.';
  } else if (m.activeUsers === 0) {
    insight = 'No active sessions. Demo simulator is idle or no clients are connected.';
    recommendation = 'Toggle demo mode or check the WebSocket gateway logs.';
  }

  return { insight, recommendation, source: 'fallback', generatedAt: Date.now() };
}
