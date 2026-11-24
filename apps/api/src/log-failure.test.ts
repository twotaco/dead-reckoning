import { afterEach, describe, expect, it, vi } from "vitest";
import { logFailure } from "./app.js";

describe("a temporarily unavailable answer is traced in the server's log", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("says where it failed, the error's kind and message, and a database code when there is one", () => {
    const lines: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => { lines.push(line); });
    logFailure("gateway", Object.assign(new Error("timeout exceeded when trying to connect"), { code: "ETIMEDOUT" }));
    logFailure("board", new TypeError("x is undefined"));
    logFailure("worlds", "plain");
    expect(lines).toEqual([
      "[api/gateway] Error: timeout exceeded when trying to connect (ETIMEDOUT)",
      "[api/board] TypeError: x is undefined",
      "[api/worlds] plain",
    ]);
  });
});
