/**
 * The most a State reading from a Tuya device may age before it is called old. This is the protocol's default
 * (`oldAfterMinutes`); shortcut: the per-device Gateway setting is not carried here, upgrade when the World carries it.
 * Kept in its own file with no imports, so the web page can use it as `@dead-reckoning/domain/reading-age`.
 */
export const OLD_READING_MINUTES = 180;
