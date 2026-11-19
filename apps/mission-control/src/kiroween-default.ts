/**
 * Kiroween mode: the Halloween night version of the Animates look.
 * This file has no imports so the Vite config can read it to write the
 * start-up script into index.html.
 */
export type KiroweenMode = "on" | "off";

/** What a visitor sees before they use the switch. The owner changes this by hand. */
export const KIROWEEN_DEFAULT: KiroweenMode = "on";

/** Where the visitor's own choice is kept in their browser. */
export const KIROWEEN_KEY = "animates.kiroween";

/** The homepage's hero picture for each mode. */
export const HERO_PICTURES: Readonly<Record<KiroweenMode, string>> = {
  on: "/art/hero-night.jpg",
  off: "/art/hero-day.jpg",
};

/** The visitor's choice wins; without one, the default. */
export function kiroweenOn(choice: KiroweenMode | null, fallback: KiroweenMode = KIROWEEN_DEFAULT): boolean {
  return (choice ?? fallback) === "on";
}

/**
 * The script index.html runs before the app: it sets data-kiroween on <html>
 * and, on the homepage, preloads that mode's hero, so the first paint is
 * already in the right mode. It reads one key and builds no HTML.
 */
export function kiroweenScript(fallback: KiroweenMode = KIROWEEN_DEFAULT): string {
  return [
    "(function(){",
    `var m=${JSON.stringify(fallback)};`,
    `try{var v=window.localStorage.getItem(${JSON.stringify(KIROWEEN_KEY)});if(v==="on"||v==="off")m=v;}catch(e){}`,
    "document.documentElement.setAttribute(\"data-kiroween\",m);",
    "if(window.location.pathname===\"/\"){var l=document.createElement(\"link\");l.rel=\"preload\";l.as=\"image\";",
    `l.href=m==="on"?${JSON.stringify(HERO_PICTURES.on)}:${JSON.stringify(HERO_PICTURES.off)};`,
    "l.setAttribute(\"fetchpriority\",\"high\");document.head.appendChild(l);}",
    "})();",
  ].join("");
}
