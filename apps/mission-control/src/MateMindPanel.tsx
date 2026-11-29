import { useCallback, useEffect, useState } from "react";

import { clockTime } from "./channel-lines.js";
import { apiRequest } from "./session.js";

export type MateContinuityView = Readonly<{
  thoughts: readonly Readonly<{ text: string; reason: string; spoke: boolean; at: string }>[];
  beliefs: readonly Readonly<{ summary: string; disposition: string; reason: string }>[];
  relationships: readonly Readonly<{ otherName: string; summary: string; reason: string }>[];
  people: readonly Readonly<{ name: string; learned: readonly string[] }>[];
  memories: readonly Readonly<{ title: string; createdAt: string }>[];
  embodiment: Readonly<{ label: string; status: "available" | "unavailable" | "unverified"; reason: string }>;
  actions: readonly Readonly<{
    capability: string;
    state: "waiting" | "running" | "done" | "lapsed";
    outcome: "successful" | "failed" | "inconclusive" | null;
    summary: string;
    at: string;
  }>[];
}>;

type PanelState = "loading" | { error: string } | MateContinuityView;

function dispositionLabel(d: string): string {
  return d.charAt(0).toUpperCase() + d.slice(1);
}

function actionLabel(state: "waiting" | "running" | "done" | "lapsed", outcome: "successful" | "failed" | "inconclusive" | null): string {
  if (state === "done") return outcome === "successful" ? "Worked" : outcome === "failed" ? "Didn't work" : "Not sure";
  if (state === "running") return "Doing it";
  if (state === "lapsed") return "Didn't run";
  return "Waiting";
}

