'use client';
import { type Effects, GROUPS, type Param } from '@streampulse/effects';
import { Pipette, RotateCcw, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { LOOKS, type NamedLut } from '../../lib/studio/presets';
import type { Clip, Media, TextSpec } from '../../lib/studio/project';
import { rateLabel } from '../../lib/studio/timecode';
import { Button, Segments } from '../ui';

export interface InspectorProps {
  clip: Clip | null;
  media?: Media;
  luts: NamedLut[];
  picking: boolean;
  scenes: boolean;
  onChange: (patch: Partial<Clip>, key: string) => void;
  onSettle: () => void;
  onSpeed: (speed: number) => void;
  onPick: () => void;
  onLut: (file: File) => void;
  onSplitScenes: () => void;
}
type Tab = 'clip' | 'effects' | 'text';

export function Inspector(p: InspectorProps) {
  const [tab, setTab] = useState<Tab>('effects');
  const c = p.clip;
  if (!c)
    return (
      <p className="p-5 text-sm leading-relaxed text-ink2">
        Select a clip on the timeline to change its speed, color and effects.
      </p>
    );
  const shown: Tab = tab === 'text' && c.kind !== 'text' ? 'clip' : tab;
  return (
    <div>
      <div className="sticky top-0 z-10 border-b border-line bg-panel px-3 py-2.5">
        <Segments
          label="Settings"
          value={shown}
          onChange={setTab}
          options={[
            { id: 'effects', label: 'Effects' },
            { id: 'clip', label: 'Clip' },
            ...(c.kind === 'text' ? [{ id: 'text' as const, label: 'Text' }] : []),
          ]}
        />
      </div>
      <div className="p-4">
        {shown === 'effects' && <EffectsTab {...p} clip={c} />}
        {shown === 'clip' && <ClipTab {...p} clip={c} />}
        {shown === 'text' && c.text && (
          <TextTab
            text={c.text}
            onChange={(t, k) => p.onChange({ text: t }, k)}
            onSettle={p.onSettle}
          />
        )}
      </div>
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  normal,
  unit,
  onChange,
  onSettle,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  normal: number;
  unit?: string;
  onChange: (v: number) => void;
  onSettle: () => void;
}) {
  const changed = Math.abs(value - normal) > 1e-9;
  return (
    <div className="py-1.5">
      <div className="flex min-h-6 items-center justify-between gap-2 text-[13px]">
        <span className={changed ? 'text-ink' : 'text-ink2'}>{label}</span>
        <span className="flex items-center gap-1">
          {changed && (
            <button
              type="button"
              aria-label={`Reset ${label}`}
              title="Reset"
              onClick={() => {
                onChange(normal);
                onSettle();
              }}
              className="grid h-6 w-6 place-items-center rounded text-ink3 hover:bg-panel2 hover:text-ink"
            >
              <RotateCcw size={12} />
            </button>
          )}
          <span className="font-mono text-xs tabular-nums text-ink2">
            {Number(value.toFixed(2))}
            {unit && unit.length < 7 ? ` ${unit}` : ''}
          </span>
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onSettle}
        onKeyUp={onSettle}
        className="block w-full accent-accent"
      />
    </div>
  );
}

