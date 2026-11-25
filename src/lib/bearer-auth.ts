import { timingSafeEqual } from "node:crypto";

/**
 * Anything shorter than this (or unset) means the endpoint refuses every
 * request rather than running unauthenticated.
 */
const MIN_SECRET_LENGTH = 16;

/**
 * `Authorization: Bearer <secret>` check for the private-file sync
 * endpoint. Constant time, so response timing can't be used to guess the
 * secret; refuses every request when the secret is unset or short.
 */
export function isAuthorizedBearer(
  authHeader: string | null,
  secret: string | undefined,
): boolean {
  if (!secret || secret.length < MIN_SECRET_LENGTH || !authHeader) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(authHeader);
  return (
    actual.length === expected.length && timingSafeEqual(actual, expected)
  );
}
