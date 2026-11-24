import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  AgentAccess, clientConfiguration, ConfirmationSummary, ConnectionCard, CredentialPanel, latestExpiryOf, localInputValue, READ_PERMISSIONS, SETUP_PERMISSIONS,
  type ConnectionEntry,
} from "./AgentAccess.js";
import source from "./AgentAccess.tsx?raw";

const SECRET = "anm1.lookup123.secretvalue456";
const noop = () => undefined;

const manifest = {
  generatedAt: "2026-11-14T12:00:00.000Z",
  connectionId: "c1",
  agentName: "Kiro laptop",
  world: { id: "w1", name: "Garage" },
  state: "active" as const,
  createdAt: "2026-11-14T10:00:00.000Z",
  credentialExpiresAt: "2026-11-20T10:00:00.000Z",
  revokedAt: null,
  lastSuccessfulUseAt: null,
  lastSuccessfulUseLabel: "Never used",
  permissions: [
    { id: "inspect_registry", grant: "granted" as const, availability: "unavailable" as const },
  ],
  approvalsGranted: false as const,
};

function entry(overrides: { state?: "active" | "revoked" | "expired"; lastUse?: string | null; canManage?: boolean; canDelete?: boolean } = {}): ConnectionEntry {
  return {
    connectionId: "c1",
    status: "available",
    connection: {
      manifest: { ...manifest, state: overrides.state ?? "active", lastSuccessfulUseAt: overrides.lastUse ?? null },
      owner: { userId: "u1", displayName: null },
      canManage: overrides.canManage ?? true,
      canDelete: overrides.canDelete ?? false,
      securityEvents: [
        { sequence: 1, eventTime: "2026-11-14T10:00:00.000Z", eventKind: "connection_created", actorKind: "interactive_user", outcomeCategory: "created" },
        { sequence: 2, eventTime: "2026-11-14T10:00:00.000Z", eventKind: "connection_activated", actorKind: "interactive_user", outcomeCategory: "activated" },
      ],
    },
  };
}

const delivered = {
  connectionId: "c1",
  credentialExpiresAt: "2026-11-20T10:00:00.000Z",
  rawCredential: { status: "display_once" as const, value: SECRET },
  setupInstructions: { endpoint: "https://animates.world/mcp" },
};

describe("Agent access setup form", () => {
  const html = renderToStaticMarkup(<AgentAccess environmentId="w1" />);

  it("shows the name field, one World, nine unchecked permissions, bounded expiry and the revocation notice", () => {
    expect(html).toContain('id="agent-name"');
    expect(html).toContain("This world only");
    for (const permission of SETUP_PERMISSIONS) {
      expect(html.match(new RegExp(`id="permission-${permission}"`, "gu"))).toHaveLength(1);
    }
    for (const { id } of READ_PERMISSIONS) {
      expect(html.match(new RegExp(`id="permission-${id}"`, "gu"))).toHaveLength(1);
    }
    expect(html.match(/type="checkbox"/gu)).toHaveLength(9);
    expect(html).not.toContain("checked");
    expect(html).toContain('type="datetime-local"');
    expect(html).toMatch(/min="[^"]+"/u);
    expect(html).toMatch(/max="[^"]+"/u);
    expect(html).toContain("From 1 minute to 30 days");
    expect(html).toContain("revoke an active connection");
    expect(html).toContain("Permissions are not approvals");
  });

  it("shows setup and read permission sections", () => {
    expect(html).toContain("Setup permissions");
    expect(html).toContain("Read permissions");
    expect(html).toContain("read_channel");
    expect(html).toContain("read_diagnostics");
    expect(html).toContain("see_pictures");
  });

  it("labels every control", () => {
    expect(html).toContain('for="agent-name"');
    expect(html).toContain('for="agent-world"');
    expect(html).toContain('for="agent-expires"');
    expect(html).toContain("<legend>Permissions</legend>");
  });
});

describe("confirmation summary", () => {
  it("repeats the name, World, permissions and the expiry with a time zone, and asks for confirmation", () => {
    const html = renderToStaticMarkup(
      <ConfirmationSummary busy={false} problem={undefined} onConfirm={noop} onBack={noop}
        confirmation={{ setupSubmissionId: "s1", summary: { agentName: "Kiro laptop", world: { id: "w1", name: "Garage" }, permissions: ["inspect_registry", "draft_device_model"], credentialExpiresAt: "2026-11-20T10:00:00.000Z" } }} />,
    );
    expect(html).toContain("Kiro laptop");
    expect(html).toContain("Garage");
    expect(html).toContain("inspect_registry");
    expect(html).toContain("draft_device_model");
    expect(html).toMatch(/Expires<\/dt><dd>[^<]*\d{4}[^<]*\d{2}:\d{2}[^<]*[A-Z]{2,}|GMT|UTC/u);
    expect(html).toContain("do not approve any change or physical action");
    expect(html).toContain("Confirm and create");
  });
});

