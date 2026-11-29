/**
 * The most a State reading from a Tuya device may age before it is called old. This is the protocol's default
 * (`oldAfterMinutes`); shortcut: the per-device Gateway setting is not carried here, upgrade when the World carries it.
 * Kept in its own file with no imports, so the web page can use it as `@dead-reckoning/domain/reading-age`.
 */
export const OLD_READING_MINUTES = 180;

/**
 * The sentence the Gateway ends a Tuya reading's summary with when the device did not give its own time. A Card leaves
 * it out: the reading's age is shown and given to the Mates without it. A test checks it against the Gateway's own.
 */
export const DEVICE_TIME_UNKNOWN = "The device's own time was not available.";
