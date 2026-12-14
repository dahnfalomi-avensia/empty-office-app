import { readDeviceList, saveDevice, scanOffice } from "../../../../lib/baseline.ts";
import type { DeviceDetailsEdit } from "../../../../lib/baseline.ts";
import { officeJson, runOfficeOperation } from "../../../../lib/office-api.ts";
import { ScanError } from "../../../../lib/scanner.ts";

export const runtime = "nodejs";

function isDeviceDetailsEdit(value: unknown): value is DeviceDetailsEdit & { filtered: boolean } {
  if (!value || typeof value !== "object") return false;
  const { id, alias, connectionType, filtered } = value as Record<string, unknown>;
  return typeof id === "string" && typeof alias === "string" && alias.length <= 80 && typeof filtered === "boolean" &&
    (connectionType === "unknown" || connectionType === "wifi" || connectionType === "wired");
}

export async function GET(request: Request) {
  return runOfficeOperation(request, async () => {
    try {
      return officeJson(await readDeviceList());
    } catch (error) {
      return officeJson({ error: error instanceof ScanError ? error.message : "The device list could not be loaded." }, 503);
    }
  }, { readOnly: true, admin: true });
}

export async function POST(request: Request) {
  return runOfficeOperation(request, async () => {
    try {
      await scanOffice();
      return officeJson(await readDeviceList());
    } catch (error) {
      return officeJson({ error: error instanceof ScanError ? error.message : "The scan could not be completed." }, 503);
    }
  }, { admin: true });
}

export async function PUT(request: Request) {
  return runOfficeOperation(request, async () => {
    const payload = await request.json().catch(() => null);
    if (!payload || typeof payload.revision !== "string" || !isDeviceDetailsEdit(payload.device)) {
      return officeJson({ error: "Invalid device details. Use an alias of up to 80 characters and a valid connection type." }, 400);
    }
    try {
      return officeJson(await saveDevice(payload.revision, payload.device));
    } catch (error) {
      return officeJson({ error: error instanceof ScanError ? error.message : "The device settings could not be saved." }, 409);
    }
  }, { admin: true });
}
