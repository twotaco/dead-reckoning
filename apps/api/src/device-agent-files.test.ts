import { describe, expect, it } from "vitest";
import { createApi } from "./app.js";

describe("device agent files", () => {
  const api = createApi({
    publicOrigin: "https://animates.test",
    deviceAgent: {
      installer: "curl __ANIMATES_ORIGIN__/api/controller/agent.py",
      agent: "print('agent')",
      modules: { "return_home.py": "print('return home')", "device_driver.py": "print('driver')" },
    },
  });

  it("serves a companion module by its listed name", async () => {
    const reply = await api.inject({ method: "GET", url: "/api/controller/agent/return_home.py" });
    expect(reply.statusCode).toBe(200);
    expect(reply.headers["content-type"]).toContain("text/x-python");
    expect(reply.body).toBe("print('return home')");
  });

  it("serves nothing that isn't listed", async () => {
    for (const name of ["roomba_960_driver.py", "animates_agent.py", "..%2Fserver.ts", "constructor", "toString"]) {
      const reply = await api.inject({ method: "GET", url: `/api/controller/agent/${name}` });
      expect(reply.statusCode, name).toBe(404);
    }
  });

  it("still serves the agent and the installer", async () => {
    expect((await api.inject({ method: "GET", url: "/api/controller/agent.py" })).body).toBe("print('agent')");
    expect((await api.inject({ method: "GET", url: "/pi" })).body).toBe("curl https://animates.test/api/controller/agent.py");
  });
});
