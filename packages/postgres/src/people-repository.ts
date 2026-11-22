import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** The longest Display_Name, in characters after trimming. */
export const DISPLAY_NAME_MAX = 40;

/** How long after it is uploaded a member's picture may still be put on a line. */
export const MEMBER_STILL_FRESH_MS = 60 * 60_000;

/** The longest id a browser gives a line it is sending, so a retry of it isn't posted twice. */
export const MAX_CLIENT_LINE_ID = 64;

/** How long after a line is posted a retry with the same id is taken as that line, not a new one. */
export const REPEATED_LINE_MS = 10 * 60_000;

/** One member's name and portrait in one World. */
export type MemberProfileRecord = Readonly<{
  userId: string;
  displayName: string;
  /** A picture in the World's image store, or null for none. */
  portraitImageId: string | null;
}>;

/** Why a member's picture can't go on a line, or "usable". */
export type MemberStillStanding = "usable" | "not_found" | "old" | "used";

export type PeopleErrorCode = "invalid_input" | "not_found";

export class PeopleError extends Error {
  constructor(readonly code: PeopleErrorCode, message: string) {
    super(message);
    this.name = "PeopleError";
  }
}

/**
 * A Display_Name as it is kept: trimmed, and 1 to 40 characters (code points, as PostgreSQL counts them); null for
 * anything else.
 */
export function displayNameOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= DISPLAY_NAME_MAX ? trimmed : null;
}

export interface PeopleRepository {
  /** Every member's profile in the World, in the order they first chose a name. */
  profiles(environmentId: string): Promise<readonly MemberProfileRecord[]>;
  /** The signed-in member's own profile, or null before they choose a name. */
  own(environmentId: string): Promise<MemberProfileRecord | null>;
  /** Saves the signed-in member's Display_Name, making their profile if they have none. */
  saveProfile(environmentId: string, displayName: string): Promise<MemberProfileRecord>;
  /** Sets or clears the signed-in member's portrait; returns the one it replaced. Needs a profile. */
  setPortrait(environmentId: string, imageId: string | null): Promise<string | null>;
  /** Keeps the record of a picture the signed-in member uploaded to show in the Channel. */
  addMemberStill(input: Readonly<{ environmentId: string; mediaId: string; objectKey: string; byteSize: number; sha256: string }>): Promise<void>;
  /**
   * Whether a picture can go on the signed-in member's next line: a still of this World they uploaded within the
   * last hour and on no line yet. Holds the picture until the transaction ends, so two lines can't both take it.
   */
  memberStill(environmentId: string, mediaId: string, now?: Date): Promise<MemberStillStanding>;
  /**
   * Whether the signed-in member posted a line in this World with this browser id (kept as `request.clientId`)
   * within the last ten minutes. Holds the id until the transaction ends, so two retries can't both post.
   */
  repeatedLine(environmentId: string, clientId: string, now?: Date): Promise<boolean>;
}

