import type { ActionOutcomeInput, ChannelCapability, DeviceActionSummary } from "@dead-reckoning/postgres";

/** One action a Mate proposed in a scene. Nobody approves in a scene, so an unfinished one counts as approved and waiting for its device. */
export type SceneActionRecord = {
  id: string;
  providerId: string;
  mateId: string;
  /** The capability's name. */
  action: string;
  command: Record<string, unknown>;
  label: string;
  entry: ChannelCapability["action"];
  purpose: string;
  /** The Channel line that proposed it; a scene does not keep it, so null. */
  askedIn: string | null;
  createdAt: string;
  finishedAt: string | null;
  resultObservationId: string | null;
  resultMediaIds: readonly string[];
  /** A Mate knows its Body: a use for itself, whose result reaches only its Mate. */
  forItself?: boolean;
  /** The line that proposed it and the member's line that asked for it, as the database keeps them; the Episode_Eval reads them. */
  proposedIn?: string | null;
  askedInLine?: string | null;
};

/** What a result looks like: a picture (it carries an image, or comes from a camera's frame), or another reading. */
export type ResultKind = "picture" | "reading";

export function resultKind(sense: { capability: string; image?: string }): ResultKind {
  return sense.image !== undefined || /camera|frame/u.test(sense.capability) ? "picture" : "reading";
}

/** A picture answers only an action that returns a picture; another reading answers one that returns a reading or a path. */
function fits(result: ResultKind, returns: string | undefined): boolean {
  return result === "picture" ? returns === "picture" : returns === "reading" || returns === "path";
}

/** An action as the database reports it. */
export function sceneActionSummary(action: SceneActionRecord): DeviceActionSummary {
  const finished = action.finishedAt !== null;
  return {
    id: action.id, providerId: action.providerId, capability: action.action, requestedBy: "mate",
    approvalStatus: finished ? "approved" : "pending", commandStatus: finished ? "sent" : "not_claimed", outcome: finished ? "inconclusive" : null,
    reason: null, cited: [], command: action.command as DeviceActionSummary["command"], response: null, blockedReason: null, createdAt: action.createdAt,
    finishedAt: action.finishedAt, channelMessageId: action.askedIn, purpose: action.purpose, label: action.label, resultMediaIds: action.resultMediaIds,
    ...(action.forItself === true ? { forItself: true } : {}),
  };
}

/**
 * The scene's stand-in for the database's action records, so a picture that answers an action is linked to it and reported
 * as the live Channel does (`recordActionResult`, `outcomeOf`). A result answers the newest open action of its own device.
 */
export function createSceneActionLog() {
  const actions: SceneActionRecord[] = [];
  const open = (providerId: string) => actions.filter((action) => action.providerId === providerId && action.finishedAt === null);
  return {
    actions,
    open,
    /** The newest open action of a device, or undefined when there is none. */
    newestOpen: (providerId: string): SceneActionRecord | undefined => open(providerId).at(-1),
    /** The newest open action of a device whose entry says it returns this kind of result, or undefined. */
    newestOpenFor: (providerId: string, result: ResultKind): SceneActionRecord | undefined =>
      open(providerId).filter((action) => fits(result, action.entry?.returns)).at(-1),
    add: (action: SceneActionRecord) => { actions.push(action); },
    /** Links a result to its open action and finishes it, as the board's report does. False when it is not that device's open action. */
    answer: (actionId: string, observation: { id: string; providerId: string; mediaIds: readonly string[] }, at: string): boolean => {
      const action = actions.find((item) => item.id === actionId && item.providerId === observation.providerId && item.finishedAt === null);
      if (action === undefined) return false;
      action.finishedAt = at;
      action.resultObservationId = observation.id;
      action.resultMediaIds = observation.mediaIds;
      return true;
    },
    /** What the Channel's outcome handler reads about an action, or null when there is none. */
    outcomeOf: (actionId: string, deviceAlias: string, lineExists: boolean): ActionOutcomeInput | null => {
      const action = actions.find((item) => item.id === actionId);
      return action === undefined ? null : {
        action: sceneActionSummary(action), deviceAlias, mateId: action.mateId, askedIn: action.askedIn, claimedAt: action.createdAt,
        resultObservationId: action.resultObservationId, movement: false, lineExists, entry: action.entry,
      };
    },
  };
}