/** The panel's content given its loaded state. Split for testability. */
export function MateMindPanelDisplay({ mateName, state, deviceHref, timeZone, onRefresh, onClose }: Readonly<{
  mateName: string;
  state: PanelState;
  deviceHref?: string | undefined;
  timeZone?: string | undefined;
  onRefresh: () => void;
  onClose: () => void;
}>) {
  return (
    <section className="mate-mind-panel" aria-label={`${mateName}'s mind`}>
      <header className="mmp-header">
        <h3 className="mmp-name">{mateName}</h3>
        <div className="mmp-actions">
          <button type="button" className="mmp-refresh" onClick={onRefresh}>Refresh</button>
          <button type="button" className="mmp-close" onClick={onClose} aria-label="Close panel">✕</button>
        </div>
      </header>

      {state === "loading" && <p className="mmp-loading muted">Loading…</p>}
      {typeof state === "object" && "error" in state && (
        <p className="mmp-error">{state.error}</p>
      )}
      {typeof state === "object" && "thoughts" in state && (
        <div className="mmp-body">
          <section className="mmp-section" aria-labelledby="mmp-body">
            <h4 id="mmp-body">Body</h4>
            <p>
              <span className={`mmp-status mmp-status-${state.embodiment.status}`}>
                {state.embodiment.label}
              </span>
              {" "}<span className="muted">{state.embodiment.reason}</span>
            </p>
            {deviceHref !== undefined && (
              <a className="mmp-device-link" href={deviceHref}>Open device</a>
            )}
          </section>

          <section className="mmp-section" aria-labelledby="mmp-actions">
            <h4 id="mmp-actions">Actions</h4>
            {state.actions.length === 0
              ? <p className="muted mmp-empty">Nothing yet.</p>
              : <ul className="mmp-action-list">
                  {state.actions.map((action, index) => (
                    <li key={index} className="mmp-action">
                      <span className={`mmp-action-state mmp-action-${action.state}`}>{actionLabel(action.state, action.outcome)}</span>
                      <span className="mmp-action-capability muted">{action.capability}</span>
                      <span>{action.summary}</span>
                      <span className="muted"><time dateTime={action.at}>{clockTime(action.at, timeZone)}</time></span>
                    </li>
                  ))}
                </ul>
            }
          </section>

          <section className="mmp-section" aria-labelledby="mmp-thinking">
            <h4 id="mmp-thinking">Thinking</h4>
            {state.thoughts.length === 0
              ? <p className="muted mmp-empty">Nothing yet.</p>
              : <ul className="mmp-thought-list">
                  {state.thoughts.map((thought, index) => (
                    <li key={index} className="mmp-thought">
                      <p className="mmp-thought-text">{thought.text}</p>
                      <span className="mmp-thought-meta muted">
                        {thought.spoke ? "Spoke" : "Kept"} · {thought.reason} · <time dateTime={thought.at}>{clockTime(thought.at, timeZone)}</time>
                      </span>
                    </li>
                  ))}
                </ul>
            }
          </section>

          <section className="mmp-section" aria-labelledby="mmp-believes">
            <h4 id="mmp-believes">Believes</h4>
            {state.beliefs.length === 0
              ? <p className="muted mmp-empty">Nothing yet.</p>
              : <ul className="mmp-belief-list">
                  {state.beliefs.map((belief, index) => (
                    <li key={index} className="mmp-belief">
                      <span className={`mmp-disposition mmp-disposition-${belief.disposition}`}>{dispositionLabel(belief.disposition)}</span>
                      <span>{belief.summary}</span>
                      {belief.reason !== "" && <span className="muted mmp-belief-reason">{belief.reason}</span>}
                    </li>
                  ))}
                </ul>
            }
          </section>

          <section className="mmp-section" aria-labelledby="mmp-knows">
            <h4 id="mmp-knows">Knows</h4>
            {state.relationships.length === 0 && state.people.length === 0
              ? <p className="muted mmp-empty">Nothing yet.</p>
              : <>
                  {state.relationships.length > 0 && (
                    <ul className="mmp-knows-list">
                      {state.relationships.map((rel, index) => (
                        <li key={index} className="mmp-knows-item">
                          <strong>{rel.otherName}</strong>
                          <span className="muted">{rel.summary}</span>
                          {rel.reason !== "" && <span className="muted mmp-rel-reason">{rel.reason}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {state.relationships.length > 0 && state.people.length > 0 && (
                    <hr className="mmp-knows-divider" />
                  )}
                  {state.people.length > 0 && (
                    <ul className="mmp-knows-list">
                      {state.people.map((person, index) => (
                        <li key={index} className="mmp-knows-item">
                          <strong>{person.name}</strong>
                          {person.learned.length > 0 && (
                            <ul className="mmp-learned-list">
                              {person.learned.map((item, i) => (
                                <li key={i} className="muted">{item}</li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
            }
          </section>

          <section className="mmp-section" aria-labelledby="mmp-remembers">
            <h4 id="mmp-remembers">Remembers</h4>
            {state.memories.length === 0
              ? <p className="muted mmp-empty">Nothing yet.</p>
              : <ul className="mmp-memory-list">
                  {state.memories.map((memory, index) => (
                    <li key={index} className="mmp-memory">{memory.title}</li>
                  ))}
                </ul>
            }
          </section>

        </div>
      )}
    </section>
  );
}

/** Loads and displays a Mate's inner life. */
export function MateMindPanel({ worldId, mateId, mateName, deviceHref, timeZone, onClose }: Readonly<{
  worldId: string;
  mateId: string;
  mateName: string;
  deviceHref?: string | undefined;
  timeZone?: string | undefined;
  onClose: () => void;
}>) {
  const [state, setState] = useState<PanelState>("loading");

  const load = useCallback(async () => {
    setState("loading");
    try {
      const data = await apiRequest<MateContinuityView>(`/api/worlds/${worldId}/mates/${mateId}/continuity`);
      setState(data);
    } catch (error) {
      setState({ error: error instanceof Error ? error.message : "Could not load this Mate's mind." });
    }
  }, [worldId, mateId]);

  useEffect(() => { void load(); }, [load]);

  return <MateMindPanelDisplay mateName={mateName} state={state} deviceHref={deviceHref} timeZone={timeZone} onRefresh={() => { void load(); }} onClose={onClose} />;
}
