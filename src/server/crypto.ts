import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** 256 bits of CSPRNG output, URL-safe. Only its SHA-256 is ever stored. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Tokens carry 256 bits of entropy, so a fast unsalted hash is safe for them:
 * it can't be brute-forced, and it lets us look a token up by an indexed column.
 */
export function hashToken(token: string): string {
  return sha256Hex(token);
}

export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashOtp(partyId: string, code: string): string {
  // Bound to the party and the server secret: six digits alone are trivially reversible.
  return sha256Hex(`${process.env.AUTH_SECRET ?? ""}:${partyId}:${code}`);
}

export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const derived = await scryptAsync(password, Buffer.from(saltHex, "hex"), 64);
  return safeEqualHex(derived.toString("hex"), hashHex);
}
