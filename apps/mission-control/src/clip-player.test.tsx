import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { isValidElement, type ReactElement, type ReactNode } from "react";

import { ClipPlayer, ClipPlayerView, clipDelayNote, fetchClip, playUnlessReduced, type ClipLink } from "./ClipPlayer.js";
import { DeviceClips, type DeviceClipEntry } from "./DevicePage.js";
import { Channel, type ChannelEntry } from "./Platform.js";

/** Camera detections with clips, Requirement 4: a clip plays only when someone presses play, through a short-lived link. */
describe("ClipPlayer", () => {
  it("shows Play clip and asks for no link until it is pressed", () => {
    const link = vi.fn(async () => ({ url: "https://example.com/clip.mp4" }));
    const html = renderToStaticMarkup(<ClipPlayer link={link} />);
    expect(html).toContain("Play clip");
    expect(html).not.toContain("<video");
    expect(link).not.toHaveBeenCalled();
  });

  it("uses a label it is given", () => {
    const html = renderToStaticMarkup(<ClipPlayer link={async () => ({ url: "x" })} label="Watch recording" />);
    expect(html).toContain("Watch recording");
    expect(html).not.toContain("Play clip");
  });

  it("pressing Play clip asks for the link once, and the video it then shows plays that link", async () => {
    // The button's own press handler is the onPlay it was given.
    const onPlay = vi.fn();
    const view = ClipPlayerView({ clip: undefined, loading: false, error: undefined, onPlay }) as ReactElement<{ children: ReactNode }>;
    const button = (Array.isArray(view.props.children) ? view.props.children : [view.props.children])
      .find((child): child is ReactElement<{ onClick: () => void }> => isValidElement(child) && child.type === "button");
    button!.props.onClick();
    expect(onPlay).toHaveBeenCalledOnce();
    // What onPlay runs: the link is fetched, and the clip it gives is what the view then shows.
    const link = vi.fn(async (): Promise<ClipLink> => ({ url: "https://example.com/c.mp4", startsAfterSeconds: 2 }));
    let shown: ClipLink | undefined;
    const loading: boolean[] = [];
    await fetchClip(link, { clip: (clip) => { shown = clip; }, loading: (value) => loading.push(value), error: () => undefined });
    expect(link).toHaveBeenCalledOnce();
    expect(loading).toEqual([true, false]);
    const html = renderToStaticMarkup(<ClipPlayerView clip={shown} loading={false} error={undefined} onPlay={() => undefined} />);
    expect(html).toContain('<video class="clip-video" src="https://example.com/c.mp4"');
    expect(html).toContain("about 2 seconds after the detection");
  });

  it("says why a clip can't be played when its link fails", async () => {
    let said: string | undefined;
    await fetchClip(async () => { throw new Error("That clip isn't available."); }, { clip: () => undefined, loading: () => undefined, error: (error) => { said = error; } });
    expect(said).toBe("That clip isn't available.");
  });

  it("plays the clip the viewer pressed for, and leaves it paused when they asked for less motion", () => {
    const video = { play: vi.fn(async () => undefined) };
    playUnlessReduced(video, true);
    expect(video.play).not.toHaveBeenCalled();
    playUnlessReduced(video, false);
    expect(video.play).toHaveBeenCalledOnce();
    expect(() => playUnlessReduced(null, false)).not.toThrow();
  });

  it("shows the video with its controls once the link has come, and never plays it by itself", () => {
    const html = renderToStaticMarkup(<ClipPlayerView clip={{ url: "https://example.com/clip.mp4" }} loading={false} error={undefined} onPlay={() => undefined} />);
    expect(html).toContain("<video");
    expect(html).toContain('src="https://example.com/clip.mp4"');
    expect(html).toContain("controls");
    expect(html).not.toMatch(/autoplay/iu);
    expect(html).not.toContain("Play clip");
  });

  it("says it is loading while the link comes, and offers to try again when it fails", () => {
    expect(renderToStaticMarkup(<ClipPlayerView clip={undefined} loading error={undefined} onPlay={() => undefined} />)).toContain("Loading clip");
    const failed = renderToStaticMarkup(<ClipPlayerView clip={undefined} loading={false} error="The clip isn't available." onPlay={() => undefined} />);
    expect(failed).toContain("Try the clip again");
    expect(failed).toContain("role=\"alert\"");
  });

  it("says how long after the detection the clip begins, from the link or as already known", () => {
    expect(clipDelayNote(2.4)).toBe("The clip starts about 2 seconds after the detection.");
    expect(clipDelayNote(1)).toBe("The clip starts about 1 second after the detection.");
    expect(clipDelayNote(0.3)).toBeNull();
    expect(clipDelayNote(null)).toBeNull();
    const linked = renderToStaticMarkup(<ClipPlayerView clip={{ url: "x", startsAfterSeconds: 3 }} loading={false} error={undefined} onPlay={() => undefined} />);
    expect(linked).toContain("about 3 seconds after the detection");
    expect(renderToStaticMarkup(<ClipPlayer link={async () => ({ url: "x" })} startsAfterSeconds={2} />)).toContain("about 2 seconds");
  });
});

describe("clips in the Channel and on the device page (Requirements 4.3, 4.4, 5.2)", () => {
  const entry = (over: Partial<ChannelEntry>): ChannelEntry => ({
    id: "line-1", at: "2026-11-26T10:00:00.000Z", kind: "mate", speaker: "Porch", mateId: "mate-1", text: "Here it is.",
    addressedTo: [], wake: "member", showedPicture: false, ...over,
  } as ChannelEntry);

  it("plays a clip a line carries, and none for a line without one", () => {
    const withClip = renderToStaticMarkup(<Channel entries={[entry({ showedPicture: true, clipUrl: "/api/worlds/w/clips/c1" })]} />);
    expect(withClip).toContain("Play clip");
    expect(withClip).not.toContain("Showed the channel a picture.");
    const without = renderToStaticMarkup(<Channel entries={[entry({ clipUrl: null })]} />);
    expect(without).not.toContain("Play clip");
  });

  it("lists a device's clips, each with its still and the clip below it", () => {
    const clips: DeviceClipEntry[] = [{
      id: "c1", observationId: "o1", at: "2026-11-26T10:00:00.000Z", summary: "Motion on the porch.",
      pictureUrl: "/api/world/stills/s1.jpg", clipUrl: "/api/worlds/w/clips/c1", startsAfterSeconds: 2,
    }];
    const html = renderToStaticMarkup(<DeviceClips clips={clips} />);
    expect(html).toContain("Motion on the porch.");
    expect(html).toContain("Play clip");
    expect(html).toContain("about 2 seconds after the detection");
    expect(html.indexOf("channel-picture")).toBeLessThan(html.indexOf("Play clip"));
    expect(renderToStaticMarkup(<DeviceClips clips={[]} />)).toBe("");
  });
});
