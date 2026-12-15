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
let overviewFilter = "all";
let editorFilter = "connected";
let coveragePanel;
let updateConnections;
let refreshingConnections = false;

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
    render(savingCoverage);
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
  panel.open = coveragePanel?.open ?? false;
  const editor = node("details", null, "coverage-editor");
  editor.append(node("summary", "Edit scan coverage"));
  editor.open = coveragePanel?.querySelector(".coverage-editor")?.open ?? false;
  const form = node("form", null, "hosted-coverage-form");
  const overview = node("ul", null, "coverage-overview");
  overview.setAttribute("aria-label", "Saved and detected networks");
  const connectionNote = node("p", null, "note");
  const editorNote = node("p", null, "note");
  const groups = [];
  const groupsContainer = node("div", null, "coverage-groups");
  const saved = [...new Set(data.coverage.map(({ subnet }) => subnet))];
  const names = new Map(saved.map((subnet, index) => [
    subnet, data.networkLabels?.[subnet] || `Network ${index + 1}`,
  ]));
  let connections = new Map();
  let detected = [];
  let connectionStatus;
  let connectionView;
  let nextOrder = data.coverage.length;

  function makeFilter(label) {
    const wrapper = node("label", label, "coverage-filter");
    const select = node("select");
    for (const [value, text] of [["all", "All subnets"], ["connected", "Connected subnets"],
      ...saved.map((subnet) => [subnet, `${names.get(subnet)} (${subnet})`])]) {
      const option = node("option", text);
      option.value = value;
      select.append(option);
    }
    wrapper.append(select);
    return { wrapper, select };
  }
  const show = makeFilter("Show");
  const edit = makeFilter("Show in editor");
  show.select.value = overviewFilter === "connected" || saved.includes(overviewFilter) ? overviewFilter : "all";
  edit.select.value = saved.includes(editorFilter) ? editorFilter : editorFilter === "all" ? "all" : "connected";

  function matches(filter, subnet) {
    if (filter === "all") return true;
    if (filter === "connected") return connections.get(subnet)?.connected === true;
    return filter === subnet;
  }

  function updateOverview() {
    const visible = saved.filter((subnet) => matches(show.select.value, subnet));
    const suggestions = show.select.value === "all" || show.select.value === "connected"
      ? detected.filter(({ subnet }) => !names.has(subnet)) : [];
    const rows = visible.map((subnet) => {
      const connection = connections.get(subnet);
      const connected = connection?.connected === true;
      const row = node("li", null, "coverage-overview-row");
      const identity = node("div", null, "coverage-network-name");
      identity.append(node("strong", names.get(subnet)), node("span", subnet));
      if (connection?.windowsName || connection?.adapter) {
        const profile = node("small", connection.currentWindowsName ? "Windows network " :
          connection.windowsName ? "Last known Windows network " : "Windows interface ");
        profile.append(node("strong", connection.windowsName || connection.adapter));
        identity.append(profile);
      }
      const badge = node("span", connectionStatus === undefined ? "Checking" : connected ? "Connected" : "Disconnected",
        "device-status");
      if (connected) badge.dataset.status = "online";
      row.append(identity, badge);
      return row;
    });
    for (const { subnet, adapter, name, canAdd } of suggestions) {
      const row = node("li", null, "coverage-overview-row");
      const identity = node("div", null, "coverage-network-name");
      identity.append(node("strong", name || adapter), node("span", subnet), node("small", "Not saved for scanning"));
      if (name && name !== adapter) identity.append(node("small", `Windows interface ${adapter}`));
      row.append(identity);
      if (canAdd) {
        row.append(button("Add to coverage", () => {
          if (busy) return;
          const draft = groups.find((group) => group.subnet.value.trim() === subnet);
          const input = draft?.subnet ?? makeGroup("", [{ adapter, reference: "", order: nextOrder++ }], subnet);
          editor.open = true;
          updateEditor();
          (input.closest(".coverage-group").querySelector(".coverage-reference input") ?? input).focus();
        }));
      } else {
        row.append(node("span", "Supported subnet sizes are /22 to /30", "device-status"));
      }
      rows.push(row);
    }
    overview.replaceChildren(...rows);
    connectionNote.textContent = !saved.length ? "No saved subnets." :
      !rows.length ? "No connected subnets." :
      connectionStatus === false ? "Scanner offline. Showing saved coverage." : "";
    connectionNote.hidden = !connectionNote.textContent;
  }

  function updateEditor() {
    let visible = 0;
    for (const group of groups) {
      group.container.hidden = Boolean(group.originalSubnet) && !group.dirty &&
        !matches(edit.select.value, group.originalSubnet);
      if (!group.container.hidden) visible++;
    }
    editorNote.hidden = visible !== 0;
    editorNote.textContent = edit.select.value === "connected" && saved.length
      ? "No connected subnets to edit. Choose All subnets to see saved coverage."
      : "No subnets in this view.";
  }

  function makeGroup(originalSubnet, scopes, initialSubnet = originalSubnet) {
    const title = node("h3", names.get(originalSubnet) || "New subnet");
    const container = node("section", null, "coverage-group");
    const label = field("Network label", data.networkLabels?.[originalSubnet] ?? "", 80);
    const subnet = field("Subnet (CIDR)", initialSubnet, 18);
    label.input.placeholder = names.get(originalSubnet) || "Optional";
    subnet.input.required = true;
    const fields = node("div", null, "coverage-fields coverage-group-fields");
    fields.append(label.wrapper, subnet.wrapper);
    container.append(title, fields);
    const references = new Map();
    const group = { container, originalSubnet, label: label.input, subnet: subnet.input, references, dirty: false };
    groups.push(group);
    for (const { adapter, reference, order } of scopes) {
      if (!references.has(reference)) {
        const referenceField = field("Reference IP", reference, 15);
        referenceField.input.required = true;
        const groupFields = node("div", null, "coverage-reference");
        const adapters = [];
        const rows = node("div", null, "coverage-adapters");
        function addAdapter(value = "", index = nextOrder++) {
          const adapterField = field("Windows interface", value, 120);
          adapterField.input.required = true;
          const row = node("div", null, "coverage-adapter");
          const entry = { input: adapterField.input, order: index };
          adapters.push(entry);
          row.append(adapterField.wrapper, button("Remove adapter", () => {
            adapters.splice(adapters.indexOf(entry), 1);
            row.remove();
            if (!adapters.length) {
              references.delete(reference);
              groupFields.remove();
              if (!references.size) {
                groups.splice(groups.indexOf(group), 1);
                container.remove();
              }
            }
            markDraft();
            updateEditor();
          }));
          rows.append(row);
          return adapterField.input;
        }
        groupFields.append(referenceField.wrapper, rows, button("Add adapter", () => {
          markDraft();
          addAdapter().focus();
        }));
        references.set(reference, { input: referenceField.input, adapters, addAdapter });
        container.append(groupFields);
      }
      references.get(reference).addAdapter(adapter, order);
    }
    function markDraft() {
      group.dirty = true;
      coverageStatus.textContent = "";
    }
    container.addEventListener("input", markDraft);
    groupsContainer.append(container);
    return subnet.input;
  }
  const indexedCoverage = data.coverage.map((scope, order) => ({ ...scope, order }));
  for (const subnet of saved) makeGroup(subnet, indexedCoverage.filter((scope) => scope.subnet === subnet));

  show.select.addEventListener("change", () => {
    overviewFilter = show.select.value;
    updateOverview();
  });
  edit.select.addEventListener("change", () => {
    editorFilter = edit.select.value;
    updateEditor();
  });
  updateConnections = ({ networks, scannerOnline, detectedNetworks = [] }) => {
    const view = JSON.stringify([networks, scannerOnline, detectedNetworks]);
    if (view === connectionView) return;
    connectionView = view;
    connections = new Map(networks.map((network) => [network.subnet, network]));
    detected = detectedNetworks;
    connectionStatus = scannerOnline;
    updateOverview();
    updateEditor();
  };
  updateOverview();
  updateEditor();
  const actions = node("div", null, "admin-actions");
  actions.append(button("Add subnet", () => {
    coverageStatus.textContent = "";
    const input = makeGroup("", [{ adapter: "", reference: "", order: nextOrder++ }]);
    updateEditor();
    input.focus();
  }), node("button", "Save coverage"), coverageStatus);
  const includeScanner = node("input");
  includeScanner.type = "checkbox";
  includeScanner.checked = data.includeScanner === true;
  const scannerOption = node("label", "Include scanner PC in the count", "filter-control");
  scannerOption.prepend(includeScanner);
  includeScanner.addEventListener("change", () => { coverageStatus.textContent = ""; });
  form.append(groupsContainer, scannerOption, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const scopes = groups.flatMap(({ subnet, references }) => [...references.values()].flatMap(({ input, adapters }) =>
      adapters.map(({ input: adapter, order }) => ({
        order, adapter: adapter.value, subnet: subnet.value.trim(), reference: input.value,
      }))));
    const coverage = scopes.sort((a, b) => a.order - b.order).map(({ order, ...scope }) => scope);
    const networkLabels = Object.fromEntries(groups.filter(({ label }) => label.value.trim())
      .map(({ subnet, label }) => [subnet.value.trim(), label.value]));
    void save({ coverage, networkLabels, includeScanner: includeScanner.checked }, form);
  });
  editor.append(edit.wrapper, editorNote, form);
  panel.append(show.wrapper, overview, connectionNote, editor);
  panel.addEventListener("toggle", () => { if (panel.open) void refreshConnections(); });
  return panel;
}

async function refreshConnections() {
  if (refreshingConnections || !coveragePanel?.open || document.hidden) return;
  const panel = coveragePanel;
  refreshingConnections = true;
  try {
    const response = await fetch("/api/admin/networks", { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const result = await response.json();
    if (panel === coveragePanel) updateConnections(result);
  } catch {
    // Keep the existing editor and retry the status check.
  } finally {
    refreshingConnections = false;
  }
}

function render(rebuildCoverage = false) {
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
    const subnets = device.subnets?.map((subnet) => data.networkLabels?.[subnet]
      ? `${data.networkLabels[subnet]} (${subnet})` : subnet).join(", ") || "Unavailable";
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
  if (!coveragePanel || rebuildCoverage) {
    coveragePanel = renderCoverage();
    void refreshConnections();
  }
  content.replaceChildren(coveragePanel, node("p", lastScan, "timestamp hosted-admin-timestamp"), tabs,
    devices.length ? list : node("p", data.devices.length ? "No devices in this view." : "No devices saved yet.", "note"));
}

try {
  data = await request("GET");
  render();
  setInterval(refreshConnections, 5000);
  tell("");
} catch (error) {
  tell(error.message, true);
}
