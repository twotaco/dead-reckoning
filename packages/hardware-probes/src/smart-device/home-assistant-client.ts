import type { SmartDeviceCommandClient, SmartDevicePrivateConfiguration } from "./probe.js";

function serviceUrl(baseUrl: string, service: "turn_on" | "turn_off", entityId: string): URL {
  const domain = entityId.split(".", 1)[0];
  const base = new URL(baseUrl);
  return new URL(`/api/services/${domain}/${service}`, base);
}

export class HomeAssistantSmartDeviceClient implements SmartDeviceCommandClient {
  readonly #configuration: SmartDevicePrivateConfiguration;
  readonly #timeoutMs: number;

  constructor(configuration: SmartDevicePrivateConfiguration, timeoutMs: number) {
    this.#configuration = configuration;
    this.#timeoutMs = timeoutMs;
  }

  turnOn(signal?: AbortSignal): Promise<void> {
    return this.#send("turn_on", signal);
  }

  turnOff(signal?: AbortSignal): Promise<void> {
    return this.#send("turn_off", signal);
  }

  async #send(service: "turn_on" | "turn_off", signal?: AbortSignal): Promise<void> {
    const timeoutSignal = AbortSignal.timeout(this.#timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const response = await fetch(
      serviceUrl(this.#configuration.baseUrl, service, this.#configuration.entityId),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.#configuration.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ entity_id: this.#configuration.entityId }),
        signal: combinedSignal,
      },
    );
    if (!response.ok) {
      throw new Error("Home Assistant rejected the bounded service request");
    }
  }
}
