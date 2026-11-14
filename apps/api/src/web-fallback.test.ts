import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { servesWebApp } from "./web-fallback.js";

describe("web app fallback", () => {
  it("serves the page for unknown browser paths only", () => {
    expect(servesWebApp("GET", "/worlds/abc")).toBe(true);
    expect(servesWebApp("POST", "/worlds/abc")).toBe(false);
    expect(servesWebApp("GET", "/api/nothing")).toBe(false);
  });

  it("never serves the page under /.well-known/", () => {
    for (const url of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp", "/.well-known/"]) {
      expect(servesWebApp("GET", url), url).toBe(false);
    }
  });

  it("answers a discovery GET with a JSON 404 through the real not-found handler", async () => {
    const app = Fastify();
    app.setNotFoundHandler((request, reply) =>
      servesWebApp(request.method, request.url)
        ? reply.type("text/html").send("<html>app</html>")
        : reply.code(404).send({ status: "error", message: "Not found." }),
    );
    const found = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    expect(found.statusCode).toBe(404);
    expect(found.headers["content-type"]).toContain("application/json");
    expect(found.json()).toEqual({ status: "error", message: "Not found." });
    expect((await app.inject({ method: "GET", url: "/worlds/x" })).body).toContain("<html>");
  });
});
