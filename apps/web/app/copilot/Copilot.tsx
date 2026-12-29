'use client';
import { CATALOG } from '@streampulse/shared';
import { ArrowRight, ArrowUp } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Provenance } from '../../components/Provenance';
import { Button, Failed, Page, Panel, Tag, type Tone } from '../../components/ui';
import { API_BASE } from '../../lib/api';
import type { Answer } from '../../lib/assistant/assistant';
import type { Kind } from '../../lib/assistant/facts';

const ASK = [
  'Which scene had the highest engagement?',
  'Where did viewers stop watching?',
  'Which clips were replayed most?',
  'Which scenes contain technical problems?',
  'What section should become a highlight?',
  'Which clips need color correction?',
  'What caused the quality-control warnings?',
  'How does its retention compare to another audience?',
];
const KIND: Record<Kind, { label: string; tone: Tone }> = {
  measured: { label: 'Measured in the audience', tone: 'info' },
  verified: { label: 'Verified in the file', tone: 'good' },
  possible: { label: 'Possible reason', tone: 'warn' },
};
interface Turn {
  id: number;
  question: string;
  answer?: Answer;
  error?: string;
}

export function Copilot() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [film, setFilm] = useState('sample');
  const [other, setOther] = useState('');
  const [model, setModel] = useState<boolean | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fetch('/api/assistant')
      .then((r) => r.json())
      .then((b: { model: boolean }) => setModel(b.model))
      .catch(() => setModel(null));
  }, []);

  const ask = async (question: string) => {
    if (busy || question.trim().length < 2) return;
    const id = Date.now();
    setBusy(true);
    setText('');
    const history = turns
      .filter((t) => t.answer)
      .slice(-3)
      .flatMap((t) => [
        { role: 'user', content: t.question },
        { role: 'assistant', content: t.answer!.text },
      ]);
    setTurns((all) => [...all, { id, question }]);
    let done: Partial<Turn>;
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question, film, compareWith: other || undefined, history }),
      });
      const body = (await res.json()) as Answer & { error?: string };
      done = res.ok ? { answer: body } : { error: body.error ?? 'No answer came back.' };
    } catch {
      done = { error: 'The site did not answer. Try again.' };
    }
    setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...done } : t)));
    setBusy(false);
    requestAnimationFrame(() =>
      end.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
    );
  };

  return (
    <Page
      title="AI Copilot"
      lead="Ask about a film’s viewers, scenes, picture or sound. The AI looks facts up with tools, and an answer with a number that is not in them is refused."
    >
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Panel flush className="flex min-h-[560px] flex-col">
          <div className="space-y-7 p-4 sm:p-6" aria-live="polite">
            {turns.length === 0 && (
              <div>
                <p className="text-[15px] font-semibold">Start with a question</p>
                <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                  {ASK.map((q) => (
                    <li key={q}>
                      <button
                        type="button"
                        onClick={() => void ask(q)}
                        className="h-full w-full rounded-lg border border-line px-3.5 py-3 text-left text-sm transition hover:border-accent hover:bg-panel2/50"
                      >
                        {q}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {turns.map((t) => (
              <article key={t.id} className="space-y-3">
                <h2 className="text-[15px] font-semibold">{t.question}</h2>
                {!t.answer && !t.error && (
                  <p className="animate-pulse text-sm text-ink2">Looking it up</p>
                )}
                {t.error && <Failed>{t.error}</Failed>}
                {t.answer && <Reply answer={t.answer} />}
              </article>
            ))}
            <div ref={end} />
          </div>
          <form
            className="sticky bottom-0 mt-auto flex gap-2 border-t border-line bg-panel p-3 sm:p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(text);
            }}
          >
            <input
              aria-label="Your question"
              value={text}
              maxLength={500}
              onChange={(e) => setText(e.target.value)}
              placeholder="Ask about this film"
              className="min-h-11 min-w-0 grow rounded-lg border border-line bg-bg px-4 text-[15px]"
            />
            <Button
              type="submit"
              look="main"
              aria-label="Ask"
              disabled={busy || text.trim().length < 2}
            >
              <ArrowUp size={18} />
            </Button>
          </form>
        </Panel>
        <div className="space-y-4">
          <Panel title="What it can see">
            {API_BASE && (
              <div className="mb-4 space-y-3 text-[13px] text-ink2">
                <label className="block">
                  Film
                  <select
                    value={film}
                    onChange={(e) => setFilm(e.target.value)}
                    className="mt-1 block min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-ink"
                  >
                    <option value="sample">Sintel trailer, sample audience</option>
                    {CATALOG.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}, real viewers
                      </option>
                    ))}
                  </select>
                </label>
                {film !== 'sample' && (
                  <label className="block">
                    Compare with
                    <select
                      value={other}
                      onChange={(e) => setOther(e.target.value)}
                      className="mt-1 block min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-ink"
                    >
                      <option value="">Nothing</option>
                      {CATALOG.filter((m) => m.id !== film).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
            {film === 'sample' ? (
              <Provenance>
                <strong className="font-semibold text-ink">Simulated audience.</strong> 600 invented
                viewers of the Sintel trailer, and the real quality report of its file.
              </Provenance>
            ) : (
              <p className="text-[13px] text-ink2">What real players reported for this film.</p>
            )}
          </Panel>
          <Panel title="Three kinds of facts">
            <ul className="space-y-3 text-[13px] leading-snug text-ink2">
              <li>
                <Tag tone="info">Measured in the audience</Tag>
                <p className="mt-1">What viewers did. It does not say why.</p>
              </li>
              <li>
                <Tag tone="good">Verified in the file</Tag>
                <p className="mt-1">Read from the video itself.</p>
              </li>
              <li>
                <Tag tone="warn">Possible reason</Tag>
                <p className="mt-1">It fits, but nobody has proven it.</p>
              </li>
            </ul>
          </Panel>
          {model === false && (
            <p className="px-1 text-[13px] text-ink2">
              No AI is connected, so fixed rules choose the facts and the wording.
            </p>
          )}
        </div>
      </div>
    </Page>
  );
}

function Reply({ answer: a }: { answer: Answer }) {
  const kinds = [...new Set(a.evidence.flatMap((e) => e.facts.map((f) => f.kind)))];
  return (
    <div className="space-y-3">
      <p className="max-w-[68ch] text-[15px] leading-relaxed">{a.text}</p>
      {a.note && <p className="text-[13px] text-ink3">{a.note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {kinds.map((k) => (
          <Tag key={k} tone={KIND[k].tone}>
            {KIND[k].label}
          </Tag>
        ))}
        <span className="text-xs text-ink3">
          {a.by === 'model' ? 'Worded by AI, numbers checked' : 'Fixed wording'}
        </span>
      </div>
      {a.evidence.length > 0 && (
        <details className="rounded-lg border border-line text-sm">
          <summary className="cursor-pointer px-3.5 py-2.5 font-semibold text-ink2 hover:text-ink">
            Show the data behind this
          </summary>
          <div className="space-y-4 border-t border-line p-3.5">
            {a.evidence.map((e) => (
              <div key={JSON.stringify(e)}>
                {e.facts.map((f) => (
                  <div key={f.text} className="mb-3">
                    <Tag tone={KIND[f.kind].tone}>{KIND[f.kind].label}</Tag>
                    <p className="mt-1.5 text-[13px]">{f.text}</p>
                    {f.data !== null && (
                      <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-bg p-3 font-mono text-xs text-ink2">
                        {JSON.stringify(f.data, null, 1)}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {a.evidence.map(
          (e) =>
            e.link && (
              <Link
                key={e.link.href + e.tool}
                href={e.link.href}
                className="inline-flex items-center gap-1 text-sm font-semibold text-accent2 hover:underline"
              >
                {e.link.label} <ArrowRight size={14} aria-hidden="true" />
              </Link>
            ),
        )}
      </div>
    </div>
  );
}
