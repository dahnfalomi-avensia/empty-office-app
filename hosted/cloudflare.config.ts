import { bindings, exports } from "cf/config";

const workerName = process.env.OFFICE_WORKER_NAME || "empty-office-beta";

export default {
  worker: {
    name: workerName,
    compatibilityDate: "2026-12-14",
    entrypoint: "./worker.mjs",
    workersDev: process.env.OFFICE_ENABLE_HOSTED_URL === "1",
    previewUrls: false,
    exports: { OfficeScanner: exports.durableObject({ storage: "sqlite" }) },
    env: {
      OFFICE: bindings.durableObject({ worker: workerName, exportName: "OfficeScanner" }),
    },
  },
};
