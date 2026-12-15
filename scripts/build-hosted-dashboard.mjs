import { mkdir, mkdtemp, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const local = fileURLToPath(new URL("../.local/", import.meta.url));
const source = await readFile(new URL("../app/scan-dashboard.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  fileName: "scan-dashboard.tsx",
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
});

await mkdir(local, { recursive: true });
const scratch = await mkdtemp(join(local, "dashboard-build-"));
try {
  const modulePath = join(scratch, "scan-dashboard.mjs");
  await writeFile(modulePath, outputText);
  const { ScanDashboard } = await import(pathToFileURL(modulePath).href);
  const content = renderToStaticMarkup(createElement(ScanDashboard, { hosted: true, canManageDevices: false }));
  const assets = join(local, "hosted-dashboard");
  await mkdir(assets, { recursive: true });
  await copyFile(new URL("../app/styles.css", import.meta.url), join(assets, "styles.css"));
  await copyFile(new URL("../hosted/dashboard.mjs", import.meta.url), join(assets, "dashboard.mjs"));
  await copyFile(new URL("../hosted/office-location.mjs", import.meta.url), join(assets, "office-location.mjs"));
  await copyFile(new URL("../hosted/office-cities.json.gz", import.meta.url), join(assets, "office-cities.json.gz"));
  await copyFile(new URL("../hosted/admin.mjs", import.meta.url), join(assets, "admin.mjs"));
  await writeFile(join(assets, "index.html"), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Empty Office App</title>
  <link rel="stylesheet" href="/styles.css">
  <script type="module" src="/dashboard.mjs"></script>
</head>
<body>${content}</body>
</html>
`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
