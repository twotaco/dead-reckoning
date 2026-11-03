import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { HomeAssistantSmartDeviceClient } from "./home-assistant-client.js";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("HomeAssistantSmartDeviceClient", () => {
  it("sends exactly one scoped service request for each declared transition", async () => {
    const requests: Array<{ url: string; authorization: string; body: string }> = [];
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => { body += chunk; });
      request.on("end", () => {
        requests.push({
          url: request.url ?? "",
          authorization: String(request.headers.authorization),
          body,
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end("[]");
      });
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP test server");

    const client = new HomeAssistantSmartDeviceClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      token: "private-test-token",
      entityId: "switch.test_light",
    }, 1_000);
    await client.turnOn();
    await client.turnOff();

    expect(requests).toEqual([
      {
        url: "/api/services/switch/turn_on",
        authorization: "Bearer private-test-token",
        body: JSON.stringify({ entity_id: "switch.test_light" }),
      },
      {
        url: "/api/services/switch/turn_off",
        authorization: "Bearer private-test-token",
        body: JSON.stringify({ entity_id: "switch.test_light" }),
      },
    ]);
  });

  it("fails closed when Home Assistant rejects a service request", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(403);
      response.end();
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP test server");

    const client = new HomeAssistantSmartDeviceClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      token: "private-test-token",
      entityId: "light.test_light",
    }, 1_000);

    await expect(client.turnOn()).rejects.toThrow("rejected");
  });
});
