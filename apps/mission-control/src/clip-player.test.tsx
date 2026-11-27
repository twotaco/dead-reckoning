import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ClipPlayer } from "./ClipPlayer.js";

describe("ClipPlayer", () => {
  it("renders a Play clip button in its initial state", () => {
    const link = vi.fn().mockResolvedValue({ url: "https://example.com/clip.mp4" });
    const html = renderToStaticMarkup(<ClipPlayer link={link} />);
    expect(html).toContain("Play clip");
    expect(html).toContain("clip-play-button");
    expect(html).not.toContain("<video");
  });

  it("does not call the link function until activated", () => {
    const link = vi.fn().mockResolvedValue({ url: "https://example.com/clip.mp4" });
    renderToStaticMarkup(<ClipPlayer link={link} />);
    expect(link).not.toHaveBeenCalled();
  });

  it("uses a custom label when provided", () => {
    const link = vi.fn().mockResolvedValue({ url: "https://example.com/clip.mp4" });
    const html = renderToStaticMarkup(<ClipPlayer link={link} label="Watch recording" />);
    expect(html).toContain("Watch recording");
    expect(html).not.toContain("Play clip");
  });

  it("renders inside a clip-player container", () => {
    const link = vi.fn().mockResolvedValue({ url: "https://example.com/clip.mp4" });
    const html = renderToStaticMarkup(<ClipPlayer link={link} />);
    expect(html).toContain('class="clip-player"');
  });
});
