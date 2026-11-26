(() => {
  const root = globalThis.ProductToSheetsServices = globalThis.ProductToSheetsServices || {};

  const OAUTH_PLACEHOLDER_PATTERN = /(YOUR_|PASTE_|CLIENT_ID|REPLACE_ME)/i;
  const CONNECTION_STATE_KEY = "googleConnectionState";
  const CONNECTION_CONNECTED = "connected";
  const CONNECTION_DISCONNECTED = "disconnected";

  function createError(message, code = "GOOGLE_AUTH_ERROR") {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function getOAuthClientId() {
    const manifest = chrome.runtime.getManifest();
    return String(manifest?.oauth2?.client_id || "").trim();
  }

  function getOAuthScopes() {
    const manifest = chrome.runtime.getManifest();
    return Array.isArray(manifest?.oauth2?.scopes)
      ? manifest.oauth2.scopes.map(scope => String(scope || "").trim()).filter(Boolean)
      : [];
  }

  function isOAuthConfigured() {
    const clientId = getOAuthClientId();
    return Boolean(clientId) && !OAUTH_PLACEHOLDER_PATTERN.test(clientId);
  }

  function assertOAuthConfigured() {
    if (!isOAuthConfigured()) {
      throw createError(
        "The extension does not have a Google OAuth Client ID configured. The extension developer must configure OAuth before release.",
        "OAUTH_NOT_CONFIGURED"
      );
    }
  }

  async function getConnectionState() {
    const saved = await chrome.storage.local.get(CONNECTION_STATE_KEY);
    const value = saved?.[CONNECTION_STATE_KEY];

    if (value === CONNECTION_CONNECTED || value === CONNECTION_DISCONNECTED) {
      return value;
    }

    return "";
  }

  async function setConnectionState(value) {
    await chrome.storage.local.set({
      [CONNECTION_STATE_KEY]: value
    });
  }

  async function requestAuthToken(interactive) {
    let result;

    try {
      result = await chrome.identity.getAuthToken({
        interactive,
        enableGranularPermissions: true,
        scopes: getOAuthScopes()
      });
    } catch (error) {
      throw createError(
        interactive
          ? "Could not connect the Google account. Try Connect Google again."
          : "Google is not connected. Open Settings and click Connect Google.",
        "AUTH_REQUIRED"
      );
    }

    const token = typeof result === "string" ? result : result?.token;
    const grantedScopes = Array.isArray(result?.grantedScopes)
      ? result.grantedScopes
      : [];
    const requestedScopes = getOAuthScopes();

    if (grantedScopes.length && requestedScopes.some(scope => !grantedScopes.includes(scope))) {
      throw createError(
        "Google did not grant the required permission. Try Connect Google again and approve the requested access.",
        "AUTH_SCOPE_NOT_GRANTED"
      );
    }

    if (!token) {
      throw createError(
        interactive
          ? "Google did not return an access token. Try Connect Google again."
          : "Google is not connected. Open Settings and click Connect Google.",
        "AUTH_REQUIRED"
      );
    }

    return token;
  }

  async function getAuthToken(interactive = false) {
    assertOAuthConfigured();

    const connectionState = await getConnectionState();

    if (!interactive && connectionState === CONNECTION_DISCONNECTED) {
      throw createError(
        "Google is disconnected. Open Settings and click Connect Google.",
        "AUTH_REQUIRED"
      );
    }

    const token = await requestAuthToken(interactive);

    if (connectionState !== CONNECTION_CONNECTED) {
      await setConnectionState(CONNECTION_CONNECTED);
    }

    return token;
  }

  async function removeCachedToken(token) {
    if (!token) {
      return;
    }

    try {
      await chrome.identity.removeCachedAuthToken({ token });
    } catch (error) {
      // A failed cache cleanup should not hide the original API error.
    }
  }

  async function disconnect() {
    assertOAuthConfigured();

    // Persist the user's intent before touching Chrome's token cache. This
    // prevents a later non-interactive status check from immediately getting
    // another token and appearing connected again.
    await setConnectionState(CONNECTION_DISCONNECTED);

    try {
      await chrome.identity.clearAllCachedAuthTokens();
    } catch (error) {
      // The extension remains logically disconnected even if cache cleanup fails.
    }

    return { ok: true };
  }

  async function connect() {
    const token = await getAuthToken(true);
    return { ok: true, tokenPresent: Boolean(token) };
  }

  async function isConnected() {
    if (!isOAuthConfigured()) {
      return false;
    }

    const connectionState = await getConnectionState();

    if (connectionState === CONNECTION_DISCONNECTED) {
      return false;
    }

    try {
      await getAuthToken(false);
      return true;
    } catch (error) {
      return false;
    }
  }

  async function apiFetch(url, options = {}, fetchOptions = {}) {
    const interactive = Boolean(fetchOptions.interactive);
    const allowRetry = fetchOptions.retry !== false;
    const token = await getAuthToken(interactive);

    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`
      }
    });

    if (response.status === 401 && allowRetry) {
      await removeCachedToken(token);
      return apiFetch(url, options, {
        interactive: false,
        retry: false
      });
    }

    return response;
  }

  root.GoogleAuth = {
    connect,
    disconnect,
    isConnected,
    getConnectionState,
    getAuthToken,
    apiFetch,
    isOAuthConfigured,
    getOAuthClientId,
    getOAuthScopes,
    _createError: createError
  };
})();
