import { useEffect, useState } from "react";

import { apiRequest } from "./session.js";

/**
 * What connected agents have proposed for this World, for its Administrators to
 * approve or decline. Everything an agent wrote (its name, names, summaries,
 * traits, placements, messages) is shown as plain React text: no markup, no
 * rich text, no link and no image.
 */

export type ProposalRequest = Readonly<{
  id: string;
  agentName: string;
  connectionState: "active" | "revoked" | "expired";
  operation: string;
  affectedTargets: readonly unknown[];
  currentValues: unknown;
  proposedValues: unknown;
  revision: number;
  digest: string;
}>;

const FIELD_LABELS: Readonly<Record<string, string>> = {
  model: "Model",
  alias: "Name",
  parts: "Parts",
  placement: "Placement",
  gatewayId: "Gateway",
  name: "Name",
  identitySummary: "Who they are",
  traits: "Traits",
  voice: "Voice",
  background: "Background",
  sampleLines: "Sample lines",
  providerId: "Device",
};

/** One value as plain text. Anything that is not a string, number or list of those is shown as JSON text, still not markup. */
function shown(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length === 0 ? "none" : value.map(shown).join(", ");
  return JSON.stringify(value) ?? "";
}

function entries(values: unknown): readonly (readonly [string, string])[] {
  if (typeof values !== "object" || values === null || Array.isArray(values)) return [];
  return Object.entries(values as Record<string, unknown>).map(([key, value]) => [FIELD_LABELS[key] ?? key, shown(value)] as const);
}

/** What the request does, as a sentence. The values in it are the agent's own words, rendered as text. */
export function proposalSentence(request: Pick<ProposalRequest, "operation" | "proposedValues">): string {
  const values = typeof request.proposedValues === "object" && request.proposedValues !== null
    ? request.proposedValues as Record<string, unknown> : {};
  if (request.operation === "draft_device_setup") return `Add device: ${shown(values.model)}, called ${shown(values.alias)}`;
  if (request.operation === "draft_mate_onboarding") return `Add Mate: ${shown(values.name)}`;
  return "A change this page doesn't know how to show";
}

function Values({ title, values }: Readonly<{ title: string; values: unknown }>) {
  const rows = entries(values);
  return (
    <div>
      <h5>{title}</h5>
      {rows.length === 0 ? <p className="muted">Nothing yet. This is new.</p> : (
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function ProposalCard({ request, busy, message, onDecide }: Readonly<{
  request: ProposalRequest;
  busy: boolean;
  message: string | undefined;
  onDecide: (request: ProposalRequest, decision: "approve" | "decline") => void;
}>) {
  const inactive = request.connectionState !== "active";
  return (
    <article className="agent-proposal" aria-label="Proposal">
      <h4>{request.agentName}</h4>
      <p>{proposalSentence(request)}</p>
      {inactive && <p role="status"><strong>{request.connectionState === "revoked" ? "Connection revoked" : "Connection expired"}</strong></p>}
      <div className="agent-proposal-values">
        <Values title="Now" values={request.currentValues} />
        <Values title="Proposed" values={request.proposedValues} />
      </div>
      {request.operation === "draft_mate_onboarding" && (
        <p className="muted">You can rename or detach this Mate later; it can't be removed.</p>
      )}
      {message !== undefined && <p className="form-error" role="alert">{message}</p>}
      <div className="agent-proposal-actions">
        {!inactive && <button type="button" disabled={busy} onClick={() => { onDecide(request, "approve"); }}>Approve</button>}
        <button type="button" className="secondary" disabled={busy} onClick={() => { onDecide(request, "decline"); }}>Decline</button>
      </div>
    </article>
  );
}

export function AgentProposals({ environmentId }: Readonly<{ environmentId: string }>) {
  const base = `/api/worlds/${environmentId}/review-requests`;
  const [requests, setRequests] = useState<readonly ProposalRequest[] | null | undefined>();
  const [messages, setMessages] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setRequests((await apiRequest<{ requests: ProposalRequest[] }>(base)).requests);
    } catch (failure) {
      // Never show an earlier list as if it were current.
      setRequests(null);
      setMessages((now) => ({ ...now, list: failure instanceof Error ? failure.message : "Proposals couldn't be loaded." }));
    }
  };
  useEffect(() => { void load(); }, [environmentId]);

  const decide = async (request: ProposalRequest, decision: "approve" | "decline") => {
    setBusy(true);
    try {
      await apiRequest(`${base}/${request.id}/decision`, { method: "POST", body: { decision, revision: request.revision, digest: request.digest } });
      setMessages((now) => Object.fromEntries(Object.entries(now).filter(([id]) => id !== request.id)));
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : "That didn't work.";
      setMessages((now) => ({ ...now, [request.id]: text }));
    } finally {
      setBusy(false);
      await load();
    }
  };

  const open = requests ?? [];
  // A message for a request that is no longer listed (it was replaced) still needs to be seen.
  const orphaned = Object.entries(messages).filter(([id]) => id === "list" ? requests === null : !open.some((request) => request.id === id));
  return (
    <section aria-label="Agent proposals" className="setup">
      <h3>Agent proposals{open.length > 0 ? ` (${open.length})` : ""}</h3>
      <p className="muted">Changes your agents want to make. Nothing happens until you approve it.</p>
      {orphaned.map(([id, text]) => <p key={id} className="form-error" role="alert">{text}</p>)}
      {requests === undefined && <p className="empty-state">Loading…</p>}
      {requests !== null && requests !== undefined && open.length === 0 && <p className="empty-state">No proposals waiting.</p>}
      {open.map((request) => (
        <ProposalCard key={request.id} request={request} busy={busy} message={messages[request.id]}
          onDecide={(item, decision) => { void decide(item, decision); }} />
      ))}
    </section>
  );
}
