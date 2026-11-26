const getProductBtn = document.getElementById("getProductBtn");
const settingsBtn = document.getElementById("settingsBtn");
const statusBox = document.getElementById("status");

const CONTENT_SCRIPT_FILES = [
  "scrapers/shared.js",
  "scrapers/amazon.js",
  "scrapers/instacart.js",
  "scrapers/walmart.js",
  "content.js"
];

let fieldLabelMap = new Map();

const SUPPORTED_HOSTS = [
  /(^|\.)amazon\./i,
  /(^|\.)instacart\.com$/i,
  /(^|\.)walmart\.com$/i
];

function setStatus(message, type = "") {
  statusBox.textContent = message;
  statusBox.className = type;
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  return tabs[0];
}

function isSupportedProductUrl(url) {
  try {
    const parsedUrl = new URL(url);
    return SUPPORTED_HOSTS.some(pattern => pattern.test(parsedUrl.hostname));
  } catch (error) {
    return false;
  }
}

async function scrapeCurrentTab(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: CONTENT_SCRIPT_FILES
  });

  try {
    return await chrome.tabs.sendMessage(tabId, {
      action: "SCRAPE_PRODUCT"
    });
  } catch (error) {
    return chrome.tabs.sendMessage(tabId, {
      action: "SCRAPE_PRODUCT"
    });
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

    fieldLabelMap = new Map(
      (status.fieldDefinitions || []).map(field => [field.key, field.label])
    );

    if (!status.oauthConfigured) {
      getProductBtn.disabled = true;
      setStatus(
        "Developer setup is incomplete: the Google OAuth Client ID has not been configured.",
        "error"
      );
      return;
    }

    if (!status.googleConnected || !status.sheetConfigured) {
      getProductBtn.disabled = true;
      setStatus(
        "Not ready. Open Settings, connect Google, and choose your Google Sheet.",
        "warning"
      );
      return;
    }

    getProductBtn.disabled = false;
    setStatus(
      `Ready\nSheet: ${status.settings.sheetName}`,
      "success"
    );
  } catch (error) {
    getProductBtn.disabled = true;
    setStatus(error.message, "error");
  }
}

settingsBtn.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

getProductBtn.addEventListener("click", async () => {
  getProductBtn.disabled = true;
  setStatus("Getting product data...", "loading");

  try {
    const tab = await getActiveTab();

    if (!tab || !tab.id) {
      throw new Error("Could not find the active tab.");
    }

    if (!tab.url || !isSupportedProductUrl(tab.url)) {
      throw new Error(
        "Open an Amazon, Instacart, or Walmart product detail page before clicking Get Product."
      );
    }

    const scrapeResult = await scrapeCurrentTab(tab.id);

    if (!scrapeResult || !scrapeResult.ok) {
      throw new Error(scrapeResult?.error || "Could not retrieve product data.");
    }

    const productData = scrapeResult.data;
    const sendResult = await chrome.runtime.sendMessage({
      action: "SEND_PRODUCT_TO_SHEETS",
      payload: productData
    });

    if (!sendResult || !sendResult.ok) {
      if (
        ["AUTH_REQUIRED", "SHEET_NOT_CONFIGURED", "OAUTH_NOT_CONFIGURED"].includes(
          sendResult?.code
        )
      ) {
        throw new Error(
          `${sendResult?.error || "Google Sheets is not ready."}\n\nOpen Settings to configure the extension.`
        );
      }

      throw new Error(sendResult?.error || "Failed to send product data to Google Sheets.");
    }

    let message = "Product added to Google Sheets.";

    if (sendResult.row) {
      message += `\nNew row: ${sendResult.row}`;
    }

    if (sendResult.unmappedFields && sendResult.unmappedFields.length > 0) {
      const labels = sendResult.unmappedFields.map(
        field => fieldLabelMap.get(field) || field
      );
      message += `\n\nNot written because no column is mapped: ${labels.join(", ")}`;
    }

    if (scrapeResult.missingFields && scrapeResult.missingFields.length > 0) {
      const enabledFields = new Set(sendResult.enabledFields || []);
      const missingLabels = scrapeResult.missingFields
        .filter(field => enabledFields.has(field))
        .map(field => fieldLabelMap.get(field) || field);

      if (missingLabels.length > 0) {
        message += "\n\nMissing data: " + missingLabels.join(", ");
      }
    }

    setStatus(message, "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    getProductBtn.disabled = false;
  }
});

refreshStatus();
