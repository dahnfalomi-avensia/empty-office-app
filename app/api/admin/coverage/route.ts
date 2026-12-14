import { saveCoverage } from "../../../../lib/baseline.ts";
import { officeJson, runOfficeOperation } from "../../../../lib/office-api.ts";
import { ScanError } from "../../../../lib/scanner.ts";
import type { NetworkScope } from "../../../../lib/scanner.ts";

export const runtime = "nodejs";

function isNetworkScope(value: unknown): value is NetworkScope {
  if (!value || typeof value !== "object") return false;
  const { adapter, subnet, reference } = value as Record<string, unknown>;
  return typeof adapter === "string" && typeof subnet === "string" && typeof reference === "string";
}

export async function PUT(request: Request) {
  return runOfficeOperation(request, async () => {
    const payload = await request.json().catch(() => null);
    if (!payload || typeof payload.revision !== "string" || !Array.isArray(payload.coverage) ||
        !payload.coverage.every(isNetworkScope)) {
      return officeJson({ error: "Enter a Windows interface, subnet, and reference IP for each network." }, 400);
    }
    try {
      return officeJson(await saveCoverage(payload.revision, payload.coverage));
    } catch (error) {
      return officeJson({ error: error instanceof ScanError ? error.message : "The scan coverage could not be saved." }, 409);
    }
  }, { admin: true });
}
