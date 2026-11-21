import { useEffect, useState, type CSSProperties } from "react";

import { currentAccessToken } from "./session.js";

/** A world's skin as the API returns it (validated server-side). */
export type WorldTheme = Readonly<{
  schemaVersion: 2;
  name: string;
  colors: Readonly<{
    background: string; surface: string; field: string; text: string; textSoft: string; muted: string;
    border: string; rule: string; accent: string; accentText: string; positive: string; caution: string;
  }>;
  headingFont: string;
  bodyFont: string;
  headingCase: "normal" | "uppercase";
  radius: number;
  backdrop: Readonly<{ imageId: string }> | null;
  /** Where the painted background loads from; added by the API. */
  backdropUrl?: string | null;
}>;

// Checked again here so the browser never builds CSS or a URL from anything else.
const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,39}$/u;
const HEX = /^#[0-9a-f]{6}$/iu;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// The public world's picture loads openly; a member's world loads it with the session.
const PUBLIC_BACKDROP = new RegExp(`^/api/world/skin/${UUID}\\.jpg$`, "u");
const MEMBER_BACKDROP = new RegExp(`^/api/worlds/${UUID}/skin/${UUID}\\.jpg$`, "u");

function fontStack(name: string): string {
  return FONT_NAME.test(name) ? `"${name}", system-ui, sans-serif` : "system-ui, sans-serif";
}

/** The painted background's address, when it is one of ours. */
export function backdropOf(theme: WorldTheme | null | undefined): string | null {
  const url = theme?.backdropUrl;
  return typeof url === "string" && (PUBLIC_BACKDROP.test(url) || MEMBER_BACKDROP.test(url)) ? url : null;
}

// Pictures never change under their id, so each is fetched once per page load.
const memberPictures = new Map<string, Promise<string | null>>();
/** The pictures already in memory, so a line drawn again shows its picture from the first frame. */
const readyPictures = new Map<string, string>();

/**
 * Hands the page a picture it already holds for a World address, such as the reader's own picture just sent:
 * the line shows it at once from memory, rather than fetching it again.
 */
export function rememberPicture(url: string, objectUrl: string): void {
  readyPictures.set(url, objectUrl);
  memberPictures.set(url, Promise.resolve(objectUrl));
}

/**
 * A URL the page can draw: the public picture as is, a member's picture
 * fetched with the session (the browser keeps it a day) and shown from memory.
 */
export function useBackdrop(theme: WorldTheme | null | undefined): string | null {
  const url = backdropOf(theme);
  return useMemberPicture(url, url !== null && PUBLIC_BACKDROP.test(url));
}

/** A World picture (a skin's backdrop or a Mate's portrait), when the address is one of ours. */
export function picturePath(url: string | null | undefined): string | null {
  return typeof url === "string" && (PUBLIC_BACKDROP.test(url) || MEMBER_BACKDROP.test(url)) ? url : null;
}

/** A Mate's portrait the page can draw: public as is, a member's fetched with the session. */
export function usePortrait(url: string | null | undefined): string | null {
  const ours = picturePath(url);
  return useMemberPicture(ours, ours !== null && PUBLIC_BACKDROP.test(ours));
}

const PUBLIC_STILL =/^\/api\/world\/stills\/[0-9a-f-]{36}\.jpg$/u;
const MEMBER_STILL = /^\/api\/worlds\/[0-9a-f-]{36}\/stills\/[0-9a-f-]{36}\.jpg$/u;

/** A device still the page can draw: public as is, a member's fetched with the session. */
export function useStill(url: string | null | undefined): string | null {
  return useStillState(url).src;
}

/** A device still, and whether it is still on its way (so the page can keep its place). */
export function useStillState(url: string | null | undefined): Readonly<{ src: string | null; loading: boolean }> {
  const ours = typeof url === "string" && (PUBLIC_STILL.test(url) || MEMBER_STILL.test(url)) ? url : null;
  return useMemberPictureState(ours, ours !== null && PUBLIC_STILL.test(ours));
}

function useMemberPicture(url: string | null, isPublic: boolean): string | null {
  return useMemberPictureState(url, isPublic).src;
}