type Row = QueryResultRow & Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export class PgPeopleRepository implements PeopleRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async profiles(environmentId: string): Promise<readonly MemberProfileRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT user_id, display_name, portrait_image_id FROM app.member_profile
      WHERE organization_id = $1 AND environment_id = $2
      ORDER BY created_at, user_id
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(toProfile);
  }

  async own(environmentId: string): Promise<MemberProfileRecord | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT user_id, display_name, portrait_image_id FROM app.member_profile
      WHERE organization_id = $1 AND environment_id = $2 AND user_id = $3
    `, [this.context.organizationId, environmentId, this.context.principalId]);
    return result.rows[0] === undefined ? null : toProfile(result.rows[0]);
  }

  async saveProfile(environmentId: string, displayName: string): Promise<MemberProfileRecord> {
    this.#assertScope(environmentId);
    const name = displayNameOf(displayName);
    if (name === null) throw new PeopleError("invalid_input", `A name is 1 to ${DISPLAY_NAME_MAX} characters.`);
    const result = await this.client.query<Row>(`
      INSERT INTO app.member_profile (organization_id, environment_id, user_id, display_name)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (organization_id, environment_id, user_id)
      DO UPDATE SET display_name = EXCLUDED.display_name, updated_at = now()
      RETURNING user_id, display_name, portrait_image_id
    `, [this.context.organizationId, environmentId, this.context.principalId, name]);
    return toProfile(result.rows[0]!);
  }

  async setPortrait(environmentId: string, imageId: string | null): Promise<string | null> {
    this.#assertScope(environmentId);
    if (imageId !== null && !UUID.test(imageId)) throw new PeopleError("invalid_input", "That picture isn't one of this world's.");
    // The previous id comes from the same row, read under the same row lock as the update.
    const result = await this.client.query<Row>(`
      WITH previous AS (
        SELECT organization_id, environment_id, user_id, portrait_image_id FROM app.member_profile
        WHERE organization_id = $1 AND environment_id = $2 AND user_id = $3
        FOR UPDATE
      )
      UPDATE app.member_profile AS p
      SET portrait_image_id = $4::uuid, updated_at = now()
      FROM previous
      WHERE p.organization_id = previous.organization_id AND p.environment_id = previous.environment_id
        AND p.user_id = previous.user_id
      RETURNING previous.portrait_image_id AS previous_image_id
    `, [this.context.organizationId, environmentId, this.context.principalId, imageId]);
    const row = result.rows[0];
    if (row === undefined) throw new PeopleError("not_found", "Choose what the Mates call you first.");
    return row.previous_image_id === null || row.previous_image_id === undefined ? null : String(row.previous_image_id);
  }

  async addMemberStill(input: Readonly<{ environmentId: string; mediaId: string; objectKey: string; byteSize: number; sha256: string }>): Promise<void> {
    this.#assertScope(input.environmentId);
    await this.client.query(`
      INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256,
        captured_at, status, uploaded_by_user_id)
      VALUES ($1, $2, $3, $4, 'still', 'image/jpeg', $5, $6, now(), 'available', $7)
    `, [input.mediaId, this.context.organizationId, input.environmentId, input.objectKey, input.byteSize, input.sha256,
      this.context.principalId]);
  }

  async memberStill(environmentId: string, mediaId: string, now: Date = new Date()): Promise<MemberStillStanding> {
    this.#assertScope(environmentId);
    if (!UUID.test(mediaId)) return "not_found";
    // One line at a time may take a given picture: the check and the insert of the line share this lock.
    await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`member-still:${mediaId}`]);
    const result = await this.client.query<Row>(`
      SELECT m.created_at,
             EXISTS (SELECT 1 FROM app.channel_message AS c
                     WHERE c.organization_id = m.organization_id AND c.environment_id = m.environment_id
                       AND m.id = ANY (c.media_ids)) AS used
      FROM app.media_object AS m
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.id = $3
        AND m.media_kind = 'still' AND m.mime_type = 'image/jpeg' AND m.status = 'available'
        AND m.uploaded_by_user_id = $4
    `, [this.context.organizationId, environmentId, mediaId, this.context.principalId]);
    const row = result.rows[0];
    if (row === undefined) return "not_found";
    if (row.used === true) return "used";
    const created = row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
    return now.getTime() - created.getTime() > MEMBER_STILL_FRESH_MS ? "old" : "usable";
  }

  async repeatedLine(environmentId: string, clientId: string, now: Date = new Date()): Promise<boolean> {
    this.#assertScope(environmentId);
    if (clientId.length === 0 || clientId.length > MAX_CLIENT_LINE_ID) return false;
    await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`member-line:${this.context.organizationId}:${environmentId}:${this.context.principalId}:${clientId}`]);
    const result = await this.client.query<Row>(`
      SELECT EXISTS (
        SELECT 1 FROM app.channel_message
        WHERE organization_id = $1 AND environment_id = $2 AND sender_kind = 'member' AND sender_user_id = $3
          AND request->>'clientId' = $4 AND created_at > $5::timestamptz
      ) AS repeated
    `, [this.context.organizationId, environmentId, this.context.principalId, clientId,
      new Date(now.getTime() - REPEATED_LINE_MS).toISOString()]);
    return result.rows[0]?.repeated === true;
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new Error("That World is outside the current principal scope.");
    }
  }
}

function toProfile(row: Row): MemberProfileRecord {
  return {
    userId: String(row.user_id),
    displayName: String(row.display_name),
    portraitImageId: row.portrait_image_id === null || row.portrait_image_id === undefined ? null : String(row.portrait_image_id),
  };
}
