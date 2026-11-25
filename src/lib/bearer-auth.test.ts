import { describe, expect, it } from "vitest";
import { isAuthorizedBearer } from "./bearer-auth";

const SECRET = "a".repeat(32);

describe("isAuthorizedBearer", () => {
  it("accepts the exact bearer header", () => {
    expect(isAuthorizedBearer(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });

  it("rejects a wrong, missing, or unprefixed header", () => {
    expect(isAuthorizedBearer(`Bearer ${"b".repeat(32)}`, SECRET)).toBe(false);
    expect(isAuthorizedBearer(null, SECRET)).toBe(false);
    expect(isAuthorizedBearer(SECRET, SECRET)).toBe(false);
    expect(isAuthorizedBearer(`Bearer ${SECRET}x`, SECRET)).toBe(false);
  });

  it("fails closed when the secret is unset or too short", () => {
    expect(isAuthorizedBearer("Bearer ", undefined)).toBe(false);
    expect(isAuthorizedBearer("Bearer ", "")).toBe(false);
    expect(isAuthorizedBearer("Bearer short", "short")).toBe(false);
  });
});
