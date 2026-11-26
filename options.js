const connectBtn = document.getElementById("connectBtn");
const disconnectBtn = document.getElementById("disconnectBtn");
const spreadsheetInput = document.getElementById("spreadsheetInput");
const sheetNameInput = document.getElementById("sheetNameInput");
const authorizeSheetBtn = document.getElementById("authorizeSheetBtn");
const loadColumnsBtn = document.getElementById("loadColumnsBtn");
const createSheetBtn = document.getElementById("createSheetBtn");
const openSheetBtn = document.getElementById("openSheetBtn");
const selectAllFieldsBtn = document.getElementById("selectAllFieldsBtn");
const autoMapBtn = document.getElementById("autoMapBtn");
const saveConfigBtn = document.getElementById("saveConfigBtn");
const fieldMappingRows = document.getElementById("fieldMappingRows");
const fieldCount = document.getElementById("fieldCount");
const createSheetHint = document.getElementById("createSheetHint");
const googleStatus = document.getElementById("googleStatus");
const sheetStatus = document.getElementById("sheetStatus");
const mappingStatus = document.getElementById("mappingStatus");
const versionBadge = document.getElementById("versionBadge");

let fieldDefinitions = [];
let currentHeaders = [];
let lastAutoMapping = {};
let googleConnected = false;
let sheetAuthorized = false;
let authorizedSpreadsheetId = "";

versionBadge.textContent = `v${chrome.runtime.getManifest().version}`;

function setBox(element, message, type = "") {
  element.textContent = message;
  element.className = `status ${type}`.trim();
}

function setBusy(button, busy, busyText, normalText) {
  button.disabled = busy;
  button.textContent = busy ? busyText : normalText;
}

function parseSpreadsheetId(value) {
  const text = String(value || "").trim();
  const urlMatch = text.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/i);

  if (urlMatch) {
    return urlMatch[1];
  }

  return /^[a-zA-Z0-9_-]{20,}$/.test(text) ? text : "";
}

function syncSheetAuthorizationFromInput() {
  const currentId = parseSpreadsheetId(spreadsheetInput.value);
  sheetAuthorized = Boolean(
    currentId && authorizedSpreadsheetId && currentId === authorizedSpreadsheetId
  );
}

function updateSheetControls() {
  authorizeSheetBtn.disabled = !googleConnected;
  loadColumnsBtn.disabled = !googleConnected || !sheetAuthorized;
  createSheetBtn.disabled = !googleConnected;
  saveConfigBtn.disabled = !googleConnected || !sheetAuthorized;
  autoMapBtn.disabled = !googleConnected;
}

function updateGoogleControls({ connected, oauthConfigured = true }) {
  googleConnected = Boolean(connected);

  connectBtn.hidden = googleConnected;
  disconnectBtn.hidden = !googleConnected;
  connectBtn.disabled = !oauthConfigured;
  disconnectBtn.disabled = !oauthConfigured;
  updateSheetControls();
}

function normalizeHeader(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function columnNumberToLetter(columnNumber) {
  let value = Number(columnNumber);
  let result = "";

  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }

  return result || "A";
}

function sheetLocationSettings() {
  return {
    spreadsheetUrl: spreadsheetInput.value.trim(),
    spreadsheetId: spreadsheetInput.value.trim(),
    sheetName: sheetNameInput.value.trim() || "Listing Product"
  };
}

function getHeaderOptions(headers) {
  const seen = new Set();
  const result = [];

  headers.forEach((header, index) => {
    const text = String(header || "").trim();
    const normalized = normalizeHeader(text);

    if (!normalized || seen.has(normalized)) {
      return;
    }

    seen.add(normalized);
    result.push({
      header: text,
      column: columnNumberToLetter(index + 1)
    });
  });

  return result;
}

function findHeaderValue(headers, wanted) {
  const normalizedWanted = normalizeHeader(wanted);

  if (!normalizedWanted) {
    return "";
  }

  const match = headers.find(header => normalizeHeader(header) === normalizedWanted);
  return String(match || "").trim();
}

