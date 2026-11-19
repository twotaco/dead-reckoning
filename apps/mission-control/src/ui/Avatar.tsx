import type { CSSProperties } from "react";

import { usePortrait } from "../skin.js";

/** A Mate's initial: its first character, upper-cased. */
export function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? "?" : first.toLocaleUpperCase();
}

/** A hue from a name, so each Mate keeps its own ring colour in every skin. */
export function hueOf(name: string): number {
  let hue = 0;
  for (const char of name) hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return hue;
}

/**
 * A Mate's face: its portrait when it has one at one of our picture
 * addresses, otherwise its initial in a ring tuned to the skin's accent.
 */
export function Avatar({ name, portraitUrl, size }: Readonly<{
  name: string;
  portraitUrl?: string | null | undefined;
  size?: "small" | "large" | undefined;
}>) {
  const src = usePortrait(portraitUrl);
  const style = { "--ring": `color-mix(in oklch, var(--accent) 45%, hsl(${hueOf(name)} 75% 58%))` } as CSSProperties;
  const className = `wt-avatar${size ? ` ${size}` : ""}`;
  return src !== null
    ? <span className={className} style={style}><img src={src} alt={name} width={96} height={96} loading="lazy" /></span>
    : <span className={className} style={style} role="img" aria-label={name}>{initialOf(name)}</span>;
}
