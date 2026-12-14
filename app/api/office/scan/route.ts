import { readLatestCount, scanOffice } from "../../../../lib/baseline.ts";
import { officeJson, runOfficeOperation } from "../../../../lib/office-api.ts";
import { canRequestDashboardScan } from "../../../../lib/scan-access.ts";
import { ScanError } from "../../../../lib/scanner.ts";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return runOfficeOperation(request, async () => {
    try {
      const [reading, canScan] = await Promise.all([readLatestCount(), canRequestDashboardScan(request)]);
      const response = officeJson(reading);
      response.headers.set("X-Office-Scan-Allowed", canScan ? "true" : "false");
      return response;
    } catch (error) {
      return officeJson({ error: error instanceof ScanError ? error.message : "The last scan could not be loaded." }, 503);
    }
  }, { readOnly: true, dashboard: true });
}

export async function POST(request: Request) {
  return runOfficeOperation(request, async () => {
    try {
      if (!await canRequestDashboardScan(request)) {
        return officeJson({ error: "Connect to the office network to scan." }, 403);
      }
      const reading = await scanOffice();
      return reading
        ? officeJson(reading)
        : officeJson({ error: "Set up a baseline in Manage devices to see the count." }, 503);
    } catch (error) {
      return officeJson({ error: error instanceof ScanError ? error.message : "The scan could not be completed." }, 503);
    }
  }, { dashboard: true });
}
