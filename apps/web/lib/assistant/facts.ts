import {
  compareVideos,
  otherSampleReport,
  pickHighlight,
  playbackProblems,
  rankScenes,
  sampleReport,
  type VideoReport,
} from '@streampulse/analytics';
import analysisJson from '../../public/demo/analysis.json';
import cleanJson from '../../public/demo/qc-clean.json';
import damagedJson from '../../public/demo/qc-damaged.json';
import type { Analysis, QcReport } from '../demo';

/**
 * What the assistant can look up. Each tool returns measured data and a plain sentence made from it.
 * The model chooses tools and words. It never supplies a number.
 *
 *  measured:  what viewers did. It shows what happened, not why.
 *  verified:  read from the file itself, and true of every copy.
 *  possible:  an explanation that fits. It is not proven.
 */
export type Kind = 'measured' | 'verified' | 'possible';
export interface Fact {
  kind: Kind;
  text: string;
  data: unknown;
}
export interface ToolResult {
  tool: string;
  facts: Fact[];
  link?: { href: string; label: string };
}

export interface Film {
  name: string;
  report: VideoReport;
  other: { name: string; report: VideoReport } | null;
  shots: Analysis['shots'];
  quality: { original: QcReport; damaged: QcReport } | null;
  simulated: boolean;
}

export const sampleFilm = (): Film => ({
  name: 'Sintel trailer',
  report: sampleReport(),
  other: { name: 'the second sample audience', report: otherSampleReport() },
  shots: (analysisJson as unknown as Analysis).shots,
  quality: {
    original: cleanJson as unknown as QcReport,
    damaged: damagedJson as unknown as QcReport,
  },
  simulated: true,
});

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const round = (x: number, d = 2) => Number(x.toFixed(d));
const NO_AUDIENCE: Fact = {
  kind: 'measured',
  text: 'Nobody has watched this film yet.',
  data: { sessions: 0 },
};
const NO_FILE: Fact = {
  kind: 'verified',
  text: 'This film has not been through quality control, so its file is unknown.',
  data: null,
};

const sceneList = (f: Film) =>
  rankScenes(f.report, f.shots).map((s) => ({
    scene: s.index + 1,
    start: round(s.start),
    end: round(s.end),
    plays_per_viewer: round(s.playsPerSession),
    repeat_plays: s.replays,
    share_who_left: round(s.lost, 3),
    rank: s.rank,
  }));
const sceneOf = (f: Film, t: number | null) =>
  t === null ? null : (f.shots.find((s) => s.start <= t && t < s.end)?.index ?? null);

type Tool = {
  about: string;
  params: Record<string, unknown>;
  run: (f: Film, args: Record<string, unknown>) => ToolResult;
};

