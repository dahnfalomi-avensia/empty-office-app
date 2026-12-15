const content = document.querySelector("#settings");
const status = document.querySelector("#status");
const coverageStatus = node("span", null, "coverage-save-status");
coverageStatus.setAttribute("role", "status");
const endpoint = "/api/admin/settings";
const types = { unknown: "Unknown", wifi: "Wi-Fi", wired: "Wired (LAN)" };
const views = ["All devices", "Filtered", "Offline", "Older than 24 hours"];
let data;
let view = views[0];
let busy = false;

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function button(text, onClick, className = "button-secondary") {
  const item = node("button", text, className);
  item.type = "button";
  item.addEventListener("click", onClick);
  return item;
}

function field(label, value, maxLength) {
  const input = node("input");
  input.value = value;
  input.maxLength = maxLength;
  const wrapper = node("label", label);
  wrapper.append(input);
  return { input, wrapper };
}

function tell(message, failed = false) {
  status.textContent = message;
  status.dataset.error = String(failed);
}

async function request(method, body) {
  const response = await fetch(endpoint, {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 401 || response.status === 403) throw new Error("Reload Manage devices to sign in again.");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Could not access the saved settings.");
  return result;
}

async function save(change, form) {
  if (busy) return;
  busy = true;
  const controls = Array.from(form.querySelectorAll("input,button,select"));
  controls.forEach((control) => { control.disabled = true; });
  const savingCoverage = Object.hasOwn(change, "coverage");
  function report(message, state) {
    if (savingCoverage) {
      coverageStatus.dataset.state = state;
      coverageStatus.textContent = message;
    } else {
      tell(message, state === "error");
    }
  }
  report("Saving…", "saving");
  try {
    data = await request("PUT", { revision: data.revision, ...change });
    render();
    report(savingCoverage ? "Coverage saved." : "Saved.", "success");
  } catch (error) {
    report(error.message, "error");
  } finally {
    controls.forEach((control) => { control.disabled = false; });
    busy = false;
  }
}

function editDevice(device, row) {
  if (busy || row.querySelector("form")) return;
  const edit = row.querySelector(".device-edit-button");
  edit.setAttribute("aria-expanded", "true");
  const form = node("form", null, "device-edit-form");
  const alias = field("Alias", device.alias, 100);
  const select = node("select");
  for (const [value, label] of Object.entries(types)) {
    const option = node("option", label);
    option.value = value;
    select.append(option);
  }
  select.value = device.connectionType;
  const type = node("label", "Connection type");
  type.append(select);
  const checkbox = node("input");
  checkbox.type = "checkbox";
  checkbox.checked = device.filtered;
  const filter = node("label", "Filter out of the count", "filter-control");
  filter.prepend(checkbox);
  const editors = node("div", null, "device-editors");
  editors.append(alias.wrapper, type);
  const actions = node("div", null, "admin-actions");
  actions.append(node("button", "Save changes"), button("Cancel", () => {
    form.remove();
    edit.setAttribute("aria-expanded", "false");
    edit.focus();
  }));
  form.append(editors, filter, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void save({ device: { id: device.id, alias: alias.input.value, connectionType: select.value, filtered: checkbox.checked } }, form);
  });
  row.append(form);
  alias.input.focus();
}

