import type { NextFunction, Request, Response } from "express";

/*
 * Tiny fixed-window rate limiter, per client IP, in memory.
 *
 * Used on the connection endpoints: without it, our server could be used to guess
 * database passwords quickly (each attempt is a real login on someone's database).
 * In-memory is enough for one server process; several instances would need a
 * shared store (e.g. Redis).
 */
export function rateLimit(options: { windowMs: number; max: number; message: string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip ?? "unknown";
    let entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      hits.set(key, entry);
    }
    entry.count++;

    // Forget old windows now and then so the map can't grow forever.
    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    }

    if (entry.count > options.max) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      res.status(429).json({ success: false, code: "rate_limited", message: options.message });
      return;
    }
    next();
  };
}
