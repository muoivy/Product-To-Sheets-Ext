(() => {
  const root = globalThis.ProductToSheetsServices = globalThis.ProductToSheetsServices || {};
  const GoogleAuth = root.GoogleAuth;

  if (!GoogleAuth) {
    throw new Error("GoogleAuth service must load before SheetPicker.");
  }

  const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
  const GOOGLE_SHEETS_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
  const PICKER_PAGE_URL = "https://muoivy.com/product-to-sheets/picker/";
  const PICKER_TIMEOUT_MS = 5 * 60 * 1000;
  const pendingSessions = new Map();

  function pickerError(message, code = "SHEET_PICKER_ERROR") {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function randomState() {
    if (globalThis.crypto?.randomUUID) {
      return globalThis.crypto.randomUUID();
    }

    if (globalThis.crypto?.getRandomValues) {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    }

    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function buildPickerPageUrl(channel, preselectedSpreadsheetId = "") {
    const url = new URL(PICKER_PAGE_URL);
    url.searchParams.set("extension_id", chrome.runtime.id);
    url.searchParams.set("channel", channel);

    const fileId = String(preselectedSpreadsheetId || "").trim();
    if (fileId) {
      url.searchParams.set("file_id", fileId);
    }

    return url.toString();
  }

  function isAllowedPickerSender(sender) {
    const senderUrl = String(sender?.url || "");
    if (!senderUrl) {
      return false;
    }

    try {
      const url = new URL(senderUrl);
      return url.origin === "https://muoivy.com" &&
        url.pathname.startsWith("/product-to-sheets/picker/");
    } catch (error) {
      return false;
    }
  }

  function cleanupSession(channel) {
    const session = pendingSessions.get(channel);
    if (!session) {
      return;
    }

    if (session.timeoutId) {
      clearTimeout(session.timeoutId);
    }

    pendingSessions.delete(channel);
  }

  async function closePickerWindow(session) {
    if (!session?.windowId) {
      return;
    }

    try {
      await chrome.windows.remove(session.windowId);
    } catch (error) {
      // The user may already have closed the Picker window.
    }
  }

  async function pickSpreadsheet(preselectedSpreadsheetId = "") {
    const accessToken = await GoogleAuth.getAuthToken(true);
    const channel = randomState();
    const pickerUrl = buildPickerPageUrl(channel, preselectedSpreadsheetId);

    return new Promise(async (resolve, reject) => {
      const session = {
        channel,
        accessToken,
        preselectedSpreadsheetId: String(preselectedSpreadsheetId || "").trim(),
        windowId: null,
        resolve,
        reject,
        timeoutId: null
      };

      session.timeoutId = setTimeout(async () => {
        cleanupSession(channel);
        await closePickerWindow(session);
        reject(pickerError(
          "Google Picker timed out. Click Authorize Sheet and try again.",
          "SHEET_PICKER_TIMEOUT"
        ));
      }, PICKER_TIMEOUT_MS);

      pendingSessions.set(channel, session);

      try {
        const pickerWindow = await chrome.windows.create({
          url: pickerUrl,
          type: "popup",
          width: 1080,
          height: 760,
          focused: true
        });
        session.windowId = pickerWindow?.id ?? null;
      } catch (error) {
        cleanupSession(channel);
        reject(pickerError(
          "Could not open Google Picker. Try Authorize Sheet again.",
          "SHEET_PICKER_OPEN_FAILED"
        ));
      }
    });
  }

  async function handleExternalMessage(message, sender) {
    if (!isAllowedPickerSender(sender)) {
      return {
        ok: false,
        code: "PICKER_ORIGIN_NOT_ALLOWED",
        error: "This page is not allowed to communicate with Product To Sheets."
      };
    }

    const channel = String(message?.channel || "").trim();
    const session = pendingSessions.get(channel);

    if (!channel || !session) {
      return {
        ok: false,
        code: "PICKER_SESSION_NOT_FOUND",
        error: "The Google Picker session has expired. Return to Product To Sheets and try again."
      };
    }

    switch (message?.action) {
      case "PRODUCT_TO_SHEETS_PICKER_INIT":
        return {
          ok: true,
          accessToken: session.accessToken,
          preselectedSpreadsheetId: session.preselectedSpreadsheetId,
          mimeType: GOOGLE_SHEETS_MIME_TYPE
        };

      case "PRODUCT_TO_SHEETS_PICKER_SELECTED": {
        const spreadsheetId = String(message?.spreadsheetId || "").trim();
        if (!/^[a-zA-Z0-9_-]{20,}$/.test(spreadsheetId)) {
          return {
            ok: false,
            code: "PICKER_INVALID_FILE",
            error: "Google Picker returned an invalid spreadsheet ID."
          };
        }

        cleanupSession(channel);
        await closePickerWindow(session);
        session.resolve({
          ok: true,
          spreadsheetId,
          pickedFileIds: [spreadsheetId]
        });
        return { ok: true };
      }

      case "PRODUCT_TO_SHEETS_PICKER_CANCELLED":
        cleanupSession(channel);
        await closePickerWindow(session);
        session.reject(pickerError(
          "Google Sheet authorization was cancelled.",
          "SHEET_PICKER_CANCELLED"
        ));
        return { ok: true };

      case "PRODUCT_TO_SHEETS_PICKER_ERROR": {
        const detail = String(message?.error || "Google Picker could not authorize the spreadsheet.").trim();
        cleanupSession(channel);
        await closePickerWindow(session);
        session.reject(pickerError(detail, "SHEET_PICKER_REMOTE_ERROR"));
        return { ok: true };
      }

      default:
        return {
          ok: false,
          code: "PICKER_UNKNOWN_ACTION",
          error: "Unknown Google Picker message."
        };
    }
  }

  function handleWindowRemoved(windowId) {
    for (const [channel, session] of pendingSessions.entries()) {
      if (session.windowId !== windowId) {
        continue;
      }

      cleanupSession(channel);
      session.reject(pickerError(
        "Google Sheet authorization was cancelled.",
        "SHEET_PICKER_CANCELLED"
      ));
      break;
    }
  }

  root.SheetPicker = {
    DRIVE_FILE_SCOPE,
    GOOGLE_SHEETS_MIME_TYPE,
    PICKER_PAGE_URL,
    buildPickerPageUrl,
    pickSpreadsheet,
    handleExternalMessage,
    handleWindowRemoved,
    _isAllowedPickerSender: isAllowedPickerSender,
    _pendingSessions: pendingSessions
  };
})();
