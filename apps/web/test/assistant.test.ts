import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { unsupported } from '@streampulse/analytics';
import { answer, answerByRules } from '../lib/assistant/assistant';
import { runTool, sampleFilm, TOOLS } from '../lib/assistant/facts';
import type { Ask, Chat, Message } from '../lib/assistant/groq';

const film = sampleFilm();
const call = (name: string, args = '{}'): Message => ({
  role: 'assistant',
  content: null,
  tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: args } }],
});
/** Plays back fixed replies, and keeps what it was asked. */
const script = (...replies: Message[]): { chat: Chat; asked: Ask[] } => {
  const asked: Ask[] = [];
  return {
    asked,
    chat: async (a) => {
      asked.push(structuredClone(a));
      return replies.shift()!;
    },
  };
};
const say = (content: string): Message => ({ role: 'assistant', content });

describe('checking numbers', () => {
  const facts = { left: 0.298, start: 32, plays: 1240, strength: 8.33 };
  it('accepts rounding, percentages and clock times', () => {
    expect(unsupported('30% left at 0:32, after 1,240 plays (8.3 times).', facts)).toEqual([]);
  });
  it('finds numbers nobody measured', () => {
    expect(unsupported('45% left at 0:32, up 12%', facts)).toEqual(['45', '12']);
    expect(unsupported('8.4 times', facts)).toEqual(['8.4']);
  });
});

describe('answers', () => {
  it('has a grounded answer to each question without a model', () => {
    const questions: Array<[string, string]> = [
      ['Which scene had the highest engagement?', 'rank_scenes'],
      ['Where did viewers stop watching?', 'viewer_drops'],
      ['Which clips were replayed most frequently?', 'replayed_moments'],
      ['Which scenes contain technical problems?', 'quality_issues'],
      ['What section should become a highlight?', 'suggest_highlight'],
      ['Which clips need color correction?', 'picture_check'],
      ['What caused a quality-control warning?', 'quality_issues'],
      ["How does this video's retention compare to another video?", 'compare_audiences'],
    ];
    for (const [q, tool] of questions) {
      const a = answerByRules(film, q);
      expect(a.evidence[0]?.tool, q).toBe(tool);
      expect(
        unsupported(
          a.text,
          a.evidence.map((e) => e.facts.map((f) => f.data)),
        ),
        a.text,
      ).toEqual([]);
    }
  });
  it('every tool states only numbers from its own data', () => {
    for (const name of Object.keys(TOOLS)) {
      for (const f of runTool(film, name, '{}')!.facts) {
        if (f.data !== null) expect(unsupported(f.text, f.data), `${name}: ${f.text}`).toEqual([]);
      }
    }
  });
  it('keeps an answer whose numbers came from a tool', async () => {
    const { chat, asked } = script(
      call('viewer_drops'),
      say('About 30% left between 0:32 and 0:37.'),
    );
    const a = await answer(film, 'Where did they leave?', [], chat);
    expect(a.by).toBe('model');
    expect(asked[1]!.messages.at(-1)!.role).toBe('tool');
  });
  it('asks again, then refuses an invented number', async () => {
    const { chat, asked } = script(
      call('viewer_drops'),
      say('About 72% left.'),
      say('Fine, 71% left.'),
    );
    const a = await answer(film, 'Where did they leave?', [], chat);
    expect(asked[2]!.messages.at(-1)!.content).toContain('72');
    expect(a.by).toBe('rules');
    expect(a.text).not.toContain('71%');
    expect(a.text).toContain('30%');
  });
  it('refuses numbers when no tool was used', async () => {
    const { chat } = script(say('It had 9,000 viewers.'), say('Really, 9,000.'));
    expect((await answer(film, 'How many viewers?', [], chat)).text).not.toContain('9,000');
  });
  it('survives a model that fails or asks for tools that do not exist', async () => {
    const a = await answer(film, 'Where did viewers stop?', [], async () => {
      throw new Error('down');
    });
    expect(a.evidence[0]!.tool).toBe('viewer_drops');
    const { chat, asked } = script(
      call('__proto__'),
      call('run_shell', '{"cmd":"ls"}'),
      say('I cannot tell.'),
    );
    expect((await answer(film, 'Do something', [], chat)).text).toBe('I cannot tell.');
    expect(asked[1]!.messages.at(-1)!.content).toContain('No such tool');
  });
});

describe('the Groq client', () => {
  it('moves to the current model when the configured one was retired', async () => {
    vi.stubEnv('GROQ_MODEL', 'llama-3.1-8b-instant');
    vi.stubEnv('GROQ_API_KEY', 'test');
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).model);
      return asked.length === 1
        ? new Response('{"error":{"code":"model_decommissioned"}}', { status: 400 })
        : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
    });
    const { groq } = await import('../lib/assistant/groq');
    expect((await groq({ messages: [] })).content).toBe('ok');
    await groq({ messages: [] });
    expect(asked).toEqual(['llama-3.1-8b-instant', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b']);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});
