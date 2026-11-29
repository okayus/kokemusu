import { describe, expect, it } from "vitest";
import { inviteLink, isInvitePath, readInviteToken } from "./invite";

const TOKEN = "AbCd_-0123456789abcdefghijklmnopqrstuvwxyz0";

describe("the 招待 link", () => {
  it("round-trips: the link it makes opens on the entry with its token", () => {
    const url = new URL(inviteLink("https://kokemusu.example.workers.dev", TOKEN));
    expect(url.origin).toBe("https://kokemusu.example.workers.dev");
    expect(isInvitePath(url.pathname)).toBe(true);
    expect(readInviteToken(url.hash)).toBe(TOKEN);
  });

  it("knows the entry as the browser hands it back, and nothing else", () => {
    expect(isInvitePath("/%E6%8B%9B%E5%BE%85")).toBe(true);
    expect(isInvitePath("/招待/")).toBe(true);
    expect(isInvitePath("/")).toBe(false);
    expect(isInvitePath("/積む")).toBe(false);
    expect(isInvitePath("/%E6%8B")).toBe(false);
  });

  it("reads one well-shaped token, and refuses a mangled fragment", () => {
    expect(readInviteToken(`#token=${TOKEN}`)).toBe(TOKEN);
    expect(readInviteToken("")).toBeNull();
    expect(readInviteToken("#")).toBeNull();
    expect(readInviteToken(`#token=${TOKEN.slice(1)}`)).toBeNull();
    expect(readInviteToken(`#token=${TOKEN}x`)).toBeNull();
    expect(readInviteToken(`#token=${TOKEN}&token=${TOKEN}`)).toBeNull();
    expect(readInviteToken(`#post=${TOKEN}`)).toBeNull();
  });
});
