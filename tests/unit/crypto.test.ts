import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptToken, encryptToken } from "@/server/crypto";

afterEach(() => vi.unstubAllEnvs());

describe("signing link encryption", () => {
  it("round-trips a token without exposing it", () => {
    const stored = encryptToken("raw-token-value");
    expect(stored).not.toContain("raw-token-value");
    expect(decryptToken(stored)).toBe("raw-token-value");
  });

  it("encrypts the same token differently each time", () => {
    expect(encryptToken("raw-token-value")).not.toBe(encryptToken("raw-token-value"));
  });

  it("returns null for altered or malformed values", () => {
    const [iv, tag, body] = encryptToken("raw-token-value").split(".");
    const flipped = (body[0] === "A" ? "B" : "A") + body.slice(1);
    expect(decryptToken([iv, tag, flipped].join("."))).toBeNull();
    expect(decryptToken("not-encrypted")).toBeNull();
  });

  it("returns null after AUTH_SECRET changes", () => {
    const stored = encryptToken("raw-token-value");
    vi.stubEnv("AUTH_SECRET", "a-different-secret");
    expect(decryptToken(stored)).toBeNull();
  });
});