function updateFieldCount() {
  const rows = Array.from(fieldMappingRows.querySelectorAll(".mapping-row"));
  const enabled = rows.filter(row => row.querySelector(".field-enabled")?.checked).length;
  fieldCount.textContent = `${enabled} of ${fieldDefinitions.length} fields selected`;

  createSheetHint.textContent = enabled
    ? "Uses the selected fields below."
    : "Select at least one field below.";
}

function setFieldEnabledState(row) {
  const checkbox = row.querySelector(".field-enabled");
  const select = row.querySelector(".field-column");
  select.disabled = !checkbox.checked || currentHeaders.length === 0;
}

function renderFieldRows(headers, settings = {}, suggestedMapping = {}) {
  const enabledFields = Array.isArray(settings.enabledFields)
    ? settings.enabledFields
    : fieldDefinitions.map(field => field.key);
  const savedMapping = settings.columnMapping && typeof settings.columnMapping === "object"
    ? settings.columnMapping
    : {};
  const options = getHeaderOptions(headers);

  fieldMappingRows.replaceChildren();

  fieldDefinitions.forEach(definition => {
    const row = document.createElement("div");
    row.className = "mapping-row";
    row.dataset.field = definition.key;

    const toggleLabel = document.createElement("label");
    toggleLabel.className = "toggle-wrap";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "field-enabled";
    checkbox.checked = enabledFields.includes(definition.key);
    checkbox.dataset.field = definition.key;

    toggleLabel.setAttribute("aria-label", `Include ${definition.label}`);
    toggleLabel.title = `Include ${definition.label}`;
    toggleLabel.appendChild(checkbox);

    const fieldLabel = document.createElement("div");
    fieldLabel.className = "mapping-field";
    fieldLabel.textContent = definition.label;

    const select = document.createElement("select");
    select.className = "field-column";
    select.dataset.field = definition.key;

    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = headers.length ? "-- Select column --" : "-- Load Sheet columns first --";
    select.appendChild(emptyOption);

    options.forEach(option => {
      const element = document.createElement("option");
      element.value = option.header;
      element.textContent = `${option.column} — ${option.header}`;
      select.appendChild(element);
    });

    const preferredMapping = savedMapping[definition.key] || suggestedMapping[definition.key] || "";
    const actualHeader = findHeaderValue(headers, preferredMapping);

    if (actualHeader) {
      select.value = actualHeader;
    }

    row.append(toggleLabel, fieldLabel, select);
    fieldMappingRows.appendChild(row);

    checkbox.addEventListener("change", () => {
      setFieldEnabledState(row);
      updateFieldCount();
    });

    setFieldEnabledState(row);
  });

  updateFieldCount();
}

function readFieldConfiguration({ requireMapping = true } = {}) {
  const enabledFields = [];
  const columnMapping = {};
  const usedColumns = new Map();

  fieldMappingRows.querySelectorAll(".mapping-row").forEach(row => {
    const field = row.dataset.field;
    const checkbox = row.querySelector(".field-enabled");
    const select = row.querySelector(".field-column");

    if (!checkbox.checked) {
      return;
    }

    enabledFields.push(field);
    const header = String(select.value || "").trim();

    if (!header) {
      if (requireMapping) {
        const label = row.querySelector(".mapping-field")?.textContent || field;
        throw new Error(`No Google Sheet column selected for ${label}.`);
      }
      return;
    }

    const normalized = normalizeHeader(header);

    if (usedColumns.has(normalized)) {
      const otherLabel = usedColumns.get(normalized);
      const currentLabel = row.querySelector(".mapping-field")?.textContent || field;
      throw new Error(`${otherLabel} and ${currentLabel} are mapped to the same Google Sheet column.`);
    }

    usedColumns.set(
      normalized,
      row.querySelector(".mapping-field")?.textContent || field
    );
    columnMapping[field] = header;
  });

  if (!enabledFields.length) {
    throw new Error("Select at least one field to export.");
  }

  return {
    enabledFields,
    columnMapping
  };
}

function fieldLabels(fields) {
  const map = new Map(fieldDefinitions.map(field => [field.key, field.label]));
  return (fields || []).map(field => map.get(field) || field);
}