describe("one-time credential", () => {
  const html = renderToStaticMarkup(<CredentialPanel response={delivered} onDone={noop} />);

  it("shows the credential with a copy button and says it will not be shown again", () => {
    expect(html).toContain(SECRET);
    expect(html).toContain(">Copy<");
    expect(html).toContain("It will not be shown again.");
    expect(html).toContain("rotate the credential");
  });

  it("gives the exact environment variable, header, endpoint, commit warning and reconnect steps", () => {
    expect(html).toContain("ANIMATES_AGENT_TOKEN");
    expect(html).toContain("Authorization: Bearer ${ANIMATES_AGENT_TOKEN}");
    expect(html).toContain("https://animates.world/mcp");
    expect(html).toContain("out of any file you commit");
    expect(html).toContain("reconnect the MCP client");
  });

  it("puts a ready-to-paste configuration next to it that names the variable, never the token", () => {
    const config = clientConfiguration("https://animates.world/mcp");
    expect(JSON.parse(config)).toEqual({
      mcpServers: { animates: { url: "https://animates.world/mcp", headers: { Authorization: "Bearer ${ANIMATES_AGENT_TOKEN}" } } },
    });
    expect(config).not.toContain(SECRET);
    expect(html).toContain("&quot;url&quot;: &quot;https://animates.world/mcp&quot;");
  });

  it("shows no credential when the response omitted it, and points to rotation", () => {
    const omitted = renderToStaticMarkup(
      <CredentialPanel response={{ ...delivered, rawCredential: { status: "omitted" } }} onDone={noop} />,
    );
    expect(omitted).not.toContain(SECRET);
    expect(omitted).not.toContain("raw-credential");
    expect(omitted).toContain("Rotate the credential");
  });
});

describe("connection card", () => {
  it("shows exactly 'Never used' when no success is recorded, and the timestamp otherwise", () => {
    expect(renderToStaticMarkup(<ConnectionCard entry={entry()} base="/x" onChanged={noop} onRotated={noop} />)).toContain("<dd>Never used</dd>");
    const used = renderToStaticMarkup(<ConnectionCard entry={entry({ lastUse: "2026-11-14T11:00:00.000Z" })} base="/x" onChanged={noop} onRotated={noop} />);
    expect(used).not.toContain("Never used");
    expect(used).toContain("Last successful use");
  });

  it("separates granted permissions from approvals", () => {
    const html = renderToStaticMarkup(<ConnectionCard entry={entry()} base="/x" onChanged={noop} onRotated={noop} />);
    expect(html).toContain("Granted · Not available yet");
    expect(html).toContain("Granted is not approved. Approvals granted: none.");
  });

  it("says why a granted permission is unavailable", () => {
    const withReasons = (reasons: Array<"not_built" | "owner_role">): ConnectionEntry => {
      const base = entry();
      if (base.status !== "available") throw new Error("fixture");
      return { ...base, connection: { ...base.connection, manifest: { ...base.connection.manifest, permissions: reasons.map((unavailableReason, i) => (
        { id: `p${i}`, grant: "granted" as const, availability: "unavailable" as const, unavailableReason }
      )) } } };
    };
    const html = renderToStaticMarkup(<ConnectionCard entry={withReasons(["not_built", "owner_role"])} base="/x" onChanged={noop} onRotated={noop} />);
    expect(html).toContain("Granted · Not built yet");
    expect(html).toContain("Granted · Your role can&#x27;t do this");
  });

  it("offers rotation and revocation only to someone who can manage an active connection", () => {
    expect(renderToStaticMarkup(<ConnectionCard entry={entry()} base="/x" onChanged={noop} onRotated={noop} />)).toContain("Rotate credential");
    for (const view of [entry({ canManage: false }), entry({ state: "revoked", canManage: false })]) {
      const html = renderToStaticMarkup(<ConnectionCard entry={view} base="/x" onChanged={noop} onRotated={noop} />);
      expect(html).not.toContain("Rotate credential");
      expect(html).not.toContain(">Revoke<");
    }
  });

  it("keeps inactive history visible with its state and ordered events", () => {
    const html = renderToStaticMarkup(<ConnectionCard entry={entry({ state: "revoked", canManage: false })} base="/x" onChanged={noop} onRotated={noop} />);
    expect(html).toContain("Revoked");
    expect(html.indexOf("Created")).toBeLessThan(html.indexOf("Activated"));
  });

  it("says the manifest is unavailable instead of showing data", () => {
    const html = renderToStaticMarkup(<ConnectionCard entry={{ connectionId: "c1", status: "unavailable" }} base="/x" onChanged={noop} onRotated={noop} />);
    expect(html).toContain("Access manifest unavailable");
    expect(html).not.toContain("Kiro laptop");
  });
});