function useMemberPictureState(url: string | null, isPublic: boolean): Readonly<{ src: string | null; loading: boolean }> {
  const ready = url === null ? undefined : readyPictures.get(url);
  const [loaded, setLoaded] = useState<Readonly<{ url: string; objectUrl: string | null }> | undefined>(
    url !== null && ready !== undefined ? { url, objectUrl: ready } : undefined);
  useEffect(() => {
    if (url === null || isPublic || readyPictures.has(url) || typeof window === "undefined") return;
    let active = true;
    let pending = memberPictures.get(url);
    if (pending === undefined) {
      const token = currentAccessToken();
      pending = fetch(url, token ? { headers: { authorization: `Bearer ${token}` } } : {})
        .then(async (response) => (response.ok ? URL.createObjectURL(await response.blob()) : null))
        .catch(() => null);
      memberPictures.set(url, pending);
      void pending.then((objectUrl) => {
        if (objectUrl === null) memberPictures.delete(url);
        else readyPictures.set(url, objectUrl);
      });
    }
    void pending.then((objectUrl) => { if (active) setLoaded({ url, objectUrl }); });
    return () => { active = false; };
  }, [url, isPublic]);
  if (url === null) return { src: null, loading: false };
  if (ready !== undefined) return { src: ready, loading: false };
  if (isPublic) return { src: url, loading: false };
  return loaded?.url === url ? { src: loaded.objectUrl, loading: false } : { src: null, loading: true };
}

/**
 * The look a World wears when its owner has not chosen a skin: the Animates
 * look's colours and fonts, in the same shape as any skin, so the World
 * template reads one kind of data.
 */
export const DEFAULT_SKIN: WorldTheme = {
  schemaVersion: 2,
  name: "Animates",
  colors: {
    background: "#FBF9F6", surface: "#FFFFFF", field: "#F6F3EE", text: "#17152B", textSoft: "#46435F", muted: "#5F5C78",
    border: "#D9D3C8", rule: "#ECE7DF", accent: "#17152B", accentText: "#FFFFFF", positive: "#1F8A5B", caution: "#B4461B",
  },
  headingFont: "Fraunces",
  bodyFont: "Figtree",
  headingCase: "normal",
  radius: 16,
  backdrop: null,
};

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two #rrggbb colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on the colour (one of them always reaches 4.5:1): text for a filled button in any skin colour. */
export function readableOn(color: string): "#000000" | "#FFFFFF" {
  return contrastRatio("#000000", color) >= contrastRatio("#FFFFFF", color) ? "#000000" : "#FFFFFF";
}

/** CSS custom properties for a skin; a World without one wears DEFAULT_SKIN. */
export function skinStyle(theme: WorldTheme | null | undefined, backdrop: string | null = null): CSSProperties | undefined {
  if (!theme) return skinStyle(DEFAULT_SKIN);
  const c = theme.colors;
  if (Object.values(c).some((value) => !HEX.test(value))) return skinStyle(DEFAULT_SKIN);
  // Only our own picture routes, or a picture already fetched into memory.
  if (backdrop !== null && !PUBLIC_BACKDROP.test(backdrop) && !backdrop.startsWith("blob:")) backdrop = null;
  return {
    "--bg": c.background, "--surface": c.surface, "--field": c.field, "--text": c.text, "--text-soft": c.textSoft,
    "--muted": c.muted, "--border": c.border, "--rule": c.rule, "--accent": c.accent, "--accent-text": c.accentText,
    "--positive": c.positive, "--caution": c.caution, "--caution-text": readableOn(c.caution),
    "--radius": `${Math.max(0, Math.min(20, Math.round(theme.radius)))}px`,
    "--font-body": fontStack(theme.bodyFont),
    "--font-heading": fontStack(theme.headingFont),
    "--heading-case": theme.headingCase === "uppercase" ? "uppercase" : "none",
    "--pattern": "none",
    "--backdrop": backdrop === null ? "none" : `url("${backdrop}")`,
  } as CSSProperties;
}

/** Loads the skin's two fonts from Google Fonts (checked names only). */
export function useSkinFonts(theme: WorldTheme | null | undefined): void {
  const families = theme ? [theme.headingFont, theme.bodyFont].filter((name) => FONT_NAME.test(name)) : [];
  const href = families.length === 0 ? null
    : `https://fonts.googleapis.com/css2?${[...new Set(families)].map((name) => `family=${encodeURIComponent(name).replaceAll("%20", "+")}`).join("&")}&display=swap`;
  useEffect(() => {
    if (href === null || typeof document === "undefined") return;
    if (document.querySelector(`link[data-skin-font="${href}"]`)) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.skinFont = href;
    document.head.appendChild(link);
  }, [href]);
}
