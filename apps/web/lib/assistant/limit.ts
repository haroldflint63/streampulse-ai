/** A small limit for each address. It counts per server instance, which is enough to stop a loop. */
const seen = new Map<string, number[]>();

export function allowed(req: Request, perMinute = 20, now = Date.now()): boolean {
  const who = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  const recent = (seen.get(who) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= perMinute) return false;
  recent.push(now);
  if (seen.size > 5_000) seen.clear();
  seen.set(who, recent);
  return true;
}
