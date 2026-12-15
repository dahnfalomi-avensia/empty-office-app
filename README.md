# Empty Office

Empty Office helps the last person to leave check whether other devices are still visible on the office network. A Windows scanner sends the result to a Cloudflare Workers dashboard. Use it alongside the usual closing checks. Sleeping, disconnected, or isolated devices can be missed.

## Use the hosted beta

- [Dashboard](https://empty-office-beta.dahnfalomi.workers.dev) shows **Devices detected**, the last successful scan time, and scan availability. Anyone with the link can view the count. **Previous scan** labels a saved reading when it is no longer fresh or a newer scan could not complete.
- [Manage devices](https://empty-office-beta.dahnfalomi.workers.dev/admin) requires Cloudflare Access sign-in. Admins can review device history and save aliases, connection types, filters, and scan coverage while the scanner is offline.
- The **Scan** button is available when the Windows scanner is ready and the browser and scanner share the same public IP address. When the scanner is off, the dashboard keeps showing the saved result. Device counts approximate network presence. One person may have several visible devices or none at all.
- On the office connection or after admin sign-in, expand **Networks** under the scan button for each subnet's count and last successful scan time. The total combines those saved results and counts a device once even when it appeared on multiple subnets. Until every saved subnet has a result, the dashboard shows how many still need a scan.
- If you allow browser location access, the dashboard can show **Cebu Office**, **Lund Office**, **Malmo Office**, **Helsingborg Office**, **Gothenburg Office**, or **Stockholm Office**. It chooses the nearest office area when the estimated location fits within 12 km of its center. Otherwise it shows **Empty Office App**. Coordinates stay in the browser.

## Set up the Windows scanner

Only the designated scanner PC needs the application. Employees who use the dashboard only need a browser. The scanner connects outbound to Cloudflare and the hosted setup requires no local website, Cloudflare Tunnel, or router port forwarding.

1. Download **Empty Office Scanner.exe** for Windows x64 from [GitHub Releases](https://github.com/dahnfalomi-avensia/empty-office-app/releases). Get the hosted dashboard URL and scanner token from your administrator. Share the token separately from the executable.
2. Open the executable on a Windows PC connected to the configured network. Enter the URL and token at first launch, then leave the console open. The executable includes its runtime and can run without a Git checkout, Node.js, or npm.
3. Wait for **Ready to scan**, then open the hosted dashboard from the same network and select **Scan** or **Re-scan**. The updated scanner scans the saved subnets it can reach. If you can only connect to one network at a time, leave both subnets saved. Switch Wi-Fi on the scanner and the device running the dashboard if needed, wait for **Ready to scan**, then select **Re-scan**.

The updated console prints the expected subnet and interface when it cannot reach any saved network. The previous scanner version can also accept these scans if it reports its active subnets, though its console may still say **Expected** for disconnected networks. Use `--interfaces` to list adapters and `--configure` to change the URL or token. The console stores its settings in `%LOCALAPPDATA%\Empty Office\scanner.json` for the current Windows user. The beta executable is unsigned and may require IT review on a managed PC.

To build the executable on Windows with Node.js 24:

```powershell
npm ci
npm run build:scanner
```

The build prints the executable path under `.local/windows-scanner-<arch>/`. Build for the destination PC's architecture. If an older executable is running from the build folder, the builder can write a timestamped copy. For development, `npm run scanner:hosted` runs the same connector from source using `.local/scanner-secrets.json` and the optional `OFFICE_HOSTED_URL` setting.

## Manage devices and scan coverage

Under **Scan coverage**, enter the exact Windows adapter name, network address and CIDR prefix, and a directly reachable reference IP. For example, an adapter with address `192.168.0.214/24` on the home test network uses subnet `192.168.0.0/24` and reference IP `192.168.0.1`.

- To support Ethernet and Wi-Fi on the same network, add one row per adapter with the same subnet and reference IP. The scanner uses an available adapter and scans that network once. Each distinct configured network needs a reachable adapter.
- **Scan coverage** lists saved networks with **Connected** or **Disconnected** status from the scanner PC. Filter by all subnets, connected subnets, or a saved network. A disconnected row can show its last known Windows network name.
- With the updated scanner, **All subnets** and **Connected subnets** also show active physical networks that are **Not saved for scanning**. Select **Add to coverage** to prefill the Windows interface and subnet. Review the draft, enter a reference IP, and select **Save coverage** before the scanner can use it.
- **Edit scan coverage** opens separately and starts with connected subnets. Select **All subnets** to edit a disconnected network. Give each network an optional label and use **Add adapter** for another Windows interface on the same subnet and reference IP. Saving keeps the subnets hidden by the editor filter.
- **Manage devices** shows the subnet or subnets where each device was last identified. Devices detected on multiple subnets can list more than one, and a device with no recorded subnet shows **Unavailable** until an updated scanner detects it.
- Select a device's pencil icon to change its alias, connection type, or whether it is filtered out. The list also shows the MAC address, status, and last-seen time. Older records show **MAC address: Unavailable** until an updated scanner observes them again.
- Enable **Include scanner PC in the count** to include the scanner itself once per scan. This is off by default and requires the latest scanner executable. A filtered scanner PC remains excluded from the count.
- Each successful scan replaces the results for the networks assigned to that scan. The other saved networks keep their last results and timestamps. A failed scan leaves the previous results visible.
- After selecting **Save coverage**, look beside the button for confirmation or an error. The dashboard uses the saved coverage once the scanner reports it is ready.

The hosted scanner sends a timestamp, pseudonymous device IDs, observed MAC addresses, and the saved subnets where devices were seen. Cloudflare stores them with admin settings in a SQLite Durable Object. MAC addresses, subnet observations, and individual device rows are available only in the protected admin view. The scanner sends neither hostnames nor individual device IP addresses in hosted scan results.

## Deploy the hosted dashboard

1. Install dependencies with `npm ci` and generate the frontend assets with `npm run build:hosted`.
2. In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/), create a self-hosted Access application for the Worker's `/admin`, `/admin/*`, and `/api/admin/*` paths. Assign a reusable **Allow** policy with the approved emails and enable a login method such as one-time PIN. Leave the path cookie attribute disabled so signed-in admins can see the **Manage devices** link on the dashboard.
3. Store the scanner token, Access team URL, and app audience in a private file such as `.local/worker-secrets.json`. The scanner source runner reads the same `SCANNER_TOKEN` from its own `.local/scanner-secrets.json`. Treat both files as credentials.

   ```json
   {
     "SCANNER_TOKEN": "<generate-a-unique-secret-for-this-office>",
     "OFFICE_ACCESS_TEAM_DOMAIN": "https://<your-team>.cloudflareaccess.com",
     "OFFICE_ACCESS_ADMIN_AUDIENCE": "<admin-application-audience>"
   }
   ```

4. Sign in with `npx cf auth login`, then deploy from `hosted/`. Use the corresponding profile flag if you signed in with a named profile. Set `OFFICE_ENABLE_HOSTED_URL` to publish the live `workers.dev` route.

   ```powershell
   $env:OFFICE_ENABLE_HOSTED_URL = "1"
   Push-Location hosted
   npx cf deploy --secrets-file ../.local/worker-secrets.json
   Pop-Location
   ```

5. Check that the dashboard opens without signing in, while `/admin` and `/api/admin/settings` require the admin Access application. Then start the scanner on the configured network and request a scan.

To edit the admin allowlist, open **Zero Trust → Access controls → Policies**, edit the assigned policy, and add addresses under **Include → Emails**.

For a separate office, set a distinct `OFFICE_WORKER_NAME` during deployment and use a separate scanner token and Access application. Give the operator that office's dashboard URL and configure its coverage. A scanner only covers networks it can reach directly. To stop a hosted beta, disable its `workers.dev` route in **Workers & Pages → Settings → Domains & Routes** and close the scanner console. Keep `OFFICE_ENABLE_HOSTED_URL` unset on future deployments while the URL should remain disabled.

## Local development

The local Next.js app is a separate workflow for developing or testing without Cloudflare. It uses a local settings and device history file at `.local/office-state.json`.

```powershell
npm ci
Copy-Item .env.example .env.local
npm run interfaces
npm run dev
```

Set the Windows interface, IPv4 subnet, and reference IP in `.env.local`. Open [Dashboard](http://127.0.0.1:3187) or [Manage devices](http://127.0.0.1:3187/admin). For a production-mode local build, stop the running local app before running `npm run build`, then start it with `npm start`.

For the local workflow, physically confirm the office is empty before running `npm run baseline -- --confirm-empty` to mark all currently visible devices as infrastructure. To carry existing local coverage, aliases, filters, and pseudonymous device history over to the hosted beta, run `npm run scanner:hosted -- --import-local` before the first hosted settings save. The import does not include full MAC addresses or device IPs. A fresh scan populates the MAC fields for detected devices.

The optional `OFFICE_DASHBOARD_ORIGIN` and `OFFICE_SCAN_CLIENT_RANGES` in `.env.example` apply to a local app served through a trusted Cloudflare Tunnel. They are not required by the hosted Worker or the Windows console app.

The dashboard uses approximate office areas around city centers from [GeoNames](https://www.geonames.org/export/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Checks

```powershell
npm test
npm run typecheck
npm run build
npm run build:hosted
```

Use `npm run build:scanner` on Windows to also check the executable build. Keep generated executables, deployment output, scanner state, and credentials out of Git.

For hosted releases, also run `npm --workspace hosted run build`. Deploy from the merged commit on `main` after checking the pull request. After deployment, check the public dashboard and confirm that the admin page and settings API still require sign-in.
