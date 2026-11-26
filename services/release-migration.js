(() => {
  const root = globalThis.ProductToSheetsServices = globalThis.ProductToSheetsServices || {};

  const DRIVE_FILE_MIGRATION_MIN_VERSION = "2.6.0";
  const AUTH_MODEL_KEY = "productToSheetsAuthModel";
  const AUTH_MODEL_DRIVE_FILE = "drive-file-v1";

  function parseVersion(version) {
    return String(version || "0")
      .split(".")
      .slice(0, 3)
      .map(part => Number.parseInt(part, 10) || 0);
  }

  function isVersionBefore(version, target) {
    const left = parseVersion(version);
    const right = parseVersion(target);
    for (let index = 0; index < 3; index += 1) {
      if (left[index] < right[index]) return true;
      if (left[index] > right[index]) return false;
    }
    return false;
  }

  async function markCurrentAuthModel() {
    await chrome.storage.local.set({
      [AUTH_MODEL_KEY]: AUTH_MODEL_DRIVE_FILE
    });
  }

  async function resetLegacySheetsAuthorization() {
    // v2.5.x used the broad spreadsheets scope. Clear cached OAuth state so
    // the next connection explicitly grants drive.file instead.
    await chrome.storage.local.set({
      googleConnectionState: "disconnected",
      [AUTH_MODEL_KEY]: AUTH_MODEL_DRIVE_FILE
    });

    try {
      await chrome.identity.clearAllCachedAuthTokens();
    } catch (_) {
      // Logical disconnection remains in effect even if Chrome cache cleanup fails.
    }

    const current = await chrome.storage.sync.get({ authorizedSpreadsheetId: "" });
    if (current.authorizedSpreadsheetId) {
      await chrome.storage.sync.set({ authorizedSpreadsheetId: "" });
    }
  }

  async function handleInstalled(details = {}) {
    const reason = String(details.reason || "");
    const previousVersion = String(details.previousVersion || "");

    if (reason === "update" && isVersionBefore(previousVersion, DRIVE_FILE_MIGRATION_MIN_VERSION)) {
      await resetLegacySheetsAuthorization();
      return { migrated: true };
    }

    await markCurrentAuthModel();
    return { migrated: false };
  }

  root.ReleaseMigration = {
    AUTH_MODEL_KEY,
    AUTH_MODEL_DRIVE_FILE,
    DRIVE_FILE_MIGRATION_MIN_VERSION,
    isVersionBefore,
    handleInstalled,
    _resetLegacySheetsAuthorization: resetLegacySheetsAuthorization
  };
})();
