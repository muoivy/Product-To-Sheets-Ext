(() => {
  const root = globalThis.ProductToSheetsServices = globalThis.ProductToSheetsServices || {};
  const FieldConfig = root.FieldConfig;

  if (!FieldConfig) {
    throw new Error("FieldConfig service must load before Settings.");
  }

  const DEFAULT_SETTINGS = Object.freeze({
    spreadsheetId: "",
    spreadsheetUrl: "",
    authorizedSpreadsheetId: "",
    sheetName: "Listing Product",
    enabledFields: [...FieldConfig.DEFAULT_ENABLED_FIELDS],
    columnMapping: {}
  });

  function parseSpreadsheetId(value) {
    const text = String(value || "").trim();

    if (!text) {
      return "";
    }

    const urlMatch = text.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/i);

    if (urlMatch) {
      return urlMatch[1];
    }

    if (/^[a-zA-Z0-9_-]{20,}$/.test(text)) {
      return text;
    }

    return "";
  }

  function buildSpreadsheetUrl(spreadsheetId) {
    const id = String(spreadsheetId || "").trim();
    return id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : "";
  }

  function hasOwn(value, key) {
    return Boolean(value && Object.prototype.hasOwnProperty.call(value, key));
  }

  function normalize(baseInput, updateInput) {
    const base = baseInput || DEFAULT_SETTINGS;
    const update = updateInput || {};
    const hasSpreadsheetInput = hasOwn(update, "spreadsheetId") || hasOwn(update, "spreadsheetUrl");
    const spreadsheetSource = hasSpreadsheetInput
      ? (update.spreadsheetId || update.spreadsheetUrl || "")
      : (base.spreadsheetId || base.spreadsheetUrl || "");
    const spreadsheetId = parseSpreadsheetId(spreadsheetSource);
    const fallbackUrl = hasSpreadsheetInput
      ? String(update.spreadsheetUrl || "").trim()
      : String(base.spreadsheetUrl || "").trim();
    const spreadsheetUrl = spreadsheetId
      ? buildSpreadsheetUrl(spreadsheetId)
      : fallbackUrl;
    const sheetNameSource = hasOwn(update, "sheetName")
      ? update.sheetName
      : base.sheetName;
    const sheetName = String(sheetNameSource || DEFAULT_SETTINGS.sheetName).trim();
    const enabledFields = hasOwn(update, "enabledFields")
      ? FieldConfig.normalizeEnabledFields(update.enabledFields)
      : FieldConfig.normalizeEnabledFields(base.enabledFields);
    const columnMapping = hasOwn(update, "columnMapping")
      ? FieldConfig.normalizeColumnMapping(update.columnMapping)
      : FieldConfig.normalizeColumnMapping(base.columnMapping);
    const authorizedSource = hasOwn(update, "authorizedSpreadsheetId")
      ? update.authorizedSpreadsheetId
      : base.authorizedSpreadsheetId;
    const normalizedAuthorizedId = parseSpreadsheetId(authorizedSource || "");
    const authorizedSpreadsheetId = normalizedAuthorizedId === spreadsheetId
      ? normalizedAuthorizedId
      : "";

    return {
      spreadsheetId,
      spreadsheetUrl,
      authorizedSpreadsheetId,
      sheetName: sheetName || DEFAULT_SETTINGS.sheetName,
      enabledFields,
      columnMapping
    };
  }

  async function get() {
    const saved = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    return normalize(DEFAULT_SETTINGS, saved);
  }

  async function save(input) {
    const current = await get();
    const settings = normalize(current, input || {});
    await chrome.storage.sync.set(settings);
    return settings;
  }

  async function clear() {
    await chrome.storage.sync.remove([
      "spreadsheetId",
      "spreadsheetUrl",
      "authorizedSpreadsheetId",
      "sheetName",
      "enabledFields",
      "columnMapping"
    ]);
  }

  function isSpreadsheetAuthorized(settings) {
    const spreadsheetId = parseSpreadsheetId(settings?.spreadsheetId || settings?.spreadsheetUrl);
    const authorizedSpreadsheetId = parseSpreadsheetId(settings?.authorizedSpreadsheetId);
    return Boolean(spreadsheetId && authorizedSpreadsheetId === spreadsheetId);
  }

  function isConfigured(settings) {
    return Boolean(
      isSpreadsheetAuthorized(settings) &&
      String(settings?.sheetName || "").trim()
    );
  }

  root.Settings = {
    DEFAULT_SETTINGS,
    parseSpreadsheetId,
    buildSpreadsheetUrl,
    normalize,
    get,
    save,
    clear,
    isSpreadsheetAuthorized,
    isConfigured
  };
})();