function updateMappingHealth(result) {
  if (result.staleMappedFields?.length) {
    setBox(
      mappingStatus,
      `The mapped header changed or was removed for: ${fieldLabels(result.staleMappedFields).join(", ")}. Select the column again, then save the configuration.`,
      "warning"
    );
    return;
  }

  if (result.collisions?.length) {
    setBox(
      mappingStatus,
      "Multiple fields are mapped to the same Google Sheet column. Update the column mapping.",
      "warning"
    );
    return;
  }

  if (result.unmappedFields?.length) {
    setBox(
      mappingStatus,
      `Columns loaded. Not mapped yet: ${fieldLabels(result.unmappedFields).join(", ")}.`,
      "warning"
    );
    return;
  }

  setBox(
    mappingStatus,
    "Columns loaded. All selected fields are mapped.",
    "success"
  );
}

async function inspectSheet({ silent = false } = {}) {
  if (!silent) {
    setBusy(loadColumnsBtn, true, "Loading...", "Load Columns");
    setBox(sheetStatus, "Loading Sheet headers...", "");
  }

  try {
    const result = await chrome.runtime.sendMessage({
      action: "INSPECT_SHEET_CONNECTION",
      settings: sheetLocationSettings()
    });

    if (!result?.ok) {
      throw new Error(result?.error || "Could not read the Google Sheet.");
    }

    currentHeaders = result.headers || [];
    lastAutoMapping = result.autoColumnMapping || {};
    spreadsheetInput.value = result.settings?.spreadsheetUrl || spreadsheetInput.value;
    sheetNameInput.value = result.sheetName || sheetNameInput.value;

    renderFieldRows(currentHeaders, result.settings || {}, result.columnMapping || {});
    updateMappingHealth(result);

    setBox(
      sheetStatus,
      `Connected — ${result.spreadsheetTitle} — ${result.sheetName} — ${result.headers.length} column(s)`,
      "success"
    );

    return result;
  } catch (error) {
    let fallbackConfig = {};

    try {
      fallbackConfig = readFieldConfiguration({ requireMapping: false });
    } catch (ignored) {
      fallbackConfig = {};
    }

    currentHeaders = [];
    lastAutoMapping = {};
    renderFieldRows([], fallbackConfig, {});

    if (!silent) {
      setBox(sheetStatus, error.message, "error");
    } else {
      setBox(mappingStatus, error.message, "error");
    }
    return null;
  } finally {
    if (!silent) {
      setBusy(loadColumnsBtn, false, "Loading...", "Load Columns");
      updateSheetControls();
    }
  }
}

async function refreshStatus() {
  try {
    const status = await chrome.runtime.sendMessage({
      action: "GET_EXTENSION_STATUS"
    });

    if (!status?.ok) {
      throw new Error(status?.error || "Could not read the extension status.");
    }

    fieldDefinitions = status.fieldDefinitions || [];

    if (status.settings?.spreadsheetUrl || status.settings?.spreadsheetId) {
      spreadsheetInput.value =
        status.settings.spreadsheetUrl || status.settings.spreadsheetId;
    }

    if (status.settings?.sheetName) {
      sheetNameInput.value = status.settings.sheetName;
    }

    authorizedSpreadsheetId = String(status.settings?.authorizedSpreadsheetId || "").trim();
    sheetAuthorized = Boolean(status.sheetAuthorized);

    currentHeaders = [];
    lastAutoMapping = {};
    renderFieldRows([], status.settings || {}, {});

    if (!status.oauthConfigured) {
      updateGoogleControls({ connected: false, oauthConfigured: false });
      setBox(
        googleStatus,
        "Developer setup is incomplete: manifest.json does not contain a valid Google OAuth Client ID.",
        "error"
      );
      return;
    }

    updateGoogleControls({
      connected: Boolean(status.googleConnected),
      oauthConfigured: true
    });

    setBox(
      googleStatus,
      googleConnected
        ? "Google connected."
        : "Google not connected. Click Connect Google.",
      googleConnected ? "success" : "warning"
    );

    if (googleConnected && status.sheetConfigured) {
      await inspectSheet({ silent: true });
    } else if (googleConnected && (status.settings?.spreadsheetUrl || status.settings?.spreadsheetId)) {
      setBox(
        sheetStatus,
        sheetAuthorized
          ? "Sheet authorized. Click Load Columns to read the selected tab."
          : "Authorize this Google Sheet before loading columns.",
        sheetAuthorized ? "success" : "warning"
      );
    }
  } catch (error) {
    setBox(googleStatus, error.message, "error");
  }
}

