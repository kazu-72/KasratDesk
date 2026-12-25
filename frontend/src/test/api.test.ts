import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";

describe("member deletion API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("does not simulate device removal from Demo Mode when the local engine is unreachable", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetch);

    await expect(api.deleteMember(9999, true)).rejects.toThrow(
      "Local engine on port 5000 is not reachable",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toMatch(/\/api\/health$/);
  });

  it("checks the engine without replaying a failed device command", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ engine: "local-flask" }) });
    vi.stubGlobal("fetch", fetch);
    await expect(api.testDevice(1)).rejects.toThrow("Check the result before retrying");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toMatch(/\/api\/health$/);
  });

  it("reports an aborted user action as a timeout, not an unreachable engine", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    vi.stubGlobal("fetch", fetch);

    const result = expect(api.testDevice(1)).rejects.toThrow(
      "Request timed out — the local engine is still running or the RS9n did not respond in time",
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
