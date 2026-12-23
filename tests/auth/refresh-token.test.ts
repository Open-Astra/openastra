import { beforeAll, describe, expect, it } from "vitest";
import { hashRefreshToken, initJwt, signRefreshToken } from "../../src/auth/jwt.js";

describe("refresh tokens", () => {
  beforeAll(() => initJwt({ jwtSecret: "x".repeat(48) }));

  it("are unique for logins in the same second", async () => {
    const tokens = await Promise.all(Array.from({ length: 5 }, () => signRefreshToken("u1")));
    expect(new Set(tokens.map(hashRefreshToken)).size).toBe(5);
  });
});
