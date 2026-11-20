import { useKiroween } from "../kiroween.js";

/**
 * The Animates mark: a device glancing sideways, its antenna sending a signal.
 * In Kiroween the same device wears a bedsheet, antenna poking through.
 * The brand's text names it, so the mark itself is decoration.
 */
export function BrandMark() {
  const [kiroween] = useKiroween();
  return kiroween ? (
    <svg className="pl-mark" viewBox="0 0 64 64" width="36" height="36" aria-hidden="true" focusable="false" data-mark="ghost">
      <path d="M8 39C8 23 18 15 32 15s24 8 24 24v21l-8-5-8 5-8-5-8 5-8-5-8 5z" fill="#F3F0FF" />
      <path d="M43 18L47 11" stroke="#B9B5D6" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="48.5" cy="8.5" r="4.8" fill="#FF9A3C" />
      <path d="M56 3a8.5 8.5 0 0 1 0 12" fill="none" stroke="#FF9A3C" strokeWidth="3" strokeLinecap="round" />
      <ellipse cx="24" cy="36" rx="5.5" ry="7" fill="#0E1022" />
      <ellipse cx="40" cy="36" rx="5.5" ry="7" fill="#0E1022" />
      <circle cx="26" cy="35" r="2" fill="#FFFFFF" />
      <circle cx="42" cy="35" r="2" fill="#FFFFFF" />
    </svg>
  ) : (
    <svg className="pl-mark" viewBox="0 0 64 64" width="36" height="36" aria-hidden="true" focusable="false" data-mark="device">
      <path d="M44 19L48 12" stroke="#17152B" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="49.5" cy="9.5" r="5" fill="#F2A541" />
      <path d="M57 3.5a8.5 8.5 0 0 1 0 12" fill="none" stroke="#F2A541" strokeWidth="3" strokeLinecap="round" />
      <rect x="6" y="18" width="52" height="40" rx="15" fill="#17152B" />
      <circle cx="23" cy="37" r="8" fill="#FFFFFF" />
      <circle cx="41" cy="37" r="8" fill="#FFFFFF" />
      <circle cx="26.5" cy="38" r="4" fill="#17152B" />
      <circle cx="44.5" cy="38" r="4" fill="#17152B" />
    </svg>
  );
}
