import { describe, expect, it } from "vitest";

import { BedrockChannelModel, MATE_SYSTEM_CLIPS, mateTurnSchema, validateMateTurn, withClips as withClipsNote, type MateTurnInput, type OwnClip } from "./channel.js";

/** Camera detections with clips, Requirement 5: a Mate may show one of its own Body's clips, never watch one. */
const base: MateTurnInput = {
  mate: {
    id: "mate-1", name: "Pip", identitySummary: "A camera.", body: "Porch camera", senses: [], actions: [],
    beliefs: [], goals: [], feelings: [], memories: [],
  } as unknown as MateTurnInput["mate"],
  crew: [],
  recent: [],
  situation: "",
  facts: [],
  actsOnItsOwn: false,
} as unknown as MateTurnInput;

const clip: OwnClip = { id: "clip-1", of: "obs-1", at: "Fri 02:14", summary: "Motion on the porch." };
const withClips = (...clips: OwnClip[]): MateTurnInput => ({ ...base, clips });
const turn = (raw: Record<string, unknown>, input: MateTurnInput) => {
  const rescues: string[] = [];
  const value = validateMateTurn(
    { say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] }, ...raw }, input, (what) => rescues.push(what));
  return { turn: value, rescues };
};
const schemaOf = (input: MateTurnInput) => mateTurnSchema(input) as { required: string[]; properties: Record<string, { enum?: string[] }> };

describe("a Mate shows one of its own clips (Camera detections with clips, Requirement 5)", () => {
  it("is offered a clip only when its own device recorded one, by the clip's id", () => {
    expect(schemaOf(base).properties).not.toHaveProperty("clip");
    expect(schemaOf(base).required).not.toContain("clip");
    const offered = schemaOf(withClips(clip, { ...clip, id: "clip-2", of: "obs-2" }));
    expect(offered.properties.clip?.enum).toEqual(["", "clip-1", "clip-2"]);
    expect(offered.required).toContain("clip");
  });

  it("keeps a clip it was offered, with a line", () => {
    const shown = turn({ say: "Here is what the porch saw.", clip: "clip-1" }, withClips(clip));
    expect(shown.turn.clip).toBe("clip-1");
    expect(shown.rescues).toEqual([]);
  });

  it("drops a clip it was not offered, one without a line, and an empty one", () => {
    const stranger = turn({ say: "Look.", clip: "clip-9" }, withClips(clip));
    expect(stranger.turn).not.toHaveProperty("clip");
    expect(stranger.rescues).toContain("showed a clip it was not offered");
    const silent = turn({ clip: "clip-1" }, withClips(clip));
    expect(silent.turn).not.toHaveProperty("clip");
    expect(silent.rescues).toContain("showed a clip without saying anything");
    const none = turn({ say: "Nothing to show.", clip: "" }, withClips(clip));
    expect(none.turn).not.toHaveProperty("clip");
    expect(none.rescues).toEqual([]);
    expect(turn({ say: "Look.", clip: "clip-1" }, base).turn).not.toHaveProperty("clip");
  });

  it("gives the model the clips' ids and what each detection reported, and never a clip's frames", async () => {
    const sent: { text?: string; image?: unknown; video?: unknown }[][] = [];
    const answer = { say: "Here it is.", addressMateIds: [], showImage: false, picture: "", clip: "clip-1", propose: { action: "", settings: [] } };
    const client = {
      send: async (command: { input: { messages: { content: { text?: string }[] }[] } }) => {
        sent.push(command.input.messages[0]!.content);
        return { stopReason: "end_turn", output: { message: { content: [{ text: JSON.stringify(answer) }] } } };
      },
    };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    const result = await model.speak(withClips(clip));
    expect(result.clip).toBe("clip-1");
    const content = sent[0]!;
    const data = JSON.parse(content[0]!.text!) as { clips: OwnClip[] };
    expect(data.clips).toEqual([clip]);
    expect(content.some((block) => block.video !== undefined)).toBe(false);
    expect(content.some((block) => block.image !== undefined)).toBe(false);
  });
});

describe("the clips note (Camera detections with clips, Requirement 5.3)", () => {
  it("is added to the system prompt only for a Mate offered clips, and says it cannot watch them", () => {
    expect(withClipsNote("SYSTEM", {})).toBe("SYSTEM");
    expect(withClipsNote("SYSTEM", { clips: [] })).toBe("SYSTEM");
    expect(withClipsNote("SYSTEM", { clips: [clip] })).toBe(`SYSTEM\n${MATE_SYSTEM_CLIPS}`);
    expect(MATE_SYSTEM_CLIPS).toContain("you cannot watch them");
  });
});
