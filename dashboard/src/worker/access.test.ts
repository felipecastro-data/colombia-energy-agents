import { describe, expect, it } from "vitest";
import { accessToken, claimsValid, roleFor, sameHex, sha256Hex, verifyAccess } from "./access.ts";
import { budgetError } from "./budget.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud123";
const NOW = 1_800_000_000;
const good = { aud: [AUD], iss: `https://${TEAM}`, exp: NOW + 60, email: "me@example.com" };

describe("claimsValid", () => {
  it("accepts a token for this app", () => {
    expect(claimsValid(good, TEAM, AUD, NOW)).toBe(true);
    expect(claimsValid({ ...good, aud: AUD }, TEAM, AUD, NOW)).toBe(true);
  });

  it("rejects another app, another team, or an expired token", () => {
    expect(claimsValid({ ...good, aud: ["other"] }, TEAM, AUD, NOW)).toBe(false);
    expect(claimsValid({ ...good, iss: "https://evil.cloudflareaccess.com" }, TEAM, AUD, NOW)).toBe(false);
    expect(claimsValid({ ...good, exp: NOW - 1 }, TEAM, AUD, NOW)).toBe(false);
    expect(claimsValid({ ...good, nbf: NOW + 3600 }, TEAM, AUD, NOW)).toBe(false);
  });
});

describe("roleFor", () => {
  it("is owner only for OWNER_EMAIL, ignoring case", () => {
    expect(roleFor("Me@Example.com", "me@example.com")).toBe("owner");
    expect(roleFor("other@example.com", "me@example.com")).toBe("viewer");
    expect(roleFor(undefined, "me@example.com")).toBe("viewer");
  });

  it("never makes anyone owner when OWNER_EMAIL is unset", () => {
    expect(roleFor("", "")).toBe("viewer");
    expect(roleFor(undefined, "")).toBe("viewer");
  });
});

describe("accessToken", () => {
  const req = (headers: Record<string, string>) => new Request("https://x.dev/", { headers });
  it("prefers the Access header, then the CF_Authorization cookie", () => {
    expect(accessToken(req({ "Cf-Access-Jwt-Assertion": "h.h.h", Cookie: "CF_Authorization=c.c.c" }))).toBe("h.h.h");
    expect(accessToken(req({ Cookie: "a=1; CF_Authorization=c.c.c; b=2" }))).toBe("c.c.c");
  });

  it("ignores look-alike cookies and missing tokens", () => {
    expect(accessToken(req({ Cookie: "xCF_Authorization=evil" }))).toBeNull();
    expect(accessToken(req({}))).toBeNull();
  });
});

describe("verifyAccess", () => {
  it("fails closed without a token or configuration", async () => {
    expect(await verifyAccess(null, TEAM, AUD)).toBeNull();
    expect(await verifyAccess("a.b.c", "", AUD)).toBeNull();
    expect(await verifyAccess("not-a-jwt", TEAM, AUD)).toBeNull();
  });
});

describe("Mac token", () => {
  it("compares hashes exactly", async () => {
    const h = await sha256Hex("x".repeat(40));
    expect(sameHex(h, await sha256Hex("x".repeat(40)))).toBe(true);
    expect(sameHex(h, await sha256Hex("y".repeat(40)))).toBe(false);
    expect(sameHex("", "")).toBe(false);
  });
});

describe("budgetError", () => {
  it("allows questions within the daily units", () => {
    expect(budgetError(0, 5, "quick")).toBeNull();
    expect(budgetError(2, 5, "thorough")).toBeNull();
  });

  it("refuses questions over the limit", () => {
    expect(budgetError(3, 5, "thorough")).toMatch(/costs 3 units and only 2 are left/);
    expect(budgetError(5, 5, "quick")).toMatch(/used up/);
    expect(budgetError(0, 0, "quick")).toMatch(/used up/);
  });
});