function renderCoverage() {
  const panel = node("details", null, "coverage-settings");
  panel.append(node("summary", "Scan coverage"));
  panel.open = content.querySelector(".coverage-settings")?.open ?? false;
  const form = node("form", null, "hosted-coverage-form");
  const rows = node("ul", null, "coverage-list hosted-coverage-list");
  function rowFor(scope) {
    const row = node("li");
    const fields = node("fieldset", null, "coverage-fields");
    const adapter = field("Windows interface", scope.adapter, 120);
    const subnet = field("Subnet (CIDR)", scope.subnet, 18);
    const reference = field("Reference IP", scope.reference, 15);
    for (const [name, fieldData] of Object.entries({ adapter, subnet, reference })) {
      fieldData.input.name = name;
      fieldData.input.required = true;
      fields.append(fieldData.wrapper);
    }
    row.append(fields, button("Remove subnet", () => row.remove()));
    rows.append(row);
  }
  data.coverage.forEach(rowFor);
  const actions = node("div", null, "admin-actions");
  actions.append(button("Add subnet", () => {
    rowFor({ adapter: "", subnet: "", reference: "" });
    rows.lastElementChild.querySelector("input").focus();
  }), node("button", "Save coverage"), coverageStatus);
  const includeScanner = node("input");
  includeScanner.type = "checkbox";
  includeScanner.checked = data.includeScanner === true;
  const scannerOption = node("label", "Include scanner PC in the count", "filter-control");
  scannerOption.prepend(includeScanner);
  form.append(rows, scannerOption, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const coverage = Array.from(rows.children, (row) =>
      Object.fromEntries(Array.from(row.querySelectorAll("input"), (input) => [input.name, input.value])));
    void save({ coverage, includeScanner: includeScanner.checked }, form);
  });
  panel.append(form);
  return panel;
}

function render() {
  const tabs = node("div", null, "device-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Filter device list");
  for (const name of views) {
    const tab = button(name, () => {
      if (busy) return;
      view = name;
      render();
      content.querySelector(".device-tabs [aria-pressed='true']").focus();
    });
    tab.setAttribute("aria-pressed", String(view === name));
    tabs.append(tab);
  }
  const cutOff = Date.now() - 86_400_000;
  const devices = data.devices.filter((device) =>
    view === "All devices" || (view === "Filtered" && device.filtered) ||
    (view === "Offline" && device.status === "offline") ||
    (view === "Older than 24 hours" && device.lastSeenAt && Date.parse(device.lastSeenAt) < cutOff));
  const list = node("ul", null, "device-filters");
  list.setAttribute("aria-label", view);
  for (const device of devices) {
    const row = node("li");
    const label = device.alias || (device.isScanner ? "Scanner PC" : `Device ${device.id.slice(0, 8)}`);
    const summary = node("div", null, "device-summary");
    const name = node("span");
    const mac = node("small", "MAC address: ");
    mac.append(node("span", device.macAddress || "Unavailable"));
    const subnets = device.subnets?.join(", ") || "Unavailable";
    name.append(node("strong", label), mac, node("small", `Last known subnet: ${subnets}`),
      node("small", `Connection type: ${types[device.connectionType]}`));
    if (device.lastSeenAt) {
      const seen = node("small", "Last seen: ");
      const time = node("time", new Date(device.lastSeenAt).toLocaleString());
      time.dateTime = device.lastSeenAt;
      seen.append(time);
      name.append(seen);
    }
    const actions = node("div", null, "device-row-actions");
    const badge = node("span", device.status === "online" ? "Online" : device.status === "offline" ? "Offline" : "Status unknown",
      "device-status");
    badge.dataset.status = device.status;
    actions.append(badge);
    if (device.isScanner && device.alias) actions.append(node("span", "Scanner PC", "device-status"));
    if (device.filtered) actions.append(node("span", "Filtered", "device-status"));
    const edit = button("", () => editDevice(device, row), "device-edit-button");
    edit.setAttribute("aria-label", `Edit ${label}`);
    edit.setAttribute("aria-expanded", "false");
    const pencil = node("span", "✎");
    pencil.setAttribute("aria-hidden", "true");
    edit.append(pencil);
    actions.append(edit);
    summary.append(name, actions);
    row.append(summary);
    list.append(row);
  }
  const lastScan = data.scannedAt ? `Last scan ${new Date(data.scannedAt).toLocaleString()}` : "No scans yet";
  content.replaceChildren(renderCoverage(), node("p", lastScan, "timestamp hosted-admin-timestamp"), tabs,
    devices.length ? list : node("p", data.devices.length ? "No devices in this view." : "No devices saved yet.", "note"));
}

try {
  data = await request("GET");
  render();
  tell("");
} catch (error) {
  tell(error.message, true);
}