export const TOOLS: Record<string, Tool> = {
  audience_summary: {
    about: 'Sessions, watch time, share finished, average seen, and how well playback worked.',
    params: {},
    run: (f) => {
      const r = f.report;
      if (!r.sessions) return { tool: 'audience_summary', facts: [NO_AUDIENCE] };
      const facts: Fact[] = [
        {
          kind: 'measured',
          text: `${r.sessions} sessions saw ${pct(r.averageViewed)} of the film on average, and ${pct(r.completed / r.sessions)} finished it.`,
          data: {
            sessions: r.sessions,
            average_seen: round(r.averageViewed, 3),
            finished: r.completed,
            finished_share: round(r.completed / r.sessions, 3),
            watch_hours: round(r.watchSeconds / 3600, 1),
            startup_p95_ms: r.startupMs.samples ? Math.round(r.startupMs.p95) : null,
            time_spent_loading: round(r.rebufferRatio, 4),
          },
        },
      ];
      const problems = playbackProblems(r);
      facts.push({
        kind: 'measured',
        text: problems.length
          ? problems.map((p) => p.text).join(' ')
          : 'Playback had no problems worth reporting.',
        data: problems,
      });
      return {
        tool: 'audience_summary',
        facts,
        link: { href: '/intelligence', label: 'Open the audience charts' },
      };
    },
  },
  rank_scenes: {
    about: 'Scenes ordered by plays, by repeat plays, or by how many viewers left during them.',
    params: { by: { type: 'string', enum: ['plays', 'repeats', 'left'] } },
    run: (f, { by }) => {
      const rows = sceneList(f);
      if (!rows.length || !f.report.sessions)
        return {
          tool: 'rank_scenes',
          facts: [
            f.report.sessions
              ? { kind: 'measured', text: 'The scenes of this film are not known.', data: [] }
              : NO_AUDIENCE,
          ],
        };
      const key =
        by === 'repeats' ? 'repeat_plays' : by === 'left' ? 'share_who_left' : 'plays_per_viewer';
      const top = [...rows].sort((a, b) => b[key] - a[key]).slice(0, 4);
      const t = top[0]!;
      const what =
        key === 'repeat_plays'
          ? `was replayed most, with ${t.repeat_plays} repeat plays of its seconds`
          : key === 'share_who_left'
            ? `lost the most viewers: ${pct(t.share_who_left)} of those watching`
            : `was played most: ${t.plays_per_viewer} times per viewer`;
      return {
        tool: 'rank_scenes',
        facts: [
          {
            kind: 'measured',
            text: `Scene ${t.scene}, ${clock(t.start)}–${clock(t.end)}, ${what}.`,
            data: { ordered_by: key, scenes: top },
          },
        ],
        link: { href: '/intelligence', label: 'See every scene' },
      };
    },
  },
  replayed_moments: {
    about: 'Moments replayed clearly more than the seconds around them.',
    params: {},
    run: (f) => {
      const found = f.report.spikes.map((s) => ({
        start: s.start,
        end: s.end,
        peak: s.peak,
        times_usual: round(s.size, 1),
        strength: round(s.strength, 1),
        scene: (sceneOf(f, s.peak) ?? -1) + 1 || null,
      }));
      const s = found[0];
      return {
        tool: 'replayed_moments',
        facts: [
          {
            kind: 'measured',
            text: s
              ? `${clock(s.start)}–${clock(s.end)} was played ${s.times_usual} times as often as the seconds around it${s.scene ? `, strongest in scene ${s.scene}` : ''}.`
              : 'No moment was replayed more than chance would explain.',
            data: found,
          },
        ],
        link:
          s && f.simulated ? { href: '/highlights', label: 'Make a highlight of it' } : undefined,
      };
    },
  },
  viewer_drops: {
    about: 'Where viewers stopped watching faster than usual, with what is on screen there.',
    params: {},
    run: (f) => {
      const found = f.report.drops.map((d) => ({
        start: d.start,
        end: d.end,
        share_who_left: round(d.size, 3),
      }));
      const d = found[0];
      const facts: Fact[] = [
        {
          kind: 'measured',
          text: d
            ? `${pct(d.share_who_left)} of the remaining viewers left between ${clock(d.start)} and ${clock(d.end)}.`
            : 'Viewers left at a steady pace, with no place that stands out.',
          data: found,
        },
      ];
      const scene = d && f.shots.find((s) => s.start >= d.start - 1 && s.start <= d.end);
      if (d && scene)
        facts.push({
          kind: 'possible',
          text: `Scene ${scene.index + 1} begins at ${clock(scene.start)}, inside that drop. It may be the reason, but these numbers cannot prove it.`,
          data: { scene: scene.index + 1, starts: round(scene.start) },
        });
      return {
        tool: 'viewer_drops',
        facts,
        link: { href: '/intelligence', label: 'See where viewers left' },
      };
    },
  },
  quality_issues: {
    about:
      'Technical problems found in the file, with time, scene, cause and fix. `copy` is the original or the copy damaged on purpose for the demonstration.',
    params: {
      copy: { type: 'string', enum: ['original', 'damaged'] },
      check: {
        type: 'string',
        enum: ['black', 'freeze', 'silence', 'clipping', 'sync', 'compression'],
      },
    },
    run: (f, args) => {
      if (!f.quality) return { tool: 'quality_issues', facts: [NO_FILE] };
      const copy = args.copy === 'original' ? 'original' : 'damaged';
      const q = f.quality[copy];
      const all = q.issues
        .filter((i) => i.severity !== 'info' && (!args.check || i.check === args.check))
        .map((i) => ({
          problem: i.title,
          severity: i.severity,
          at: i.start === null ? 'whole file' : clock(i.start),
          timecode: i.timecode ?? null,
          scene: (sceneOf(f, i.start) ?? -1) + 1 || null,
          measured: i.detail,
          fix: i.fix,
        }));
      const worst = all.filter((i) => i.severity === 'error');
      const lead = (worst.length ? worst : all).slice(0, 3);
      return {
        tool: 'quality_issues',
        facts: [
          {
            kind: 'verified',
            text: all.length
              ? `The ${copy === 'damaged' ? 'demonstration copy we damaged on purpose' : 'original'} scores ${q.score} of 100. ${lead.map((i) => `${i.problem} ${i.at === 'whole file' ? 'in the whole file' : `at ${i.at}`}${i.scene ? ` in scene ${i.scene}` : ''}: ${i.measured}`).join(' ')}`
              : `No such problem was found in the ${copy} file.`,
            data: {
              copy,
              score: q.score,
              bestScore: 100,
              errors: worst.length,
              warnings: all.length - worst.length,
              issues: all.slice(0, 8),
            },
          },
          ...(all.some((i) => i.problem === 'Black frames' || i.problem === 'Frozen picture')
            ? [
                {
                  kind: 'possible' as const,
                  text: 'Short black or still parts may be fades and title cards. The checker cannot know what was intended.',
                  data: null,
                },
              ]
            : []),
        ],
        link: { href: '/quality-control', label: 'See each problem at its frame' },
      };
    },
  },
  suggest_highlight: {
    about: 'The best section for a highlight of a wanted length, with cuts on shot changes.',
    params: { seconds: { type: 'number', minimum: 4, maximum: 30 } },
    run: (f, args) => {
      const spike = f.report.spikes[0];
      if (!spike)
        return {
          tool: 'suggest_highlight',
          facts: [
            {
              kind: 'measured',
              text: 'No moment stands out, so there is nothing to base a highlight on.',
              data: null,
            },
          ],
        };
      const seconds = Math.min(30, Math.max(4, Number(args.seconds) || 8));
      const h = pickHighlight(f.report, spike, f.shots, { target: seconds });
      return {
        tool: 'suggest_highlight',
        facts: [
          {
            kind: 'measured',
            text: `Use ${clock(h.start)}–${clock(h.end)}. It holds the most replayed moment, which peaks at ${clock(spike.peak)}.`,
            data: {
              start: round(h.start),
              end: round(h.end),
              length: round(h.end - h.start),
              wanted: seconds,
              peak: spike.peak,
              scenes: h.scenes.map((s) => s + 1),
              edges: h.reasons,
            },
          },
        ],
        link: f.simulated ? { href: '/highlights', label: 'Open Smart Highlights' } : undefined,
      };
    },
  },
  picture_check: {
    about: 'Mean brightness of each scene, to find scenes that may need color correction.',
    params: {},
    run: (f) => {
      const levels = f.quality?.original.measured.brightness as Array<[number, number]> | undefined;
      if (!levels || !f.shots.length) return { tool: 'picture_check', facts: [NO_FILE] };
      const rows = f.shots.map((s) => {
        const v = levels.filter(([t]) => t >= s.start && t < s.end).map(([, y]) => y);
        return {
          scene: s.index + 1,
          start: round(s.start),
          brightness: round(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length), 0),
        };
      });
      const usual = [...rows].sort((a, b) => a.brightness - b.brightness)[rows.length >> 1]!
        .brightness;
      const dark = rows
        .filter((r) => r.brightness < usual * 0.7)
        .sort((a, b) => a.brightness - b.brightness);
      return {
        tool: 'picture_check',
        facts: [
          {
            kind: 'verified',
            text: dark.length
              ? `Scene ${dark
                  .map((d) => d.scene)
                  .slice(0, 3)
                  .join(
                    ', ',
                  )} is much darker than the rest. Mean brightness is ${dark[0]!.brightness} on a scale to 255, and the middle scene has ${usual}.`
              : `No scene is much darker than the rest. The middle scene has a mean brightness of ${usual} on a scale to 255.`,
            data: { scale: 255, middle: usual, scenes: rows },
          },
          {
            kind: 'possible',
            text: 'A dark scene may be a choice, such as a night scene or a title card. Look at it before correcting it.',
            data: null,
          },
        ],
        link: { href: '/studio', label: 'Correct it in the Studio' },
      };
    },
  },
  compare_audiences: {
    about: 'Compares how well this film and another one kept their viewers.',
    params: {},
    run: (f) => {
      if (!f.other || !f.report.sessions || !f.other.report.sessions)
        return {
          tool: 'compare_audiences',
          facts: [
            { kind: 'measured', text: 'There is no other audience to compare with.', data: null },
          ],
        };
      const c = compareVideos(f.report, f.other.report);
      return {
        tool: 'compare_audiences',
        facts: [
          {
            kind: 'measured',
            text: `${pct(c.completed.a)} finished here, against ${pct(c.completed.b)} for ${f.other.name}. Halfway through, ${pct(c.marks[1]!.a)} and ${pct(c.marks[1]!.b)} were still watching. ${c.clear ? 'The difference is larger than chance would explain.' : 'A difference this small can be chance.'}`,
            data: {
              this: f.name,
              other: f.other.name,
              finished: { this: round(c.completed.a, 3), other: round(c.completed.b, 3) },
              watching: c.marks.map((m) => ({
                at_share_of_film: m.at,
                this: round(m.a, 3),
                other: round(m.b, 3),
              })),
              larger_than_chance: c.clear,
            },
          },
        ],
        link: { href: '/intelligence', label: 'Compare the curves' },
      };
    },
  },
};

export const toolSpecs = Object.entries(TOOLS).map(([name, t]) => ({
  type: 'function',
  function: {
    name,
    description: t.about,
    parameters: { type: 'object', properties: t.params, additionalProperties: false },
  },
}));

export function runTool(
  film: Film,
  name: string,
  args: string | Record<string, unknown>,
): ToolResult | null {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool) return null;
  let given: Record<string, unknown> = {};
  try {
    const parsed = typeof args === 'string' ? JSON.parse(args || '{}') : args;
    if (parsed && typeof parsed === 'object') given = parsed as Record<string, unknown>;
  } catch {
    // Tools have defaults for everything.
  }
  return tool.run(film, given);
}