connectBtn.addEventListener("click", async () => {
  setBusy(connectBtn, true, "Connecting...", "Connect Google");

  try {
    const result = await chrome.runtime.sendMessage({ action: "CONNECT_GOOGLE" });

    if (!result?.ok) {
      throw new Error(result?.error || "Could not connect to Google.");
    }

    setBox(googleStatus, "Google connected.", "success");
    await refreshStatus();
  } catch (error) {
    setBox(googleStatus, error.message, "error");
  } finally {
    connectBtn.textContent = "Connect Google";
  }
});

disconnectBtn.addEventListener("click", async () => {
  setBusy(disconnectBtn, true, "Disconnecting...", "Disconnect");

  try {
    const result = await chrome.runtime.sendMessage({ action: "DISCONNECT_GOOGLE" });

    if (!result?.ok) {
      throw new Error(result?.error || "Could not disconnect the Google account.");
    }

    updateGoogleControls({ connected: false, oauthConfigured: true });
    setBox(googleStatus, "Google disconnected. Click Connect Google to use Google Sheets again.", "warning");
    await refreshStatus();
  } catch (error) {
    setBox(googleStatus, error.message, "error");
  } finally {
    disconnectBtn.textContent = "Disconnect";
  }
});

authorizeSheetBtn.addEventListener("click", async () => {
  setBusy(authorizeSheetBtn, true, "Opening Picker...", "Authorize Sheet");
  setBox(sheetStatus, "Choose the Google Sheet that Product To Sheets may access...", "");

  try {
    const rawInput = spreadsheetInput.value.trim();
    if (rawInput && !parseSpreadsheetId(rawInput)) {
      throw new Error("The Spreadsheet URL or ID is invalid.");
    }

    const result = await chrome.runtime.sendMessage({
      action: "AUTHORIZE_SPREADSHEET",
      settings: sheetLocationSettings()
    });

    if (!result?.ok) {
      throw new Error(result?.error || "Could not authorize the Google Sheet.");
    }

    authorizedSpreadsheetId = String(result.spreadsheetId || "").trim();
    sheetAuthorized = Boolean(authorizedSpreadsheetId);
    spreadsheetInput.value = result.spreadsheetUrl || result.settings?.spreadsheetUrl || spreadsheetInput.value;
    updateSheetControls();
    setBox(sheetStatus, "Google Sheet authorized. Loading columns...", "success");

    await inspectSheet({ silent: false });
  } catch (error) {
    syncSheetAuthorizationFromInput();
    updateSheetControls();
    setBox(sheetStatus, error.message, "error");
  } finally {
    authorizeSheetBtn.textContent = "Authorize Sheet";
    updateSheetControls();
  }
});

loadColumnsBtn.addEventListener("click", async () => {
  await inspectSheet({ silent: false });
});

saveConfigBtn.addEventListener("click", async () => {
  setBusy(saveConfigBtn, true, "Saving...", "Save Configuration");

  try {
    if (!currentHeaders.length) {
      throw new Error("Click Load Columns before saving the column mapping.");
    }

    const fieldConfig = readFieldConfiguration({ requireMapping: true });
    const result = await chrome.runtime.sendMessage({
      action: "TEST_SHEET_CONNECTION",
      settings: {
        ...sheetLocationSettings(),
        ...fieldConfig
      }
    });

    if (!result?.ok) {
      throw new Error(result?.error || "Could not save the configuration.");
    }

    currentHeaders = result.headers || currentHeaders;
    lastAutoMapping = result.autoColumnMapping || lastAutoMapping;
    renderFieldRows(currentHeaders, result.settings || {}, result.columnMapping || {});

    setBox(
      mappingStatus,
      `Saved successfully. ${result.enabledFields.length} field(s) will be exported.`,
      "success"
    );
  } catch (error) {
    setBox(mappingStatus, error.message, "error");
  } finally {
    setBusy(saveConfigBtn, false, "Saving...", "Save Configuration");
    saveConfigBtn.disabled = !googleConnected || !sheetAuthorized;
  }
});