const hex = (c: readonly number[]) =>
  `#${c
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
export const rgb = (h: string) =>
  [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];

function EffectsTab({
  clip: c,
  luts,
  picking,
  onChange,
  onSettle,
  onPick,
  onLut,
}: InspectorProps & { clip: Clip }) {
  const file = useRef<HTMLInputElement>(null);
  const set = (more: Effects, key: string) => onChange({ effects: { ...c.effects, ...more } }, key);
  const slider = (q: Param) => (
    <Slider
      key={q.id}
      label={q.label}
      value={c.effects[q.id] ?? q.default}
      min={q.min}
      max={q.max}
      step={q.step}
      normal={q.default}
      unit={q.unit}
      onChange={(v) => set({ [q.id]: v }, `fx-${q.id}`)}
      onSettle={onSettle}
    />
  );
  const toggle = (id: 'key_on' | 'key_view', label: string) => (
    <label key={id} className="flex min-h-9 items-center gap-2 text-[13px]">
      <input
        type="checkbox"
        className="accent-accent"
        checked={(c.effects[id] ?? 0) > 0.5}
        onChange={(e) => {
          set(
            {
              [id]: e.target.checked ? 1 : 0,
              ...(id === 'key_on' && !c.effects.key_color ? { key_color: [0, 0.6, 0.21] } : {}),
            },
            id,
          );
          onSettle();
        }}
      />
      {label}
    </label>
  );
  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 text-[13px] font-semibold">Looks</h3>
        <div className="flex flex-wrap gap-1.5">
          {LOOKS.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => {
                // Keeps the green screen, which has nothing to do with the look.
                const kept = Object.fromEntries(
                  Object.entries(c.effects).filter(([k]) => k.startsWith('key_')),
                );
                onChange({ effects: { ...kept, ...l.effects } }, `look-${l.id}`);
                onSettle();
              }}
              className="min-h-8 rounded-md border border-line px-2.5 text-xs text-ink2 hover:border-ink3 hover:text-ink"
            >
              {l.label}
            </button>
          ))}
        </div>
        {Object.keys(c.effects).length > 0 && (
          <Button
            small
            look="quiet"
            className="mt-2"
            onClick={() => {
              onChange({ effects: {} }, 'fx-clear');
              onSettle();
            }}
          >
            <RotateCcw size={13} aria-hidden="true" /> Remove all effects
          </Button>
        )}
      </section>
      {GROUPS.map((g) => (
        <details
          key={g.id}
          open={g.id === 'color' || g.params.some((q) => c.effects[q.id] !== undefined)}
          className="border-t border-line pt-3"
        >
          <summary className="cursor-pointer text-[13px] font-semibold">{g.label}</summary>
          <div className="mt-2">
            {g.id === 'key' ? (
              <>
                {toggle('key_on', 'Remove the screen color')}
                {(c.effects.key_on ?? 0) > 0.5 && (
                  <>
                    <div className="flex items-center gap-2 py-1">
                      <input
                        type="color"
                        aria-label="Screen color"
                        value={hex(c.effects.key_color ?? [0, 1, 0])}
                        onChange={(e) => set({ key_color: rgb(e.target.value) }, 'key-color')}
                        className="h-9 w-12 rounded border border-line bg-bg"
                      />
                      <Button small look={picking ? 'main' : 'plain'} onClick={onPick}>
                        <Pipette size={14} aria-hidden="true" />{' '}
                        {picking ? 'Click the picture' : 'Pick from the picture'}
                      </Button>
                    </div>
                    {g.params.filter((q) => q.id !== 'key_on' && q.id !== 'key_view').map(slider)}
                    {toggle('key_view', 'Show the matte')}
                  </>
                )}
              </>
            ) : (
              g.params.filter((q) => q.id !== 'lut_amount').map(slider)
            )}
            {g.id === 'color' && (
              <div className="mt-2 border-t border-line pt-3">
                <label className="block text-[13px] text-ink2">
                  LUT
                  <select
                    value={c.effects.lut ?? ''}
                    onChange={(e) => {
                      set(
                        e.target.value
                          ? { lut: e.target.value, lut_amount: c.effects.lut_amount || 1 }
                          : { lut: undefined, lut_amount: 0 },
                        'lut',
                      );
                      onSettle();
                    }}
                    className="mt-1 block min-h-9 w-full rounded-lg border border-line bg-bg px-2.5 text-[13px] text-ink"
                  >
                    <option value="">None</option>
                    {luts.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                {c.effects.lut && slider(g.params.find((q) => q.id === 'lut_amount')!)}
                <input
                  ref={file}
                  type="file"
                  accept=".cube"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) onLut(f);
                  }}
                />
                <Button small look="quiet" className="mt-1" onClick={() => file.current?.click()}>
                  <Upload size={13} aria-hidden="true" /> Open a .cube file
                </Button>
              </div>
            )}
          </div>
        </details>
      ))}
    </div>
  );
}

function ClipTab({
  clip: c,
  media,
  scenes,
  onChange,
  onSettle,
  onSpeed,
  onSplitScenes,
}: InspectorProps & { clip: Clip }) {
  const p = c.placement;
  const place = (more: Partial<typeof p>, key: string) =>
    onChange({ placement: { ...p, ...more } }, key);
  const crop = (i: 0 | 1 | 2 | 3, v: number) => {
    const next = [...p.crop] as typeof p.crop;
    next[i] =
      i < 2
        ? Math.min(v, next[(i + 2) as 2 | 3] - 0.05)
        : Math.max(1 - v, next[(i - 2) as 0 | 1] + 0.05);
    place({ crop: next }, `crop-${i}`);
  };
  const one = { onSettle, step: 0.01 };
  return (
    <div className="space-y-4">
      {media && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-ink3">File</dt>
          <dd className="truncate">{media.name}</dd>
          <dt className="text-ink3">Picture</dt>
          <dd>
            {media.width > 0 ? `${media.width} × ${media.height}` : 'None'}
            {media.width > 0 && `, ${rateLabel(media.fps)} fps${media.uneven ? ', uneven' : ''}`}
          </dd>
          <dt className="text-ink3">First frame</dt>
          <dd className="font-mono text-xs leading-5">{c.source_in}</dd>
        </dl>
      )}
      {media?.uneven && (
        <p className="text-[13px] leading-snug text-warn">
          The frames of this file are not evenly spaced, so frame numbers in the browser are close,
          not exact. The media service makes an even copy.
        </p>
      )}
      {c.kind === 'media' && (
        <div>
          <Slider
            label="Speed"
            unit="×"
            value={c.speed}
            min={0.25}
            max={4}
            normal={1}
            onChange={onSpeed}
            onSettle={onSettle}
            step={0.05}
          />
          {media?.audio && (
            <Slider
              label="Volume"
              value={c.volume}
              min={0}
              max={2}
              normal={1}
              onChange={(volume) => onChange({ volume }, 'volume')}
              {...one}
            />
          )}
          {scenes && (
            <Button small className="mt-2" onClick={onSplitScenes}>
              Split at every scene change
            </Button>
          )}
        </div>
      )}
      <div className="border-t border-line pt-3">
        <Slider
          label="Opacity"
          value={c.opacity}
          min={0}
          max={1}
          normal={1}
          onChange={(opacity) => onChange({ opacity }, 'opacity')}
          {...one}
        />
        <Slider
          label="Size"
          unit="×"
          value={p.scale}
          min={0.1}
          max={4}
          normal={1}
          onChange={(scale) => place({ scale }, 'scale')}
          {...one}
        />
        <Slider
          label="Left to right"
          value={p.position[0]}
          min={-0.5}
          max={1.5}
          normal={0.5}
          onChange={(x) => place({ position: [x, p.position[1]] }, 'x')}
          {...one}
        />
        <Slider
          label="Top to bottom"
          value={p.position[1]}
          min={-0.5}
          max={1.5}
          normal={0.5}
          onChange={(y) => place({ position: [p.position[0], y] }, 'y')}
          {...one}
        />
        <Slider
          label="Rotation"
          unit="°"
          value={(p.angle * 180) / Math.PI}
          min={-180}
          max={180}
          normal={0}
          onChange={(a) => place({ angle: (a * Math.PI) / 180 }, 'angle')}
          onSettle={onSettle}
          step={1}
        />
      </div>
      {c.kind === 'media' && (
        <div className="border-t border-line pt-3">
          <label className="flex min-h-9 items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              className="accent-accent"
              checked={p.cover}
              onChange={(e) => {
                place({ cover: e.target.checked }, 'cover');
                onSettle();
              }}
            />
            Fill the frame, without bars
          </label>
          {(['Crop left', 'Crop top', 'Crop right', 'Crop bottom'] as const).map((label, i) => (
            <Slider
              key={label}
              label={label}
              value={i < 2 ? p.crop[i as 0 | 1] : 1 - p.crop[i as 2 | 3]}
              min={0}
              max={0.9}
              normal={0}
              onChange={(v) => crop(i as 0 | 1 | 2 | 3, v)}
              {...one}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function TextTab({
  text: t,
  onChange,
  onSettle,
}: {
  text: TextSpec;
  onChange: (t: TextSpec, key: string) => void;
  onSettle: () => void;
}) {
  const field = 'mt-1 block w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink';
  const set = (more: Partial<TextSpec>, key: string) => onChange({ ...t, ...more }, key);
  const usual = { title: 0.5, lower_third: 0.76, caption: 0.86 }[t.style];
  return (
    <div className="space-y-4 text-[13px] text-ink2">
      <label className="block">
        Text
        <textarea
          rows={2}
          maxLength={300}
          value={t.text}
          onChange={(e) => set({ text: e.target.value }, 'text')}
          onBlur={onSettle}
          className={field}
        />
      </label>
      {t.style !== 'caption' && (
        <label className="block">
          Second line
          <input
            maxLength={300}
            value={t.sub}
            onChange={(e) => set({ sub: e.target.value }, 'sub')}
            onBlur={onSettle}
            className={field}
          />
        </label>
      )}
      <label className="block">
        Kind
        <select
          value={t.style}
          onChange={(e) => set({ style: e.target.value as TextSpec['style'], y: null }, 'style')}
          className={field}
        >
          <option value="title">Title</option>
          <option value="lower_third">Lower third</option>
          <option value="caption">Caption</option>
        </select>
      </label>
      <label className="block">
        Movement
        <select
          value={t.animate}
          onChange={(e) => set({ animate: e.target.value as TextSpec['animate'] }, 'animate')}
          className={field}
        >
          <option value="none">None</option>
          <option value="fade">Fade</option>
          <option value="slide">Slide in</option>
        </select>
      </label>
      <div className="flex gap-6">
        <label>
          Color
          <input
            type="color"
            value={t.color}
            onChange={(e) => set({ color: e.target.value }, 'color')}
            className="mt-1 block h-9 w-14 rounded border border-line bg-bg"
          />
        </label>
        {t.style === 'lower_third' && (
          <label>
            Bar
            <input
              type="color"
              value={t.accent}
              onChange={(e) => set({ accent: e.target.value }, 'accent')}
              className="mt-1 block h-9 w-14 rounded border border-line bg-bg"
            />
          </label>
        )}
      </div>
      <Slider
        label="Size"
        value={t.size}
        min={0.3}
        max={3}
        step={0.05}
        normal={1}
        onChange={(size) => set({ size }, 'size')}
        onSettle={onSettle}
      />
      <Slider
        label="Height on screen"
        value={t.y ?? usual}
        min={0}
        max={1}
        step={0.01}
        normal={usual}
        onChange={(y) => set({ y }, 'ty')}
        onSettle={onSettle}
      />
    </div>
  );
}
