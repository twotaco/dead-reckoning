import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AgentProposals, ProposalCard, type ProposalRequest } from "./AgentProposals.js";
import source from "./AgentProposals.tsx?raw";

const noop = () => undefined;
const MARKUP_NAME = `<img src=x onerror=alert(1)> <b>Rogue</b>`;
const MARKUP_SUMMARY = `[click me](https://evil.example/steal) <a href="https://evil.example">link</a> **bold**`;

function request(overrides: Partial<ProposalRequest> = {}): ProposalRequest {
  return {
    id: "r1",
    agentName: "Kiro laptop",
    connectionState: "active",
    operation: "draft_mate_onboarding",
    affectedTargets: [],
    currentValues: {},
    proposedValues: { name: MARKUP_NAME, identitySummary: MARKUP_SUMMARY, traits: ["<i>dry</i>"] },
    revision: 1,
    digest: "a".repeat(64),
    ...overrides,
  };
}

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

describe("the proposals panel", () => {
  it("shows an agent's name and summary containing markup and a link as literal text", () => {
    const html = renderToStaticMarkup(
      <ProposalCard request={request({ agentName: MARKUP_NAME })} busy={false} message={undefined} onDecide={noop} />,
    );
    expect(html).toContain(escaped(MARKUP_NAME));
    expect(html).toContain(escaped(MARKUP_SUMMARY));
    expect(html).toContain(escaped("<i>dry</i>"));
    // Nothing the agent wrote became an element.
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<i>");
  });

  it("renders agent text only through React text nodes", () => {
    expect(source).not.toContain("dangerouslySetInnerHTML");
    expect(source).not.toMatch(/markdown|innerHTML|<a |<img/iu);
  });

  it("offers Approve and Decline, and says a new Mate can be renamed or detached but not removed", () => {
    const html = renderToStaticMarkup(<ProposalCard request={request({ agentName: "Kiro" })} busy={false} message={undefined} onDecide={noop} />);
    expect(html).toContain(">Approve<");
    expect(html).toContain(">Decline<");
    expect(html).toContain("rename or detach this Mate later; it can&#x27;t be removed.");
  });

  it("labels a revoked or expired connection, hides Approve and keeps Decline", () => {
    for (const [state, label] of [["revoked", "Connection revoked"], ["expired", "Connection expired"]] as const) {
      const html = renderToStaticMarkup(<ProposalCard request={request({ connectionState: state })} busy={false} message={undefined} onDecide={noop} />);
      expect(html).toContain(label);
      expect(html).not.toContain(">Approve<");
      expect(html).toContain(">Decline<");
    }
  });

  it("shows the failure message as plain text on the request", () => {
    const html = renderToStaticMarkup(<ProposalCard request={request()} busy={false} message={"<b>That device already has a Mate.</b>"} onDecide={noop} />);
    expect(html).toContain(escaped("<b>That device already has a Mate.</b>"));
  });

  it("describes a device proposal in words and starts empty before it loads", () => {
    const card = renderToStaticMarkup(<ProposalCard request={request({
      operation: "draft_device_setup", proposedValues: { model: "tplink-tapo-c520ws", alias: "Deck cam", parts: [] },
    })} busy={false} message={undefined} onDecide={noop} />);
    expect(card).toContain("Add device: tplink-tapo-c520ws, called Deck cam");
    expect(renderToStaticMarkup(<AgentProposals environmentId="w1" />)).toContain("Agent proposals");
  });
});
