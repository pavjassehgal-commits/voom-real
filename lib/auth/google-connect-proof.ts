import { createHash, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
export const proofHash = (value: string) => createHash("sha256").update(value).digest("hex");
export const normalizeMailbox = (value: string) => value.trim().toLowerCase();
export function equalProof(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export async function verifyGoogleProof(token: string, clientId: string, nonceHash: string,
  startedAt: string, keys: JWTVerifyGetKey = googleKeys, now = new Date()) {
  const { payload, protectedHeader } = await jwtVerify(token, keys, {
    algorithms: ["RS256"], issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: clientId, currentDate: now, clockTolerance: 5,
    requiredClaims: ["sub", "exp", "iat", "email", "email_verified", "nonce"],
  });
  if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 255 ||
      typeof payload.email !== "string" || payload.email_verified !== true ||
      typeof payload.nonce !== "string" || !equalProof(proofHash(payload.nonce), nonceHash) ||
      typeof payload.iat !== "number" || payload.iat * 1000 < Date.parse(startedAt) - 5000 ||
      payload.iat * 1000 > now.getTime() + 5000 ||
      (payload.azp !== undefined && payload.azp !== clientId)) {
    throw new Error("google_verification_failed");
  }
  return { subject: payload.sub, emailHash: proofHash(normalizeMailbox(payload.email)),
    issuedAt: new Date(payload.iat * 1000).toISOString(), tokenHash: proofHash(token), clientId, keyId: protectedHeader.kid ?? "" };
}