describe("changing and deleting a connection", () => {
  const card = (view: ConnectionEntry) => renderToStaticMarkup(<ConnectionCard entry={view} base="/x" onChanged={noop} onRotated={noop} />);

  it("offers Edit permissions and Change expiry on an active connection someone can manage, and no Delete", () => {
    const html = card(entry());
    expect(html).toContain("Edit permissions");
    expect(html).toContain("Change expiry");
    expect(html).not.toContain(">Delete<");
  });

  it("offers Delete only on an inactive connection an Administrator may delete, and nothing else", () => {
    for (const state of ["revoked", "expired"] as const) {
      const html = card(entry({ state, canManage: false, canDelete: true }));
      expect(html).toContain(">Delete<");
      expect(html).not.toContain("Edit permissions");
      expect(html).not.toContain("Change expiry");
      expect(card(entry({ state, canManage: false, canDelete: false }))).not.toContain(">Delete<");
    }
  });

  it("hides the change controls from someone who can't manage it", () => {
    const html = card(entry({ canManage: false }));
    expect(html).not.toContain("Edit permissions");
    expect(html).not.toContain("Change expiry");
  });

  it("names the new history events in words", () => {
    const view = entry();
    if (view.status !== "available") throw new Error("expected an available entry");
    const events = [
      { sequence: 3, eventTime: "2026-11-15T10:00:00.000Z", eventKind: "permissions_changed", actorKind: "interactive_user", outcomeCategory: "changed" },
      { sequence: 4, eventTime: "2026-11-15T11:00:00.000Z", eventKind: "credential_expiry_changed", actorKind: "interactive_user", outcomeCategory: "changed" },
    ];
    const html = card({ ...view, connection: { ...view.connection, securityEvents: [...view.connection.securityEvents, ...events] } });
    expect(html).toContain("Permissions changed");
    expect(html).toContain("Expiry changed");
  });

  it("caps a new expiry at 30 days from the latest activation or rotation, and never past 30 days from now", () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.parse("2026-11-24T00:00:00.000Z");
    const event = (eventKind: string, at: number) => ({ sequence: 1, eventTime: new Date(at).toISOString(), eventKind, actorKind: "interactive_user", outcomeCategory: "x" });
    expect(latestExpiryOf([event("connection_activated", now - 20 * day)], now).getTime()).toBe(now + 10 * day);
    expect(latestExpiryOf([event("connection_activated", now - 20 * day), event("credential_rotated", now - 2 * day)], now).getTime()).toBe(now + 28 * day);
    expect(latestExpiryOf([], now).getTime()).toBe(now + 30 * day);
  });

  it("shows the server's field message when a change is refused", () => {
    expect(source).toContain("Object.values(failure.fields)[0]");
  });

  it("sends each change to its own route, and Delete as a DELETE", () => {
    expect(source).toContain("/permissions`, { method: \"POST\", body: { permissions: granted } }");
    expect(source).toContain("/expiry`, {");
    expect(source).toContain("{ method: \"DELETE\" }");
  });
});

describe("time input", () => {
  it("formats a moment for a datetime-local control", () => {
    expect(localInputValue(new Date(2026, 10, 14, 9, 5))).toBe("2026-11-14T09:05");
  });
});

describe("credential handling", () => {
  it("never writes to browser storage, cookies, the console, the address bar, or a URL", () => {
    for (const forbidden of ["localStorage", "sessionStorage", "document.cookie", "indexedDB", "console.", "history.", "location.href", "location.hash", "location.search"]) {
      expect(source, forbidden).not.toContain(forbidden);
    }
    // The raw value is only ever read from the delivered response, for display and copy.
    expect(source.match(/rawCredential/gu)?.length).toBeLessThanOrEqual(3);
  });
});

describe("live-test fixes", () => {
  const html = renderToStaticMarkup(<CredentialPanel response={delivered} onDone={noop} />);

  it("gives both copy buttons their own Copied state", () => {
    expect(html).toContain(">Copy<");
    expect(html).toContain(">Copy configuration<");
    expect(source).toContain("function CopyButton");
    expect(source).toContain('copied ? "Copied" : label');
    expect(source.match(/<CopyButton /gu)).toHaveLength(2);
  });

  it("makes the credential panel focusable, then scrolls to it and focuses it when it appears", () => {
    expect(html).toContain('tabindex="-1"');
    expect(source).toContain("scrollIntoView");
    expect(source).toContain(".focus(");
  });

  it("re-runs the scroll and focus for each new credential, so Rotate and Create both bring it into view", () => {
    expect(source).toContain("}, [response]);");
    expect(source).toContain("setCopied(false), [text]");
  });
});
