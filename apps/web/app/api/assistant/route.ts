import type { VideoReport } from '@streampulse/analytics';
import { CATALOG } from '@streampulse/shared';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { API_BASE } from '../../../lib/api';
import { type Answer, answer } from '../../../lib/assistant/assistant';
import { type Film, sampleFilm } from '../../../lib/assistant/facts';
import { groq, groqReady } from '../../../lib/assistant/groq';
import { allowed } from '../../../lib/assistant/limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const Body = z.object({
  question: z.string().trim().min(2).max(500),
  /** 'sample', or a film in the catalog when the analytics server is connected. */
  film: z.string().max(80).default('sample'),
  compareWith: z.string().max(80).optional(),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(2000) }))
    .max(8)
    .default([]),
});

async function real(id: string): Promise<{ name: string; report: VideoReport } | null> {
  const movie = CATALOG.find((m) => m.id === id);
  if (!movie || !API_BASE) return null;
  const res = await fetch(`${API_BASE}/videos/${encodeURIComponent(id)}/analytics`, {
    signal: AbortSignal.timeout(4_000),
    cache: 'no-store',
  }).catch(() => null);
  return res?.ok ? { name: movie.title, report: (await res.json()) as VideoReport } : null;
}

/** The sample never changes, so the same first question needs the AI only once an hour. */
const kept = new Map<string, { until: number; answer: Answer }>();

export async function POST(req: Request) {
  if (!allowed(req))
    return NextResponse.json({ error: 'Too many questions. Wait a minute.' }, { status: 429 });
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success)
    return NextResponse.json({ error: 'Ask a question of up to 500 characters.' }, { status: 400 });
  const { question, history, film: id, compareWith } = body.data;
  let film: Film = sampleFilm();
  if (id !== 'sample') {
    const found = await real(id);
    if (!found)
      return NextResponse.json(
        { error: 'The numbers for this film are not available.' },
        { status: 503 },
      );
    film = {
      ...found,
      other: compareWith ? await real(compareWith) : null,
      shots: [],
      quality: null,
      simulated: false,
    };
  }
  const key =
    id === 'sample' && !history.length ? question.toLowerCase().replace(/\W+/g, ' ').trim() : '';
  const old = kept.get(key);
  if (key && old && old.until > Date.now()) return NextResponse.json(old.answer);
  const result = await answer(film, question, history, groqReady() ? groq : null);
  if (key && result.by === 'model') {
    if (kept.size >= 200) kept.clear();
    kept.set(key, { until: Date.now() + 3_600_000, answer: result });
  }
  return NextResponse.json(result, { headers: { 'cache-control': 'no-store' } });
}

export const GET = () => NextResponse.json({ model: groqReady() });
