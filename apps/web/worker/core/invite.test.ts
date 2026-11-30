import { describe, expect, it } from "vitest";
import {
  INVITE_TOKEN_BYTES,
  INVITE_TTL_MS,
  inviteExpiresAt,
  inviteTokenFromBytes,
  isInviteTokenShape,
} from "./invite";

describe("invite tokens", () => {
  it("is 43 base64url chars from 32 bytes — the shape isInviteTokenShape accepts", () => {
    const token = inviteTokenFromBytes(new Uint8Array(INVITE_TOKEN_BYTES).fill(0xfb));
    expect(token).toHaveLength(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(isInviteTokenShape(token)).toBe(true);
  });

  it("refuses anything else before a hash is spent", () => {
    for (const junk of ["", "short", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}/`]) {
      expect(isInviteTokenShape(junk), junk).toBe(false);
    }
    // A PAT is not an 招待, whatever its length.
    expect(isInviteTokenShape(`kokemusu_pat_${"a".repeat(43)}`)).toBe(false);
  });

  it("opens the door for 30 days", () => {
    expect(INVITE_TTL_MS).toBe(2_592_000_000);
    expect(inviteExpiresAt(1_700_000_000_000)).toBe(1_702_592_000_000);
  });
});
