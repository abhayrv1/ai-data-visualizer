import type { NextFunction, Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rateLimit } from "./rateLimit";

function call(limiter: ReturnType<typeof rateLimit>, ip: string) {
  const res = { statusCode: 200, body: undefined as unknown, headers: {} as Record<string, unknown> };
  const response = {
    status(code: number) {
      res.statusCode = code;
      return this;
    },
    json(body: unknown) {
      res.body = body;
      return this;
    },
    setHeader(name: string, value: unknown) {
      res.headers[name] = value;
    }
  } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  limiter({ ip } as Request, response, next);
  return { ...res, passed: (next as unknown as ReturnType<typeof vi.fn>).mock.calls.length === 1 };
}

describe("rateLimit", () => {
  afterEach(() => vi.useRealTimers());

  it("allows up to max per window, then 429 with Retry-After", () => {
    vi.useFakeTimers();
    const limiter = rateLimit({ windowMs: 60_000, max: 3, message: "slow down" });
    expect([1, 2, 3].map(() => call(limiter, "1.1.1.1").passed)).toEqual([true, true, true]);
    const blocked = call(limiter, "1.1.1.1");
    expect(blocked.passed).toBe(false);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers["Retry-After"]).toBe(60);
  });

  it("counts each IP separately", () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1, message: "slow down" });
    expect(call(limiter, "1.1.1.1").passed).toBe(true);
    expect(call(limiter, "2.2.2.2").passed).toBe(true);
    expect(call(limiter, "1.1.1.1").passed).toBe(false);
  });

  it("resets after the window", () => {
    vi.useFakeTimers();
    const limiter = rateLimit({ windowMs: 1000, max: 1, message: "slow down" });
    expect(call(limiter, "1.1.1.1").passed).toBe(true);
    expect(call(limiter, "1.1.1.1").passed).toBe(false);
    vi.advanceTimersByTime(1001);
    expect(call(limiter, "1.1.1.1").passed).toBe(true);
  });
});
