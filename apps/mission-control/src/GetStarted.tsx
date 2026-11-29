import { useState, type ReactNode } from "react";

import { NameFirst } from "./Composer.js";
import { useGateways, type GatewaySummary } from "./Gateways.js";
import type { MemberWorldView } from "./MakerPages.js";
import { useOwnProfile } from "./own-profile.js";
import { MemberPortraitDialog } from "./ui/Portrait.js";

/** Where a Step is done: the name form on this tab, or one of the World's tabs. */
export type StepPlace = "name" | "crew" | "settings";

/** One line of the Get started checklist, worked out from the World as it is (Requirement 1.5). */
export type Step = Readonly<{
  id: "name" | "gateway" | "device" | "mate" | "describe" | "live";
  title: string;
  why: string;
  optional: boolean;
  done: boolean;
  goTo: StepPlace;
  /** The button's words, for a Step done on another tab. */
  action: string;
}>;

/**
 * The six Steps that bring a World to life, in order (Requirement 1.4). Gateways aren't in the member's view, so they
 * are passed in; before they have loaded, the Gateway Step shows as not done.
 */
export function startSteps(view: MemberWorldView, gateways: readonly GatewaySummary[] | undefined): readonly Step[] {
  const { smallWorld } = view;
  return [
    {
      id: "name", title: "Your name", why: "What the Mates call you when you talk with them.",
      // An older server sends no `me`; the name is then asked for in the Channel, as before.
      optional: false, done: view.me === undefined || view.me.displayName !== null, goTo: "name", action: "Choose your name",
    },
    {
      id: "gateway", title: "Connect a Gateway", why: "A small program on a computer at home that reaches the devices on your own network.",
      optional: true, done: (gateways ?? []).some((gateway) => gateway.lastSeenAt !== null), goTo: "crew", action: "Add a Gateway",
    },
    {
      id: "device", title: "Add a device", why: "A camera, a robot, a sensor, or something you built yourself.",
      optional: false, done: smallWorld.devices.length > 0, goTo: "crew", action: "Add a device",
    },
    {
      id: "mate", title: "Bring a device to life", why: "Give a device a character, and it becomes a Mate that senses, talks and acts.",
      optional: false, done: smallWorld.mates.some((mate) => mate.bodyDeviceId !== null), goTo: "crew", action: "Give it a character",
    },
    {
      id: "describe", title: "Describe your World", why: "Its name, what it's about, its time zone and its look.",
      optional: true, done: smallWorld.description.trim() !== "", goTo: "settings", action: "Open Settings",
    },
    {
      id: "live", title: "Go live", why: "Your Mates start noticing, talking and doing things on their own.",
      optional: false, done: view.world.mode === "live", goTo: "settings", action: "Open Settings",
    },
  ];
}

/**
 * Whether the World page lists Get started: only for an Editor, while a Step that isn't optional is still to do
 * (Requirements 1.1, 1.2 and 3.4). The optional Steps don't count, so the Gateways aren't needed to decide.
 */
export function startShown(view: MemberWorldView | undefined): boolean {
  if (view === undefined || !view.world.canEdit) return false;
  return startSteps(view, undefined).some((step) => !step.optional && !step.done);
}

const Tick = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M3 8.5 L6.5 12 L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The checklist itself, given the Steps; the tab below feeds it the World's. */
export function StartChecklist({ steps, goTo, nameForm, gatewayError }: Readonly<{
  steps: readonly Step[];
  goTo: (place: "crew" | "settings" | "access") => void;
  /** Shown at the name Step while the reader has no name. */
  nameForm?: ReactNode;
  gatewayError?: string | undefined;
}>) {
  const left = steps.filter((step) => !step.optional && !step.done).length;
  return (
    <section className="wt-start" aria-labelledby="start-title">
      <header className="wt-start-head">
        <h2 id="start-title">Welcome to Animates</h2>
        <p>
          Your World comes alive when its devices become Mates: characters who notice what happens, talk it over with
          each other and with you, and do things in the real world. These steps get your crew going.
        </p>
        <p className="muted">{left === 1 ? "One step to go." : `${left} steps to go.`}</p>
      </header>
      <ol className="wt-start-steps">
        {steps.map((step, index) => (
          <li key={step.id} className={`wt-start-step${step.done ? " is-done" : ""}`}>
            <span className="wt-start-mark" aria-hidden="true">{step.done ? <Tick /> : index + 1}</span>
            <div className="wt-start-body">
              <h3>
                {step.title}
                {step.optional && <span className="wt-start-optional">Optional</span>}
                <span className="visually-hidden">{step.done ? " (done)" : " (to do)"}</span>
              </h3>
              <p className="muted">{step.why}</p>
              {step.id === "gateway" && gatewayError !== undefined && <p className="form-error" role="status">{gatewayError}</p>}
              {!step.done && (step.goTo === "name"
                ? nameForm
                : <button type="button" className="small-button" onClick={() => goTo(step.goTo as "crew" | "settings")}>{step.action}</button>)}
            </div>
          </li>
        ))}
      </ol>
      <p className="wt-start-agent">
        Rather have a coding agent do this for you?{" "}
        <button type="button" className="link-button" onClick={() => goTo("access")}>Connect one in Agent access</button>
      </p>
    </section>
  );
}

/** The Get started tab: a welcome and the checklist, ticked from the World as it is now (Requirement 1). */
export function GetStarted({ view, goTab, setView }: Readonly<{
  view: MemberWorldView;
  goTab: (tab: "crew" | "settings" | "access") => void;
  setView: (view: MemberWorldView) => void;
}>) {
  const environmentId = view.world.id;
  const gateways = useGateways(environmentId, "");
  const { rename, uploadPortrait, savePortrait } = useOwnProfile(environmentId, setView);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const me = view.me;
  return (
    <>
      <StartChecklist steps={startSteps(view, gateways.gateways)} goTo={goTab} gatewayError={gateways.error}
        nameForm={<div className="wt-start-name"><NameFirst onSave={rename} onPortrait={() => setPortraitOpen(true)} /></div>} />
      {me !== undefined && (
        <MemberPortraitDialog worldId={environmentId} me={me} change={savePortrait} upload={uploadPortrait} onRename={rename}
          open={portraitOpen} onClose={() => setPortraitOpen(false)} />
      )}
    </>
  );
}
