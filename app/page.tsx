import { connection } from "next/server";
import { cookies, headers } from "next/headers";
import { readCoverage, readLatestCount } from "../lib/baseline.ts";
import { isCloudflareAdmin } from "../lib/cloudflare-access.ts";
import { isDirectLocalRequest, publishedDashboardOrigin } from "../lib/office-api.ts";
import { ScanDashboard } from "./scan-dashboard";

export default async function Home() {
  await connection();
  const requestHeaders = await headers();
  const publishedHost = requestHeaders.get("host") === publishedDashboardOrigin()?.host;
  const canManageDevices = publishedHost &&
    await isCloudflareAdmin((await cookies()).get("CF_Authorization")?.value ??
      requestHeaders.get("cf-access-jwt-assertion"));
  const canReadCount = publishedHost || isDirectLocalRequest({ headers: requestHeaders });
  const initialReading = canReadCount ? await readLatestCount().catch(() => null) : null;
  let coverage: string | undefined;
  try {
    const scopes = await readCoverage();
    coverage = scopes.map(({ adapter, subnet }) => `${adapter} · ${subnet}`).join(" · ") || undefined;
  } catch {
    coverage = undefined;
  }
  return <ScanDashboard coverage={coverage} canManageDevices={canManageDevices} initialReading={initialReading} />;
}
