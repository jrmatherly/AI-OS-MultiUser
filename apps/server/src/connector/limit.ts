// shortcut: counts live in this process, so the limit is per replica; move to the database when a second replica exists.

/** At most `max` takes per key in each fixed window of `windowMs`. */
export function createLimiter(opts: {
  max: number;
  windowMs: number;
  now: () => number;
}): { take(key: string): boolean } {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    take(key) {
      const t = opts.now();
      let w = windows.get(key);
      if (w === undefined || t - w.start >= opts.windowMs) {
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      if (w.count >= opts.max) return false;
      w.count += 1;
      return true;
    },
  };
}
