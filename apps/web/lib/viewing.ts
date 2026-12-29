import { Aggregator } from '@streampulse/analytics';
import { CATALOG, type WatchEvent } from '@streampulse/shared';

const KEY = 'streampulse.viewing';
const KEEP = 2_000;

/** What this browser played. It never leaves the browser unless a server is connected. */
export function loadViewing(): WatchEvent[] {
  try {
    const events = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(events) ? events : [];
  } catch {
    return [];
  }
}

export function saveViewing(events: WatchEvent[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(events.slice(-KEEP)));
  } catch {
    // Storage is full or blocked. The numbers still work until the page is closed.
  }
}

export function clearViewing(): void {
  localStorage.removeItem(KEY);
}

/** A random id for this browser. It says nothing about the person. */
export function viewerId(): string {
  try {
    const known = localStorage.getItem('streampulse.viewer');
    if (known) return known;
    const fresh = `v-${crypto.randomUUID()}`;
    localStorage.setItem('streampulse.viewer', fresh);
    return fresh;
  } catch {
    return `v-${crypto.randomUUID()}`;
  }
}

export const newAggregator = (origin: 'live' | 'simulation'): Aggregator =>
  new Aggregator(origin, () => CATALOG);
