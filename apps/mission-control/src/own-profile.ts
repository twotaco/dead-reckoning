import type { MemberWorldView } from "./MakerPages.js";
import { apiRequest, apiUpload } from "./session.js";

type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Something went wrong.");

/**
 * The reader's own name and portrait in a World, saved the same way from the Channel and from Get started
 * (Get a new World started, Requirement 2.2). Each save replaces the member's view with the World's answer.
 */
export function useOwnProfile(environmentId: string, setView: (view: MemberWorldView) => void): Readonly<{
  /** Saves the reader's Display_Name; resolves to an error message, or null once saved. */
  rename: (displayName: string) => Promise<string | null>;
  uploadPortrait: (picture: Blob) => Promise<boolean>;
  /** Saves the reader's portrait; a failure is thrown, so the portrait dialog shows it where the reader is looking. */
  savePortrait: Change;
}> {
  const url = `/api/worlds/${environmentId}`;
  return {
    rename: async (displayName) => {
      try {
        setView(await apiRequest<MemberWorldView>(`${url}/me`, { method: "PUT", body: { displayName } }));
        return null;
      } catch (failure) {
        return messageOf(failure);
      }
    },
    uploadPortrait: async (picture) => {
      setView(await apiUpload<MemberWorldView>(`${url}/me/portrait/photo`, picture, "PUT"));
      return true;
    },
    savePortrait: async (path, method, body) => {
      setView(await apiRequest<MemberWorldView>(`${url}${path}`, { method, body }));
      return true;
    },
  };
}
