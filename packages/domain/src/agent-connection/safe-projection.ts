/**
 * Setup Safe Projection infrastructure (task 5.3).
 *
 * Requirements: 4.10, 7.16, 7.17, 8.9
 *
 * A projector builds a brand-new object from a declared schema. It never
 * copies or deletes fields on the source, so a field nobody declared cannot
 * reach an agent-facing result however the source is shaped or aliased.
 * A source that does not match the declared shape is rejected whole.
 */

/** One declared field: a primitive kind, a string with a length limit, a nested object, or an array of one element schema. */
export type FieldSchema =
  | "string"
  | "number"
  | "boolean"
  | Readonly<{ text: number }>
  | Readonly<{ nullable: FieldSchema }>
  | Readonly<{ optional: FieldSchema }>
  | Readonly<{ array: FieldSchema; maxItems: number }>
  | Readonly<{ object: ObjectSchema }>;

export type ObjectSchema = Readonly<Record<string, FieldSchema>>;

/** Carries only the path of the first mismatch, never any source value. */
export class ProjectionRejectedError extends Error {
  constructor(readonly path: string) {
    super(`Source does not match the projection schema at ${path}`);
    this.name = "ProjectionRejectedError";
  }
}

const MAX_DEPTH = 8;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function read(source: Record<string, unknown>, key: string, path: string): unknown {
  // Own data properties only: no inherited value and no accessor that could run code.
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new ProjectionRejectedError(path);
  }
  return descriptor.value as unknown;
}

function project(schema: FieldSchema, value: unknown, path: string, depth: number): unknown {
  if (depth > MAX_DEPTH) {
    throw new ProjectionRejectedError(path);
  }
  if (typeof schema === "string") {
    if (typeof value !== schema) {
      throw new ProjectionRejectedError(path);
    }
    if (schema === "number" && !Number.isFinite(value as number)) {
      throw new ProjectionRejectedError(path);
    }
    return value;
  }
  if ("text" in schema) {
    // A string no longer than the web app allows for that field. Stored text can be longer (a Mate
    // loaded from a file, say), so a longer one is cut to the limit and ends with "..."; only a
    // value that is not a string is rejected.
    if (typeof value !== "string") {
      throw new ProjectionRejectedError(path);
    }
    return value.length > schema.text ? `${value.slice(0, Math.max(0, schema.text - 3))}...` : value;
  }
  if ("optional" in schema) {
    return project(schema.optional, value, path, depth + 1);
  }
  if ("nullable" in schema) {
    return value === null ? null : project(schema.nullable, value, path, depth + 1);
  }
  if ("array" in schema) {
    if (!Array.isArray(value) || value.length > schema.maxItems) {
      throw new ProjectionRejectedError(path);
    }
    return Object.freeze(
      (value as unknown[]).map((item, index) =>
        project(schema.array, item, `${path}[${index}]`, depth + 1)),
    );
  }
  if (!isPlainRecord(value)) {
    throw new ProjectionRejectedError(path);
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(schema.object)) {
    const childPath = `${path}.${key}`;
    const child = schema.object[key]!;
    // An optional field that is absent from the source is absent from the result.
    if (typeof child === "object" && "optional" in child && !Object.hasOwn(value, key)) continue;
    out[key] = project(child, read(value, key, childPath), childPath, depth + 1);
  }
  return Object.freeze(out);
}

export type SafeProjector<T> = ((source: unknown) => T) & Readonly<{ operation: string }>;

const createdProjectors = new WeakSet<object>();

/** Builds a projector for one operation from its explicit allowlist schema. */
export function createSafeProjector<T>(operation: string, schema: ObjectSchema): SafeProjector<T> {
  const projector = ((source: unknown): T =>
    project({ object: schema }, source, operation, 0) as T) as SafeProjector<T>;
  Object.defineProperty(projector, "operation", { value: operation, enumerable: true });
  Object.freeze(projector);
  createdProjectors.add(projector);
  return projector;
}

/** True only for a function made by createSafeProjector. */
export function isSafeProjector(candidate: unknown): boolean {
  return typeof candidate === "function" && createdProjectors.has(candidate);
}

/**
 * Registration guard: an operation may be marked Implemented only with a
 * projector built by createSafeProjector for that same operation.
 */
export function assertCanRegisterImplemented(
  definition: Readonly<{
    operation: string;
    availability: string;
    projectSafeResponse: unknown;
  }>,
): void {
  if (definition.availability !== "implemented") {
    return;
  }
  const projector = definition.projectSafeResponse as { operation?: unknown };
  if (
    !isSafeProjector(definition.projectSafeResponse)
    || projector.operation !== definition.operation
  ) {
    throw new Error(
      `Operation "${definition.operation}" cannot be Implemented without its own safe projector.`,
    );
  }
}
