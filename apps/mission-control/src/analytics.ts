/**
 * Page views, errors and load times, plus a few product steps, sent to CloudWatch RUM.
 *
 * Only where the server names an app monitor in /api/config: local runs and tests send nothing. No cookies, so each page
 * load is its own session and the counts are steps per day, not one visitor's path. Events carry a name and at most a
 * campaign tag or a referring host: never an email or anything typed. Page views carry the path, such as a public
 * World's address.
 */

type AnalyticsConfig = Readonly<{ appMonitorId: string; region: string }>;

export type ProductStep =
  | "world_created"
  | "device_added"
  | "mate_created"
  | "channel_message_sent"
  | "episode_watched"
  | "episode_downloaded"
  | "agent_connected";

type Recorder = (type: string, data: object) => void;

const waiting: Array<[string, object]> = [];
let recorder: Recorder | undefined;
let started = false;

function send(type: string, data: object): void {
  if (recorder !== undefined) {
    try { recorder(type, data); } catch { /* analytics never breaks the page */ }
  } else if (waiting.length < 50) {
    waiting.push([type, data]);
  }
}

/** Records one product step. A no-op until (and unless) analytics is configured. */
export function track(step: ProductStep): void {
  send(`animates.${step}`, {});
}

/** The campaign tag and referring host a visitor arrived with, or nothing for a move within the site. */
export function arrival(href: string, referrer: string): Readonly<{ ref?: string; from: string }> | undefined {
  const here = new URL(href);
  // Coming back from a sign-in link is a return, not an arrival.
  if (here.searchParams.has("code") || here.searchParams.has("token_hash") || here.hash.includes("access_token=")) return undefined;
  let from = "direct";
  if (referrer !== "") {
    try {
      const host = new URL(referrer).host;
      if (host === here.host) return undefined;
      from = host;
    } catch { /* an unreadable referrer counts as direct */ }
  }
  const ref = here.searchParams.get("ref")?.trim().slice(0, 40).toLowerCase();
  return ref ? { ref, from } : { from };
}

/** Starts reporting, once, when the server has an app monitor. Called at boot; never throws. */
export function startAnalytics(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  // Read before the app rewrites the address.
  const landed = arrival(window.location.href, document.referrer);
  if (landed !== undefined) send("animates.landed", landed);
  void (async () => {
    const response = await fetch("/api/config");
    if (!response.ok) return;
    const config = (await response.json() as { analytics?: AnalyticsConfig }).analytics;
    if (config === undefined) {
      waiting.length = 0;
      return;
    }
    const { AwsRum } = await import("aws-rum-web");
    const rum = new AwsRum(config.appMonitorId, "1.0.0", config.region, {
      sessionSampleRate: 1,
      allowCookies: false,
      signing: false,
      // Signed links to episodes, clips and pictures stay out of the reports.
      recordResourceUrl: false,
      telemetries: ["errors", "performance"],
      endpoint: `https://dataplane.rum.${config.region}.amazonaws.com`,
      enableXRay: false,
    });
    recorder = (type, data) => rum.recordEvent(type, data);
    for (const [type, data] of waiting.splice(0)) send(type, data);
  })().catch(() => { waiting.length = 0; });
}
