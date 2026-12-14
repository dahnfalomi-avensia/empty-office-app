import { createRemoteJWKSet, jwtVerify } from "jose";

let cachedIssuer: string | undefined;
let signingKeys: ReturnType<typeof createRemoteJWKSet> | undefined;

export async function isCloudflareAdmin(token: string | null | undefined) {
  return verifyOfficeAdmin(token, process.env.OFFICE_ACCESS_TEAM_DOMAIN?.trim(), process.env.OFFICE_ACCESS_ADMIN_AUDIENCE?.trim());
}

export async function verifyOfficeAdmin(token: string | null | undefined, issuer?: string, audience?: string) {
  if (!token || !audience || !issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)) return false;

  if (cachedIssuer !== issuer || !signingKeys) {
    signingKeys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
    cachedIssuer = issuer;
  }
  try {
    const { payload } = await jwtVerify(token, signingKeys, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub"],
    });
    return payload.type === "app" && typeof payload.email === "string" && payload.email.length > 0;
  } catch {
    return false;
  }
}
