# Empty Office

Run the dashboard and scanner together on Windows with Node.js 24. Next.js serves the browser and invokes built-in Windows networking tools locally. The default address is [127.0.0.1:3187](http://127.0.0.1:3187).

## Set up the office network

```powershell
npm install
npm run interfaces
Copy-Item .env.example .env.local
```

Edit `.env.local` to set the initial Windows interface, IPv4 subnet, and reference IP. In **Manage devices → Scan coverage**, you can then add, edit, or remove subnets without restarting. Use a network address with a CIDR prefix from `/22` through `/30` and a directly reachable infrastructure device as the reference. The scanner must have direct access to each configured subnet.

Start the app:

```powershell
npm run dev
```

Open [127.0.0.1:3187](http://127.0.0.1:3187) and select **Scan now**. If you need another port, use `npx next dev --hostname 127.0.0.1 --port 3188`. To use a production build on this PC, run `npm run build` and then `npm start`.

Open [Manage devices](http://127.0.0.1:3187/admin). Both pages load the last successful scan. Use **Scan now** or **Re-scan** to check for changes. Use the tabs to review filtered devices, offline devices, or devices last seen more than 24 hours ago. Select a device's pencil icon to edit its alias, connection type, or filter.

To capture every visible device as infrastructure at once, physically confirm the office is empty and run `npm run baseline -- --confirm-empty`.

Coverage, filters, labels, and the latest observation of each device are kept in `.local/office-state.json`. Existing local baseline data is carried over when you next scan or save settings. The older-devices tab is for review. **Scan incomplete** appears if a configured subnet fails, and the dashboard withholds the count. A scan can miss sleeping, disconnected, or isolated devices. Follow the usual closing procedure.

The local dashboard enables scanning when the scanner PC has an active interface on a configured subnet. For a dashboard published through Cloudflare Tunnel, set `OFFICE_DASHBOARD_ORIGIN` to its HTTPS origin and `OFFICE_SCAN_CLIENT_RANGES` to the office's public IPv4 and IPv6 addresses or CIDR ranges, comma-separated. Keep the server bound to loopback and preserve the dashboard hostname and Cloudflare's `CF-Connecting-IP` header in the tunnel. Visitors outside the configured ranges can load the last reading. A count more than one minute old, or from before a failed or incomplete re-scan, is labeled **Previous scan** beside the main count. The footer shows when that reading was taken.

### Admin sign-in for the beta

1. Before publishing the tunnel hostname, create one Cloudflare Access self-hosted application covering `/admin` and `/api/admin/*` on the beta hostname. Add the approved admin email addresses to an **Allow** policy. Leave the Cookie Path Attribute disabled so the admin session can be recognized on the dashboard. [Access setup](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) · [Cookie settings](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/#cookie-path-attribute)
2. Set `OFFICE_ACCESS_TEAM_DOMAIN` and `OFFICE_ACCESS_ADMIN_AUDIENCE` on the Windows host and restart the app. Admins first visit `https://<beta-host>/admin` to sign in. The dashboard displays **Manage devices** after it verifies the admin session. The admin page and APIs require the admin audience independently. [Access token validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
3. Verify that the dashboard is reachable without an admin session, that signed-out visitors see the Access sign-in at `/admin`, and that a non-admin email is denied on both protected destinations. With no published dashboard origin configured, the direct loopback admin URL is available for local testing.

## Checks

```powershell
npm test
npm run typecheck
npm run build
```
