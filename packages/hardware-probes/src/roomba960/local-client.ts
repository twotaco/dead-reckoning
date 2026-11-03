import { constants } from "node:crypto";
import { connect, type IClientOptions, type MqttClient, type Packet } from "mqtt";
import type { RoombaPrivateConnection, RoombaProbeClient } from "./probe.js";

function parseReportedState(packet: Packet): Record<string, unknown> | undefined {
  if (!("payload" in packet) || !packet.payload) return undefined;
  try {
    const decoded: unknown = JSON.parse(packet.payload.toString());
    if (!decoded || typeof decoded !== "object") return undefined;
    const state = (decoded as Record<string, unknown>).state;
    if (!state || typeof state !== "object") return undefined;
    const reported = (state as Record<string, unknown>).reported;
    return reported && typeof reported === "object" ? reported as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

export class NarrowRoombaLocalClient implements RoombaProbeClient {
  readonly #client: MqttClient;
  readonly #connected: Promise<void>;
  #robotState: Record<string, unknown> = {};
  #ended = false;

  constructor(connection: RoombaPrivateConnection) {
    const options: IClientOptions & { ciphers: string; secureOptions?: number } = {
      port: 8883,
      clientId: connection.blid,
      username: connection.blid,
      password: connection.password,
      protocolId: "MQTT",
      protocolVersion: 4,
      clean: false,
      rejectUnauthorized: false,
      reconnectPeriod: 0,
      resubscribe: false,
      queueQoSZero: false,
      connectTimeout: 8_000,
      ciphers: "AES128-SHA256",
      ...(constants.SSL_OP_LEGACY_SERVER_CONNECT
        ? { secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT }
        : {}),
    };
    this.#client = connect(`mqtts://${connection.ip}`, options);
    this.#client.on("packetreceive", (packet) => {
      const reported = parseReportedState(packet);
      if (reported) this.#robotState = { ...this.#robotState, ...reported };
    });
    this.#connected = new Promise((resolve, reject) => {
      const onConnect = (): void => {
        cleanup();
        resolve();
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const cleanup = (): void => {
        this.#client.removeListener("connect", onConnect);
        this.#client.removeListener("error", onError);
      };
      this.#client.once("connect", onConnect);
      this.#client.once("error", onError);
    });
    // MQTT errors after initial connection are observed by operation timeouts and must not crash the process.
    this.#client.on("error", () => undefined);
  }

  async getRobotState(): Promise<Record<string, unknown>> {
    await this.#connected;
    if (Object.keys(this.#robotState).length > 0) return { ...this.#robotState };
    return new Promise((resolve, reject) => {
      const onPacket = (packet: Packet): void => {
        const reported = parseReportedState(packet);
        if (!reported || Object.keys(reported).length === 0) return;
        cleanup();
        resolve({ ...this.#robotState, ...reported });
      };
      const onClose = (): void => {
        cleanup();
        reject(new Error("Connection closed before state arrived"));
      };
      const cleanup = (): void => {
        this.#client.removeListener("packetreceive", onPacket);
        this.#client.removeListener("close", onClose);
      };
      this.#client.on("packetreceive", onPacket);
      this.#client.once("close", onClose);
    });
  }

  async start(): Promise<unknown> {
    return this.#publishCommand("start");
  }

  async stop(): Promise<unknown> {
    return this.#publishCommand("stop");
  }

  async end(): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    await this.#client.endAsync(true);
  }

  async #publishCommand(command: "start" | "stop"): Promise<{ transmittedToLocalClient: true }> {
    await this.#connected;
    const payload = JSON.stringify({
      command,
      time: Math.floor(Date.now() / 1_000),
      initiator: "localApp",
    });
    await this.#client.publishAsync("cmd", payload, { qos: 0, retain: false });
    return { transmittedToLocalClient: true };
  }
}

export function createNarrowRoombaLocalClient(connection: RoombaPrivateConnection): RoombaProbeClient {
  return new NarrowRoombaLocalClient(connection);
}
