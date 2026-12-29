import { useSyncExternalStore } from 'react';

/** A value that changes many times a second. Only the parts that read it are drawn again. */
export class Live<T> {
  private readers = new Set<() => void>();
  constructor(private value: T) {}
  get = (): T => this.value;
  set(v: T): void {
    if (v === this.value) return;
    this.value = v;
    for (const r of this.readers) r();
  }
  subscribe = (r: () => void): (() => void) => {
    this.readers.add(r);
    return () => this.readers.delete(r);
  };
}
export const useLiveValue = <T>(live: Live<T>): T =>
  useSyncExternalStore(live.subscribe, live.get, live.get);
