let cachedConfig = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action !== "SEND_PRODUCT_TO_SHEETS") {
    return;
  }

  sendProductToSheets(message.payload)
    .then(result => {
      sendResponse(result);
    })
    .catch(error => {
      sendResponse({
        ok: false,
        error: error.message || "Không gửi được dữ liệu sang Google Sheets."
      });
    });

  return true;
});

async function loadConfig() {
  if (cachedConfig) {
    return cachedConfig;
  }

  try {
    const configUrl = chrome.runtime.getURL("config.json");
    const response = await fetch(configUrl, {
      cache: "no-store"
    });

    if (!response.ok) {
      throw new Error("Không tìm thấy file config.json.");
    }

    const config = await response.json();

    if (!config.GOOGLE_APPS_SCRIPT_WEB_APP_URL) {
      throw new Error("Thiếu GOOGLE_APPS_SCRIPT_WEB_APP_URL trong config.json.");
    }

    cachedConfig = config;
    return cachedConfig;
  } catch (error) {
    throw new Error(
      "Chưa cấu hình Google Apps Script Web App URL. " +
      "Hãy copy .env.example thành .env, dán URL thật, rồi chạy: npm run build:config"
    );
  }
}

async function sendProductToSheets(productData) {
  const config = await loadConfig();
  const googleAppsScriptWebAppUrl = config.GOOGLE_APPS_SCRIPT_WEB_APP_URL;

  if (
    !googleAppsScriptWebAppUrl ||
    googleAppsScriptWebAppUrl.includes("YOUR_DEPLOYMENT_ID") ||
    googleAppsScriptWebAppUrl.includes("PASTE_YOUR")
  ) {
    throw new Error("Web App URL chưa hợp lệ. Hãy kiểm tra lại file .env và chạy lại npm run build:config.");
  }

  const payload = {
    link: productData.link || "",
    brand: productData.brand || "",
    price: productData.price || "",
    variants: productData.variants || "",
    image: productData.image || "",
    source: productData.source || ""
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);

  const response = await fetch(googleAppsScriptWebAppUrl, {
    method: "POST",
    headers: {
      "Content-Type": "text/plain;charset=utf-8"
    },
    body: JSON.stringify(payload),
    signal: controller.signal
  });

  clearTimeout(timeoutId);

  const responseText = await response.text();

  if (!response.ok) {
    const appsScriptError = extractAppsScriptHtmlError(responseText);

    if (appsScriptError) {
      throw new Error("Apps Script: " + appsScriptError);
    }

    throw new Error(`Apps Script trả về lỗi HTTP ${response.status}.`);
  }

  let result;

  try {
    result = JSON.parse(responseText);
  } catch (error) {
    const appsScriptError = extractAppsScriptHtmlError(responseText);

    if (appsScriptError) {
      throw new Error("Apps Script: " + appsScriptError);
    }

    throw new Error(
      "Apps Script không trả về JSON hợp lệ. Hãy kiểm tra deployment Web App."
    );
  }

  if (!result.ok) {
    throw new Error(result.error || "Apps Script xử lý thất bại.");
  }

  return result;
}


function extractAppsScriptHtmlError(html) {
  const text = String(html || "");

  if (!/<html[\s>]/i.test(text)) {
    return "";
  }

  const centeredError = text.match(
    /<div[^>]*style=["'][^"']*text-align\s*:\s*center[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
  );
  const bodyError = text.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const rawMessage = centeredError
    ? centeredError[1]
    : bodyError
      ? bodyError[1]
      : "";

  return decodeBasicHtmlEntities(
    rawMessage
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function decodeBasicHtmlEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&#(\d+);/g, (match, code) => {
      const codePoint = Number(code);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    })
    .replace(/&#x([0-9a-f]+);/gi, (match, code) => {
      const codePoint = Number.parseInt(code, 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    });
}