createSheetBtn.addEventListener("click", async () => {
  setBusy(createSheetBtn, true, "Creating...", "Create New Google Sheet");
  setBox(sheetStatus, "Creating a new Google Sheet...", "");

  try {
    const fieldConfig = readFieldConfiguration({ requireMapping: false });
    const result = await chrome.runtime.sendMessage({
      action: "CREATE_DEFAULT_SPREADSHEET",
      title: "Product To Sheets",
      sheetName: "Listing Product",
      enabledFields: fieldConfig.enabledFields
    });

    if (!result?.ok) {
      throw new Error(result?.error || "Could not create the Google Sheet.");
    }

    spreadsheetInput.value = result.spreadsheetUrl;
    authorizedSpreadsheetId = String(result.spreadsheetId || "").trim();
    sheetAuthorized = Boolean(authorizedSpreadsheetId);
    sheetNameInput.value = result.sheetName;
    updateSheetControls();
    currentHeaders = result.headers || [];
    lastAutoMapping = result.columnMapping || {};
    renderFieldRows(currentHeaders, result.settings || {}, result.columnMapping || {});

    setBox(
      sheetStatus,
      `Created — ${result.spreadsheetTitle} — ${result.sheetName}`,
      "success"
    );
    setBox(
      mappingStatus,
      `Saved automatically. ${result.enabledFields.length} field(s) are mapped to the new Sheet.`,
      "success"
    );

    await chrome.tabs.create({ url: result.spreadsheetUrl });
  } catch (error) {
    setBox(sheetStatus, error.message, "error");
  } finally {
    setBusy(createSheetBtn, false, "Creating...", "Create New Google Sheet");
    updateSheetControls();
  }
});

selectAllFieldsBtn.addEventListener("click", () => {
  fieldMappingRows.querySelectorAll(".mapping-row").forEach(row => {
    row.querySelector(".field-enabled").checked = true;
    setFieldEnabledState(row);
  });
  updateFieldCount();
});

autoMapBtn.addEventListener("click", () => {
  if (!currentHeaders.length) {
    setBox(mappingStatus, "Load the Sheet columns before using Auto-map.", "warning");
    return;
  }

  fieldMappingRows.querySelectorAll(".mapping-row").forEach(row => {
    const field = row.dataset.field;
    const select = row.querySelector(".field-column");
    const header = findHeaderValue(currentHeaders, lastAutoMapping[field]);
    select.value = header || "";
  });

  try {
    const config = readFieldConfiguration({ requireMapping: false });
    const missing = config.enabledFields.filter(field => !config.columnMapping[field]);

    if (missing.length) {
      setBox(
        mappingStatus,
        `Auto-map completed. No matching column was found for: ${fieldLabels(missing).join(", ")}.`,
        "warning"
      );
    } else {
      setBox(mappingStatus, "Auto-map completed. Click Save Configuration to keep these mappings.", "success");
    }
  } catch (error) {
    setBox(mappingStatus, error.message, "error");
  }
});

openSheetBtn.addEventListener("click", async () => {
  const value = spreadsheetInput.value.trim();
  const id = parseSpreadsheetId(value);

  if (!id) {
    setBox(sheetStatus, "The Spreadsheet URL or ID is invalid.", "error");
    return;
  }

  await chrome.tabs.create({
    url: `https://docs.google.com/spreadsheets/d/${id}/edit`
  });
});

spreadsheetInput.addEventListener("input", () => {
  const wasAuthorized = sheetAuthorized;
  syncSheetAuthorizationFromInput();
  updateSheetControls();

  if (wasAuthorized && !sheetAuthorized) {
    currentHeaders = [];
    lastAutoMapping = {};
    try {
      const config = readFieldConfiguration({ requireMapping: false });
      renderFieldRows([], config, {});
    } catch (error) {
      renderFieldRows([], {}, {});
    }
    setBox(sheetStatus, "Authorize this Google Sheet before loading columns.", "warning");
  }
});

refreshStatus();
