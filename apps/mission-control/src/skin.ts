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

/**
 * A URL the page can draw: the public picture as is, a member's picture
 * fetched with the session (the browser keeps it a day) and shown from memory.
 */
export function useBackdrop(theme: WorldTheme | null | undefined): string | null {
  const url = backdropOf(theme);
  return useMemberPicture(url, url !== null && PUBLIC_BACKDROP.test(url));
}

const PUBLIC_STILL = /^\/api\/world\/stills\/[0-9a-f-]{36}\.jpg$/u;
const MEMBER_STILL = /^\/api\/worlds\/[0-9a-f-]{36}\/stills\/[0-9a-f-]{36}\.jpg$/u;

/** A device still the page can draw: public as is, a member's fetched with the session. */
export function useStill(url: string | null | undefined): string | null {
  const ours = typeof url === "string" && (PUBLIC_STILL.test(url) || MEMBER_STILL.test(url)) ? url : null;
  return useMemberPicture(ours, ours !== null && PUBLIC_STILL.test(ours));
}

function useMemberPicture(url: string | null, isPublic: boolean): string | null {
  const [loaded, setLoaded] = useState<Readonly<{ url: string; objectUrl: string | null }>>();
  useEffect(() => {
    if (url === null || isPublic || typeof window === "undefined") return;
    let active = true;
    let pending = memberPictures.get(url);
    if (pending === undefined) {
      const token = currentAccessToken();
      pending = fetch(url, token ? { headers: { authorization: `Bearer ${token}` } } : {})
        .then(async (response) => (response.ok ? URL.createObjectURL(await response.blob()) : null))
        .catch(() => null);
      memberPictures.set(url, pending);
      void pending.then((objectUrl) => { if (objectUrl === null) memberPictures.delete(url); });
    }
    void pending.then((objectUrl) => { if (active) setLoaded({ url, objectUrl }); });
    return () => { active = false; };
  }, [url, isPublic]);
  if (url === null) return null;
  if (isPublic) return url;
  return loaded?.url === url ? loaded.objectUrl : null;
}

/** CSS custom properties for a skin, or nothing for the default look. */
export function skinStyle(theme: WorldTheme | null | undefined, backdrop: string | null = null): CSSProperties | undefined {
  if (!theme) return undefined;
  const c = theme.colors;
  if (Object.values(c).some((value) => !HEX.test(value))) return undefined;
  // Only our own picture routes, or a picture already fetched into memory.
  if (backdrop !== null && !PUBLIC_BACKDROP.test(backdrop) && !backdrop.startsWith("blob:")) backdrop = null;
  return {
    "--bg": c.background, "--surface": c.surface, "--field": c.field, "--text": c.text, "--text-soft": c.textSoft,
    "--muted": c.muted, "--border": c.border, "--rule": c.rule, "--accent": c.accent, "--accent-text": c.accentText,
    "--positive": c.positive, "--caution": c.caution,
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
