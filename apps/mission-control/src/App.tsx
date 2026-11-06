import { useEffect, useState, type FormEvent } from "react";

import { currentAccessToken, supabaseClient } from "./session.js";

export type ContentLabel = "FACT" | "CHARACTER INTERPRETATION" | "SPECULATION";

export type MissionControlView = Readonly<{
  status: "ready" | "unavailable";
  authentication: "authenticated" | "local_fixture";
  message?: string;
  observationSources: Readonly<{
    live: Readonly<{
      status: "available" | "unavailable" | "unverified";
      label: "GENUINE PHYSICAL OBSERVATION" | "LIVE OBSERVATION UNAVAILABLE" | "LIVE OBSERVATION UNVERIFIED";
      reason: string;
      selectedCapability: Readonly<{
        installedDeviceId: string;
        capability: string;
        probe: string;
      }> | null;
    }>;
    development: Readonly<{
      enabled: boolean;
      label: "DETERMINISTIC FAKE INPUT";
      countsAsGenuinePhysicalObservation: false;
    }>;
  }>;
  mates: readonly Readonly<{
    id: string;
    name: string;
    identitySummary: string;
    personalityTraits: readonly string[];
    recurringConcerns: readonly string[];
    embodiment: Readonly<{
      label: string;
      status: "available" | "unavailable" | "unverified";
      reason: string;
    }>;
    continuity: Readonly<{
      beliefs: readonly Readonly<{ summary: string; disposition: string; reason: string }>[];
      goals: readonly Readonly<{ summary: string; status: string; reason: string }>[];
      relationships: readonly Readonly<{ summary: string; reason: string }>[];
      memories: readonly Readonly<{ title: string; createdAt: string }>[];
    }>;
  }>[];
  observation?: Readonly<{
    id: string;
    label: "FACT";
    inputKind: "genuine_physical" | "deterministic_fixture";
    inputLabel: "GENUINE PHYSICAL OBSERVATION" | "DETERMINISTIC FAKE INPUT";
    countsAsGenuinePhysicalObservation: boolean;
    summary: string;
    observationType: string;
    facts: readonly Readonly<{ name: string; value: string | number | boolean | null; unit?: string }>[];
    source: Readonly<{
      providerId: string;
      providerKind: "installed_device" | "external_source";
      providerAlias: string;
      sourceIdentity: string;
      sourceTimeStatus: "available" | "unavailable";
      sourceTime?: string;
      receivedAt: string;
    }>;
  }>;
  responses: readonly Readonly<{
    mateId: string;
    mateName: string;
    content: readonly Readonly<{
      text: string;
      label: ContentLabel;
      citations: readonly string[];
    }>[];
  }>[];
  continuityDecisions: readonly Readonly<{
    mateId: string;
    mateName: string;
    kind: "belief_updated" | "unchanged";
    reason: string;
  }>[];
}>;

export type MissionControlScreenState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "error"; message: string }>
  | Readonly<{ kind: "loaded"; view: MissionControlView }>;

export interface MissionControlApiClient {
  load(): Promise<MissionControlView>;
  submitObservation(summary: string): Promise<MissionControlView>;
}

