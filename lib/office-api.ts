import { isCloudflareAdmin } from "./cloudflare-access.ts";

const operationKey = Symbol.for("empty-office.operation-in-progress");
const runtime = globalThis as typeof globalThis & { [operationKey]?: boolean };

export function officeJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function publishedDashboardOrigin() {
  const value = process.env.OFFICE_DASHBOARD_ORIGIN?.trim();
  if (!value) return null;
  try {
    const origin = new URL(value);
    return origin.protocol === "https:" && origin.origin === value ? origin : null;
  } catch {
    return null;
  }
}

export function isDirectLocalRequest(request: { headers: Pick<Headers, "get" | "has"> }) {
  const host = request.headers.get("host");
  return !!host && /^(?:127\.0\.0\.1|localhost):\d+$/.test(host) &&
    !request.headers.has("cf-ray") && !request.headers.has("cf-connecting-ip");
}

export async function canAccessAdmin(headers: Pick<Headers, "get" | "has">) {
  const published = publishedDashboardOrigin();
  if (!process.env.OFFICE_DASHBOARD_ORIGIN?.trim() || published?.hostname.endsWith(".trycloudflare.com")) {
    return isDirectLocalRequest({ headers });
  }
  return headers.get("host") === published?.host &&
    await isCloudflareAdmin(headers.get("cf-access-jwt-assertion"));
}

export async function runOfficeOperation(
  request: Request, run: () => Promise<Response>, { readOnly = false, dashboard = false, admin = false } = {},
) {
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  const published = dashboard || admin ? publishedDashboardOrigin() : null;
  const expectedOrigin = isDirectLocalRequest(request)
    ? `http://${host}`
    : published && host === published.host ? published.origin : null;
  if (!expectedOrigin || (origin && origin !== expectedOrigin)) {
    return officeJson({ error: "Open the local Empty Office dashboard." }, 403);
  }
  if (admin && !await canAccessAdmin(request.headers)) {
    return officeJson({ error: "Manage devices requires an administrator sign-in." }, 403);
  }
  if (readOnly) return run();
  if (runtime[operationKey]) {
    return officeJson({ error: "A scan or save is in progress. Try again shortly." }, 409);
  }
  runtime[operationKey] = true;
  try {
    return await run();
  } finally {
    runtime[operationKey] = false;
  }
}
