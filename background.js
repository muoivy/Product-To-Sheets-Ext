importScripts(
  "services/google-auth.js",
  "services/release-migration.js",
  "services/sheet-picker.js",
  "services/field-config.js",
  "services/settings.js",
  "services/sheets-api.js"
);

const {
  GoogleAuth,
  ReleaseMigration,
  SheetPicker,
  FieldConfig,
  Settings,
  SheetsApi
} = globalThis.ProductToSheetsServices;


chrome.runtime.onInstalled.addListener(details => {
  ReleaseMigration.handleInstalled(details).catch(() => {
    // A migration failure must not prevent the extension background worker
    // from servicing normal requests. The user can reconnect from Settings.
  });
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  SheetPicker.handleExternalMessage(message, sender)
    .then(sendResponse)
    .catch(error => {
      sendResponse({
        ok: false,
        code: error.code || "PICKER_EXTERNAL_ERROR",
        error: error.message || "Google Picker communication failed."
      });
    });

  return true;
});

chrome.windows.onRemoved.addListener(windowId => {
  SheetPicker.handleWindowRemoved(windowId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch(error => {
      sendResponse({
        ok: false,
        code: error.code || "UNKNOWN_ERROR",
        error: error.message || "Unknown extension error."
      });
    });

  return true;
});

async function handleMessage(message) {
  switch (message?.action) {
    case "GET_EXTENSION_STATUS":
      return getExtensionStatus();

    case "CONNECT_GOOGLE":
      await GoogleAuth.connect();
      return { ok: true };

    case "DISCONNECT_GOOGLE":
      await GoogleAuth.disconnect();
      return { ok: true };


    case "AUTHORIZE_SPREADSHEET": {
      const current = await Settings.get();
      const candidate = Settings.normalize(current, message.settings || {});
      const requestedId = Settings.parseSpreadsheetId(
        candidate.spreadsheetId || candidate.spreadsheetUrl
      );
      const picked = await SheetPicker.pickSpreadsheet(requestedId);
      const settings = await Settings.save({
        ...candidate,
        spreadsheetId: picked.spreadsheetId,
        spreadsheetUrl: Settings.buildSpreadsheetUrl(picked.spreadsheetId),
        authorizedSpreadsheetId: picked.spreadsheetId
      });

      return {
        ok: true,
        spreadsheetId: picked.spreadsheetId,
        spreadsheetUrl: settings.spreadsheetUrl,
        settings
      };
    }

    case "INSPECT_SHEET_CONNECTION": {
      const current = await Settings.get();
      const candidate = Settings.normalize(current, message.settings || {});
      const result = await SheetsApi.inspectConnection(candidate);
      const settings = await Settings.save(candidate);
      return { ...result, settings };
    }

    case "TEST_SHEET_CONNECTION": {
      const current = await Settings.get();
      const candidate = Settings.normalize(current, message.settings || {});
      const result = await SheetsApi.testConnection(candidate);
      const settings = await Settings.save({
        ...candidate,
        enabledFields: result.enabledFields,
        columnMapping: result.columnMapping
      });
      return { ...result, settings };
    }

    case "CREATE_DEFAULT_SPREADSHEET": {
      const result = await SheetsApi.createDefaultSpreadsheet(
        message.title || "Product To Sheets",
        message.sheetName || "Listing Product",
        message.enabledFields
      );
      const settings = await Settings.save({
        ...result,
        authorizedSpreadsheetId: result.spreadsheetId,
        enabledFields: result.enabledFields,
        columnMapping: result.columnMapping
      });
      return { ...result, settings };
    }

    case "SEND_PRODUCT_TO_SHEETS": {
      const settings = await Settings.get();

      if (!Settings.isConfigured(settings)) {
        const error = new Error(
          "Google Sheet is not configured. Open Settings and choose your Google Sheet."
        );
        error.code = "SHEET_NOT_CONFIGURED";
        throw error;
      }

      return SheetsApi.writeProduct(message.payload || {}, settings);
    }

    default:
      return {
        ok: false,
        code: "UNKNOWN_ACTION",
        error: "Unknown action."
      };
  }
}

async function getExtensionStatus() {
  const settings = await Settings.get();
  const googleConnected = await GoogleAuth.isConnected();

  return {
    ok: true,
    oauthConfigured: GoogleAuth.isOAuthConfigured(),
    googleConnected,
    sheetAuthorized: Settings.isSpreadsheetAuthorized(settings),
    sheetConfigured: Settings.isConfigured(settings),
    settings,
    fieldDefinitions: FieldConfig.getDefinitionsForUi()
  };
}
