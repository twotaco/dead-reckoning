/**
 * The Setup Safe Projections of the four Implemented setup operations
 * (Setup-focused Animates MCP tools, Requirements 3.5, 4.4, 9.3).
 *
 * Each projector builds a new object from an explicit field list. A field not
 * named here cannot reach an agent, however the database function or the
 * caller shapes its answer. Text lengths are the web app's limits for each field.
 */

import { createSafeProjector, type FieldSchema, type SafeProjector } from "./safe-projection.js";

const text = (max: number): FieldSchema => ({ text: max });
const maybeText = (max: number): FieldSchema => ({ nullable: { text: max } });

/** What `inspect_world_setup` returns. Gateways carry `online`, never the last contact time. */
export type WorldSetupView = Readonly<{
  world: Readonly<{ id: string; name: string; description: string | null; timeZone: string | null }>;
  devices: readonly Readonly<{
    id: string; alias: string; model: string; parts: readonly string[]; placement: string | null;
    paused: boolean; gatewayId: string | null; mateId: string | null;
    capabilities: readonly Readonly<{ name: string; kind: string; status: string }>[];
  }>[];
  mates: readonly Readonly<{ id: string; name: string; identitySummary: string; traits: readonly string[]; deviceId: string | null }>[];
  gateways: readonly Readonly<{ id: string; name: string; online: boolean }>[];
}>;

export const inspectWorldSetupProjector: SafeProjector<WorldSetupView> = createSafeProjector<WorldSetupView>("inspect_world_setup", {
  world: { object: { id: text(36), name: text(80), description: maybeText(500), timeZone: maybeText(64) } },
  devices: {
    maxItems: 500,
    array: {
      object: {
        id: text(36),
        alias: text(60),
        model: text(80),
        parts: { array: text(80), maxItems: 50 },
        placement: maybeText(120),
        paused: "boolean",
        gatewayId: maybeText(36),
        mateId: maybeText(36),
        capabilities: { maxItems: 200, array: { object: { name: text(120), kind: text(40), status: text(40) } } },
      },
    },
  },
  mates: {
    maxItems: 500,
    array: {
      object: {
        id: text(36),
        name: text(40),
        identitySummary: text(2_000),
        traits: { array: text(60), maxItems: 10 },
        deviceId: maybeText(36),
      },
    },
  },
  gateways: { maxItems: 100, array: { object: { id: text(36), name: text(60), online: "boolean" } } },
});

/** What `inspect_registry` returns. It names no proposer. */
export type RegistryView = Readonly<{
  models: readonly Readonly<{
    slug: string; manufacturer: string; model: string; category: string | null; connection: string | null;
    origin: string; proven: boolean;
    /** The model's short type (sensor, camera, lock, ...). */
    type: string;
    /** What each capability does, in up to three plain verbs; none for a battery or status reading. */
    capabilities: readonly Readonly<{ name: string; kind: string | null; summary: string | null; verbs: readonly string[] }>[];
  }>[];
  more: boolean;
}>;

export const inspectRegistryProjector: SafeProjector<RegistryView> = createSafeProjector<RegistryView>("inspect_registry", {
  models: {
    maxItems: 50,
    array: {
      object: {
        slug: text(80),
        manufacturer: text(60),
        model: text(80),
        category: maybeText(40),
        connection: maybeText(40),
        origin: text(20),
        proven: "boolean",
        type: text(20),
        capabilities: {
          maxItems: 50,
          array: { object: { name: text(120), kind: maybeText(40), summary: maybeText(160), verbs: { maxItems: 3, array: text(20) } } },
        },
      },
    },
  },
  more: "boolean",
});

/** What a draft tool answers: the Review Request it stored and a plain message. */
export type DraftResponseView = Readonly<{ reviewRequestId: string; revision: number; status: string; message: string }>;

const draftResponseSchema = {
  reviewRequestId: text(36),
  revision: "number",
  status: text(40),
  message: text(500),
} as const;

export const draftDeviceSetupProjector: SafeProjector<DraftResponseView> =
  createSafeProjector<DraftResponseView>("draft_device_setup", draftResponseSchema);

export const draftMateOnboardingProjector: SafeProjector<DraftResponseView> =
  createSafeProjector<DraftResponseView>("draft_mate_onboarding", draftResponseSchema);