export function createMissionControlApiClient(
  fetcher: typeof fetch = fetch,
  accessToken: () => string | undefined = browserAccessToken,
): MissionControlApiClient {
  async function request(path: string, init?: RequestInit): Promise<MissionControlView> {
    if (typeof window !== "undefined" && fetcher === fetch) await supabaseClient();
    const token = accessToken();
    const response = await fetcher(path, {
      ...init,
      headers: {
        ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
    });
    if (!response.ok) {
      let message = "Mission Control request failed";
      try {
        const body = await response.json() as { message?: unknown };
        if (typeof body.message === "string") message = body.message;
      } catch {
        // The safe generic message is retained for malformed upstream responses.
      }
      throw new Error(message);
    }
    return response.json() as Promise<MissionControlView>;
  }

  return {
    load: () => request("/api/mission-control"),
    submitObservation: (summary) => request("/api/observations", {
      method: "POST",
      body: JSON.stringify({ summary }),
    }),
  };
}

const defaultClient = createMissionControlApiClient();

export function App({
  initialState,
  client = defaultClient,
}: Readonly<{
  initialState?: MissionControlScreenState;
  client?: MissionControlApiClient;
}>) {
  const [screen, setScreen] = useState<MissionControlScreenState>(
    initialState ?? { kind: "loading" },
  );
  const [summary, setSummary] = useState("");
  const [submissionError, setSubmissionError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (initialState !== undefined) return;
    let active = true;
    client.load().then(
      (view) => { if (active) setScreen({ kind: "loaded", view }); },
      (error: unknown) => {
        if (active) setScreen({ kind: "error", message: errorMessage(error) });
      },
    );
    return () => { active = false; };
  }, [client, initialState]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const observation = summary.trim();
    if (observation.length === 0) {
      setSubmissionError("Enter a factual observation before submitting.");
      return;
    }
    setSubmitting(true);
    setSubmissionError(undefined);
    try {
      const view = await client.submitObservation(observation);
      setScreen({ kind: "loaded", view });
      setSummary("");
    } catch (error) {
      setSubmissionError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main>
      <header className="masthead">
        <div>
          <p className="eyebrow">Living-device society</p>
          <h1>Dead Reckoning</h1>
        </div>
        <p className="system-mark">Mission Control / Local Case Desk</p>
      </header>

      {screen.kind === "loading" && (
        <section className="notice" aria-live="polite">
          <strong>LOADING</strong>
          <p>Restoring the seeded Mates and latest verified observation.</p>
        </section>
      )}

      {screen.kind === "error" && (
        <section className="notice notice-error" role="alert">
          <strong>ERROR</strong>
          <p>{screen.message}</p>
          <p>Character continuity and observations are unavailable.</p>
        </section>
      )}

      {screen.kind === "loaded" && (
        <>
          <div className="status-line">
            <span>Boundary: {screen.view.authentication === "authenticated" ? "Authenticated" : "Deterministic local fixture"}</span>
            <span>Live observation: {screen.view.observationSources.live.status.toUpperCase()}</span>
            <span>Displayed evidence: {screen.view.observation === undefined
              ? "Unavailable"
              : screen.view.observation.countsAsGenuinePhysicalObservation
                ? "Genuine physical"
                : "Deterministic fake"}</span>
          </div>

          <section aria-labelledby="society-title">
            <div className="section-heading">
              <p className="section-number">01</p>
              <h2 id="society-title">Active Mates</h2>
            </div>
            <div className="mate-grid">
              {screen.view.mates.map((mate) => (
                <article className="mate-card" key={mate.id}>
                  <p className="card-kicker">{mate.embodiment.label}</p>
                  <h3>{mate.name}</h3>
                  <p>{mate.identitySummary}</p>
                  <dl className="compact-list">
                    <div><dt>Embodiment</dt><dd><Status value={mate.embodiment.status} /> {mate.embodiment.reason}</dd></div>
                    <div><dt>Traits</dt><dd>{mate.personalityTraits.join(" / ")}</dd></div>
                    <div><dt>Current goal</dt><dd>{mate.continuity.goals[0]?.summary ?? "Unavailable"}</dd></div>
                    <div><dt>Belief</dt><dd>{mate.continuity.beliefs[0]?.summary ?? "Unavailable"}</dd></div>
                    <div><dt>Relationship</dt><dd>{mate.continuity.relationships[0]?.summary ?? "Unavailable"}</dd></div>
                    <div><dt>Recent memory</dt><dd>{mate.continuity.memories[0]?.title ?? "No lasting memory recorded"}</dd></div>
                  </dl>
                </article>
              ))}
            </div>
          </section>

          <section aria-labelledby="observation-title">
            <div className="section-heading">
              <p className="section-number">02</p>
              <h2 id="observation-title">Current Observation</h2>
            </div>
            <div className={`notice live-source-status notice-${screen.view.observationSources.live.status}`}>
              <strong>{screen.view.observationSources.live.label}</strong>
              <p>{screen.view.observationSources.live.reason}</p>
              {screen.view.observationSources.live.selectedCapability !== null && (
                <p>Selected capability: {screen.view.observationSources.live.selectedCapability.capability}</p>
              )}
            </div>
            {screen.view.observation === undefined ? (
              <div className="notice">
                <strong>UNAVAILABLE</strong>
                <p>{screen.view.message}</p>
              </div>
            ) : (
              <article className="evidence-card">
                <div className="evidence-labels">
                  <Label value={screen.view.observation.label} />
                  <strong className={`input-label input-${screen.view.observation.inputKind}`}>
                    {screen.view.observation.inputLabel}
                  </strong>
                </div>
                <h3>{screen.view.observation.summary}</h3>
                <p className="provenance">
                  Provider: {screen.view.observation.source.providerAlias} ({screen.view.observation.source.providerKind})<br />
                  Provider ID: {screen.view.observation.source.providerId}<br />
                  Source: {screen.view.observation.source.sourceIdentity}<br />
                  Source time status: {screen.view.observation.source.sourceTimeStatus.toUpperCase()}<br />
                  Source time: {screen.view.observation.source.sourceTime ?? "Unavailable"}<br />
                  Received: {screen.view.observation.source.receivedAt}
                </p>
                <ul>
                  {screen.view.observation.facts.map((fact) => (
                    <li key={fact.name}>{fact.name}: {String(fact.value)}{fact.unit === undefined ? "" : ` ${fact.unit}`}</li>
                  ))}
                </ul>
              </article>
            )}

            {screen.view.observationSources.development.enabled && (
              <form className="observation-form" onSubmit={submit}>
                <strong className="input-label input-deterministic_fixture">
                  {screen.view.observationSources.development.label} / NOT PHYSICAL EVIDENCE
                </strong>
                <label htmlFor="observation-summary">Submit a safe local factual observation for development</label>
                <div className="form-row">
                  <input
                    id="observation-summary"
                    maxLength={500}
                    onChange={(event) => setSummary(event.target.value)}
                    placeholder="Example: A bright object appeared near the west wall."
                    value={summary}
                  />
                  <button disabled={submitting} type="submit">
                    {submitting ? "Processing…" : "Ask both Mates"}
                  </button>
                </div>
                {submissionError !== undefined && <p className="form-error" role="alert">{submissionError}</p>}
              </form>
            )}
          </section>

          <section aria-labelledby="responses-title">
            <div className="section-heading">
              <p className="section-number">03</p>
              <h2 id="responses-title">Separate Readings</h2>
            </div>
            {screen.view.responses.length === 0 ? (
              <p className="empty-state">UNAVAILABLE — submit an Observation to request separate character responses.</p>
            ) : (
              <div className="response-grid">
                {screen.view.responses.map((response) => (
                  <article className="response-card" key={response.mateId}>
                    <h3>{response.mateName}</h3>
                    {response.content.map((claim, index) => (
                      <div className="claim" key={`${claim.label}-${index}`}>
                        <Label value={claim.label} />
                        <p>{claim.text}</p>
                        <small>Cites: {claim.citations.join(", ")}</small>
                      </div>
                    ))}
                  </article>
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="continuity-title">
            <div className="section-heading">
              <p className="section-number">04</p>
              <h2 id="continuity-title">Continuity Record</h2>
            </div>
            {screen.view.continuityDecisions.length === 0 ? (
              <p className="empty-state">UNCHANGED — no Observation has been evaluated.</p>
            ) : (
              <ul className="decision-list">
                {screen.view.continuityDecisions.map((decision) => (
                  <li key={decision.mateId}>
                    <strong>{decision.mateName}: {decision.kind === "unchanged" ? "UNCHANGED" : "BELIEF UPDATED"}</strong>
                    <span>{decision.reason}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}

function Label({ value }: Readonly<{ value: ContentLabel }>) {
  return <span className={`label label-${value.toLowerCase().replaceAll(" ", "-")}`}>{value}</span>;
}

function Status({ value }: Readonly<{ value: "available" | "unavailable" | "unverified" }>) {
  return <span className={`status status-${value}`}>{value.toUpperCase()}</span>;
}

function browserAccessToken(): string | undefined {
  return currentAccessToken();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Mission Control request failed";
}
