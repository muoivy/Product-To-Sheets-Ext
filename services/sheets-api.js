(() => {
  const root = globalThis.ProductToSheetsServices = globalThis.ProductToSheetsServices || {};
  const GoogleAuth = root.GoogleAuth;
  const FieldConfig = root.FieldConfig;
  const Settings = root.Settings;

  if (!GoogleAuth || !FieldConfig || !Settings) {
    throw new Error("GoogleAuth, FieldConfig and Settings services must load before SheetsApi.");
  }

  const API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
  const HEADER_ROW = 1;
  const DATA_START_ROW = 2;
  const ROW_SCAN_CHUNK_SIZE = 1000;
  const PRODUCT_IMAGE_MODE = "FORMULA";
  const PRODUCT_IMAGE_ROW_HEIGHT = 75;

  const HEADER_ALIASES = Object.freeze(
    FieldConfig.FIELD_ORDER.reduce((result, field) => {
      result[field] = [...FieldConfig.FIELD_DEFINITIONS[field].aliases];
      return result;
    }, {})
  );

  const ROW_IDENTITY_HEADER_GROUPS = Object.freeze([
    Object.freeze(["Goods ID", "Goods Id", "GoodsID"]),
    Object.freeze(["SKU ID", "SKU Id", "SKUID", "SKU-ID"]),
    Object.freeze([...HEADER_ALIASES.link]),
    Object.freeze(["SKU"])
  ]);

  function apiError(message, code = "SHEETS_API_ERROR") {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function normalizeHeader(value) {
    return FieldConfig.normalizeHeader(value);
  }

  function findColumnIndexByAliases(headerMap, aliases) {
    for (const alias of aliases || []) {
      const normalizedAlias = normalizeHeader(alias);

      if (headerMap[normalizedAlias]) {
        return headerMap[normalizedAlias];
      }
    }

    return null;
  }

  function buildHeaderInfo(headers) {
    const headerMap = {};
    let lastHeaderColumn = 0;

    headers.forEach((header, index) => {
      const normalized = normalizeHeader(header);

      if (normalized) {
        if (!headerMap[normalized]) {
          headerMap[normalized] = index + 1;
        }
        lastHeaderColumn = index + 1;
      }
    });

    if (lastHeaderColumn < 1) {
      throw apiError("The Sheet does not have headers in row 1.", "MISSING_HEADERS");
    }

    return {
      map: headerMap,
      headers: headers.slice(0, lastHeaderColumn),
      lastHeaderColumn
    };
  }

  function getIdentityColumnIndexes(headerMap, mappedColumnIndexes = {}) {
    const columnIndexes = new Set();

    ROW_IDENTITY_HEADER_GROUPS.forEach(aliases => {
      const columnIndex = findColumnIndexByAliases(headerMap, aliases);

      if (columnIndex) {
        columnIndexes.add(columnIndex);
      }
    });

    const mappedLinkColumn = Number(mappedColumnIndexes?.link || 0);

    if (mappedLinkColumn > 0) {
      columnIndexes.add(mappedLinkColumn);
    }

    return columnIndexes;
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

  function escapeSheetName(sheetName) {
    return `'${String(sheetName || "").replace(/'/g, "''")}'`;
  }

  function valueFromExtendedValue(value) {
    if (!value || typeof value !== "object") {
      return "";
    }

    for (const key of ["stringValue", "numberValue", "boolValue", "formulaValue"]) {
      if (value[key] !== undefined && value[key] !== null) {
        return String(value[key]);
      }
    }

    return "";
  }

  function isAvailableDataRow(cellData, identityColumnIndexes, width) {
    for (let index = 0; index < width; index += 1) {
      const cell = cellData[index] || {};
      const displayedValue = String(
        cell.formattedValue ?? valueFromExtendedValue(cell.effectiveValue)
      ).trim();

      if (!displayedValue) {
        continue;
      }

      const formula = String(cell.userEnteredValue?.formulaValue || "").trim();

      if (!formula) {
        return false;
      }

      const columnIndex = index + 1;

      if (identityColumnIndexes.has(columnIndex)) {
        return false;
      }
    }

    return true;
  }

  async function readJsonResponse(response) {
    let payload = null;

    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }

    if (!response.ok) {
      const googleMessage = payload?.error?.message || "";
      const status = response.status;

      if (status === 403) {
        throw apiError(
          googleMessage || "Google denied access to the Sheet. Check the permissions of the connected Google account.",
          "SHEETS_FORBIDDEN"
        );
      }

      if (status === 404) {
        throw apiError(
          googleMessage || "Google Sheet not found. Check the Spreadsheet URL or ID.",
          "SPREADSHEET_NOT_FOUND"
        );
      }

      throw apiError(
        googleMessage || `Google Sheets API returned HTTP ${status}.`,
        "SHEETS_HTTP_ERROR"
      );
    }

    return payload || {};
  }

  async function sheetsFetch(url, options = {}, authOptions = {}) {
    const response = await GoogleAuth.apiFetch(url, options, authOptions);
    return readJsonResponse(response);
  }

  async function getSpreadsheetMetadata(spreadsheetId) {
    const fields = [
      "spreadsheetId",
      "properties(title)",
      "sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))"
    ].join(",");
    const url = `${API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent(fields)}`;
    return sheetsFetch(url);
  }

  async function readHeaderRow(spreadsheetId, sheetName) {
    const range = `${escapeSheetName(sheetName)}!${HEADER_ROW}:${HEADER_ROW}`;
    const url = `${API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`;
    const payload = await sheetsFetch(url);
    return Array.isArray(payload.values?.[0]) ? payload.values[0] : [];
  }

  function resolveSheetMetadata(metadata, sheetName) {
    const wanted = String(sheetName || "").trim();
    const sheet = (metadata.sheets || []).find(item => {
      return String(item?.properties?.title || "") === wanted;
    });

    if (!sheet) {
      const available = (metadata.sheets || [])
        .map(item => item?.properties?.title)
        .filter(Boolean)
        .join(", ");
      throw apiError(
        `Could not find the tab '${wanted}'.${available ? ` Available tabs: ${available}` : ""}`,
        "SHEET_NOT_FOUND"
      );
    }

    return sheet.properties;
  }

  async function getContext(settingsInput) {
    const spreadsheetId = Settings.parseSpreadsheetId(
      settingsInput?.spreadsheetId || settingsInput?.spreadsheetUrl
    );
    const sheetName = String(settingsInput?.sheetName || "").trim();

    if (!spreadsheetId) {
      throw apiError(
        "Spreadsheet URL or ID is not configured. Open the extension Settings.",
        "SHEET_NOT_CONFIGURED"
      );
    }

    if (!Settings.isSpreadsheetAuthorized(settingsInput)) {
      throw apiError(
        "This Google Sheet has not been authorized for Product To Sheets. Open Settings and click Authorize Sheet.",
        "SHEET_AUTHORIZATION_REQUIRED"
      );
    }

    if (!sheetName) {
      throw apiError(
        "Sheet tab name is not configured.",
        "SHEET_NOT_CONFIGURED"
      );
    }

    const metadata = await getSpreadsheetMetadata(spreadsheetId);
    const sheetProperties = resolveSheetMetadata(metadata, sheetName);
    const headers = await readHeaderRow(spreadsheetId, sheetName);
    const headerInfo = buildHeaderInfo(headers);

    return {
      spreadsheetId,
      spreadsheetTitle: metadata?.properties?.title || "",
      sheetName,
      sheetId: sheetProperties.sheetId,
      rowCount: sheetProperties.gridProperties?.rowCount || 0,
      columnCount: sheetProperties.gridProperties?.columnCount || 0,
      headerInfo
    };
  }

  function resolveFieldConfiguration(context, settingsInput) {
    return FieldConfig.resolveColumnMapping(
      context.headerInfo.headers,
      settingsInput?.enabledFields,
      settingsInput?.columnMapping
    );
  }

  function ensureValidFieldConfiguration(resolution, options = {}) {
    const requireAllMapped = options.requireAllMapped === true;

    if (!resolution.enabledFields.length) {
      throw apiError(
        "Select at least one field to export.",
        "NO_ENABLED_FIELDS"
      );
    }

    if (resolution.collisions.length) {
      const collision = resolution.collisions[0];
      const labels = FieldConfig.labelsForFields(collision.fields).join(" and ");
      throw apiError(
        `Two fields are mapped to the same Google Sheet column: ${labels}. Choose different columns.`,
        "DUPLICATE_COLUMN_MAPPING"
      );
    }

    if (resolution.staleMappedFields.length) {
      const labels = FieldConfig.labelsForFields(resolution.staleMappedFields).join(", ");
      throw apiError(
        `The column mapping is no longer valid for: ${labels}. A mapped header may have been renamed or removed. Open Settings and load the columns again.`,
        "STALE_COLUMN_MAPPING"
      );
    }

    if (requireAllMapped && resolution.unmappedFields.length) {
      const labels = FieldConfig.labelsForFields(resolution.unmappedFields).join(", ");
      throw apiError(
        `No Google Sheet column selected for: ${labels}.`,
        "UNMAPPED_FIELDS"
      );
    }

    if (!Object.keys(resolution.columnIndexes).length) {
      throw apiError(
        "No enabled field is mapped to a Google Sheet column.",
        "NO_MAPPED_FIELDS"
      );
    }
  }

  function buildConnectionResult(context, resolution) {
    const autoResolution = FieldConfig.resolveColumnMapping(
      context.headerInfo.headers,
      FieldConfig.FIELD_ORDER,
      {}
    );

    return {
      ok: true,
      spreadsheetId: context.spreadsheetId,
      spreadsheetTitle: context.spreadsheetTitle,
      sheetName: context.sheetName,
      sheetId: context.sheetId,
      headers: context.headerInfo.headers,
      enabledFields: resolution.enabledFields,
      columnMapping: resolution.columnMapping,
      autoColumnMapping: autoResolution.columnMapping,
      unmappedFields: resolution.unmappedFields,
      staleMappedFields: resolution.staleMappedFields,
      collisions: resolution.collisions
    };
  }

  async function inspectConnection(settingsInput) {
    const context = await getContext(settingsInput);
    const resolution = resolveFieldConfiguration(context, settingsInput);
    return buildConnectionResult(context, resolution);
  }

  async function testConnection(settingsInput) {
    const context = await getContext(settingsInput);
    const resolution = resolveFieldConfiguration(context, settingsInput);
    ensureValidFieldConfiguration(resolution, { requireAllMapped: true });
    return buildConnectionResult(context, resolution);
  }

  async function readGridChunk(context, startRow, numberOfRows) {
    const endRow = startRow + numberOfRows - 1;
    const endColumn = columnNumberToLetter(context.headerInfo.lastHeaderColumn);
    const range = `${escapeSheetName(context.sheetName)}!A${startRow}:${endColumn}${endRow}`;
    const fields = "sheets(data(startRow,startColumn,rowData(values(formattedValue,effectiveValue,userEnteredValue))))";
    const params = new URLSearchParams({
      ranges: range,
      fields
    });
    const url = `${API_BASE}/${encodeURIComponent(context.spreadsheetId)}?${params.toString()}`;
    const payload = await sheetsFetch(url);
    return payload?.sheets?.[0]?.data?.[0] || {};
  }

  async function appendRows(context, length) {
    const count = Math.max(1, Number(length) || 1);
    const url = `${API_BASE}/${encodeURIComponent(context.spreadsheetId)}:batchUpdate`;
    await sheetsFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: [
          {
            appendDimension: {
              sheetId: context.sheetId,
              dimension: "ROWS",
              length: count
            }
          }
        ]
      })
    });
    context.rowCount += count;
  }

  async function findFirstAvailableDataRow(context, identityColumnIndexes) {
    let currentRow = DATA_START_ROW;

    while (true) {
      if (currentRow > context.rowCount) {
        await appendRows(context, 1);
        return currentRow;
      }

      const numberOfRows = Math.min(
        ROW_SCAN_CHUNK_SIZE,
        context.rowCount - currentRow + 1
      );
      const gridData = await readGridChunk(context, currentRow, numberOfRows);
      const rowData = Array.isArray(gridData.rowData) ? gridData.rowData : [];

      for (let rowOffset = 0; rowOffset < numberOfRows; rowOffset += 1) {
        const cells = Array.isArray(rowData[rowOffset]?.values)
          ? rowData[rowOffset].values
          : [];

        if (
          isAvailableDataRow(
            cells,
            identityColumnIndexes,
            context.headerInfo.lastHeaderColumn
          )
        ) {
          return currentRow + rowOffset;
        }
      }

      currentRow += numberOfRows;
    }
  }

  function buildCellValue(field, value) {
    const definition = FieldConfig.getDefinition(field);

    if (definition?.type === "number") {
      const number = Number.parseFloat(String(value).replace(/[^0-9.-]/g, ""));

      if (Number.isFinite(number)) {
        return { numberValue: number };
      }
    }

    if (definition?.type === "image" && PRODUCT_IMAGE_MODE === "FORMULA") {
      const escaped = String(value || "").replace(/"/g, '""');
      return { formulaValue: `=IMAGE("${escaped}", 1)` };
    }

    return { stringValue: String(value ?? "") };
  }

  function buildUpdateCellRequest(context, rowIndex, columnIndex, field, value) {
    const definition = FieldConfig.getDefinition(field);
    const cell = {
      userEnteredValue: buildCellValue(field, value)
    };
    let fields = "userEnteredValue";

    if (definition?.type === "link") {
      cell.userEnteredFormat = {
        textFormat: {
          link: {
            uri: String(value || "")
          }
        }
      };
      fields += ",userEnteredFormat.textFormat.link";
    }

    return {
      updateCells: {
        rows: [{ values: [cell] }],
        fields,
        start: {
          sheetId: context.sheetId,
          rowIndex: rowIndex - 1,
          columnIndex: columnIndex - 1
        }
      }
    };
  }

  function buildRowHeightRequest(context, rowIndex) {
    return {
      updateDimensionProperties: {
        range: {
          sheetId: context.sheetId,
          dimension: "ROWS",
          startIndex: rowIndex - 1,
          endIndex: rowIndex
        },
        properties: {
          pixelSize: PRODUCT_IMAGE_ROW_HEIGHT
        },
        fields: "pixelSize"
      }
    };
  }

  async function batchUpdate(context, requests) {
    const url = `${API_BASE}/${encodeURIComponent(context.spreadsheetId)}:batchUpdate`;
    return sheetsFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests })
    });
  }

  async function recheckRowAvailable(context, rowIndex, identityColumnIndexes) {
    const gridData = await readGridChunk(context, rowIndex, 1);
    const cells = gridData?.rowData?.[0]?.values || [];
    return isAvailableDataRow(
      cells,
      identityColumnIndexes,
      context.headerInfo.lastHeaderColumn
    );
  }

  async function writeProduct(productData, settingsInput) {
    const settings = settingsInput || await Settings.get();
    const context = await getContext(settings);
    const resolution = resolveFieldConfiguration(context, settings);
    ensureValidFieldConfiguration(resolution, { requireAllMapped: false });

    const valuesToWrite = {};

    resolution.enabledFields.forEach(field => {
      valuesToWrite[field] = productData?.[field] ?? "";
    });

    const identityColumnIndexes = getIdentityColumnIndexes(
      context.headerInfo.map,
      resolution.columnIndexes
    );
    let targetRow = await findFirstAvailableDataRow(context, identityColumnIndexes);

    // Recheck immediately before writing to reduce the chance of two browser
    // instances choosing the same row at nearly the same time.
    if (!(await recheckRowAvailable(context, targetRow, identityColumnIndexes))) {
      targetRow = await findFirstAvailableDataRow(context, identityColumnIndexes);
    }

    const requests = [];

    resolution.enabledFields.forEach(field => {
      const columnIndex = resolution.columnIndexes[field];
      const value = valuesToWrite[field];

      if (!columnIndex || value === "" || value === null || value === undefined) {
        return;
      }

      requests.push(
        buildUpdateCellRequest(context, targetRow, columnIndex, field, value)
      );
    });

    if (resolution.columnIndexes.image && valuesToWrite.image) {
      requests.push(buildRowHeightRequest(context, targetRow));
    }

    if (!requests.length) {
      throw apiError(
        "There is no valid data in the selected fields to write to Google Sheets.",
        "NO_WRITABLE_DATA"
      );
    }

    await batchUpdate(context, requests);

    return {
      ok: true,
      row: targetRow,
      action: "inserted",
      spreadsheetId: context.spreadsheetId,
      spreadsheetTitle: context.spreadsheetTitle,
      sheetName: context.sheetName,
      enabledFields: resolution.enabledFields,
      mappedFields: Object.keys(resolution.columnIndexes),
      unmappedFields: resolution.unmappedFields
    };
  }

  async function createDefaultSpreadsheet(
    title = "Product To Sheets",
    sheetName = "Listing Product",
    enabledFieldsInput
  ) {
    const enabledFields = FieldConfig.normalizeEnabledFields(enabledFieldsInput);

    if (!enabledFields.length) {
      throw apiError("Select at least one field before creating a Google Sheet.", "NO_ENABLED_FIELDS");
    }

    const headers = enabledFields.map(field => FieldConfig.FIELD_DEFINITIONS[field].label);
    const createUrl = API_BASE;
    const payload = await sheetsFetch(createUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: { title: String(title || "Product To Sheets").trim() || "Product To Sheets" },
        sheets: [
          {
            properties: {
              title: String(sheetName || "Listing Product").trim() || "Listing Product",
              gridProperties: {
                rowCount: 1000,
                columnCount: Math.max(10, headers.length + 3)
              }
            }
          }
        ]
      })
    });

    const spreadsheetId = payload.spreadsheetId;
    const targetSheet = payload.sheets?.[0]?.properties;

    if (!spreadsheetId || targetSheet?.sheetId === undefined) {
      throw apiError("Google created the Sheet, but the response did not include a Spreadsheet ID.");
    }

    const requests = [
      {
        updateCells: {
          rows: [
            {
              values: headers.map(value => ({
                userEnteredValue: { stringValue: value },
                userEnteredFormat: {
                  textFormat: { bold: true }
                }
              }))
            }
          ],
          fields: "userEnteredValue,userEnteredFormat.textFormat.bold",
          start: {
            sheetId: targetSheet.sheetId,
            rowIndex: 0,
            columnIndex: 0
          }
        }
      }
    ];

    const context = {
      spreadsheetId,
      sheetId: targetSheet.sheetId
    };
    await batchUpdate(context, requests);

    const columnMapping = {};
    enabledFields.forEach(field => {
      columnMapping[field] = FieldConfig.FIELD_DEFINITIONS[field].label;
    });

    return {
      ok: true,
      spreadsheetId,
      spreadsheetUrl: Settings.buildSpreadsheetUrl(spreadsheetId),
      spreadsheetTitle: payload.properties?.title || title,
      sheetName: targetSheet.title || sheetName,
      headers,
      enabledFields,
      columnMapping
    };
  }

  root.SheetsApi = {
    HEADER_ALIASES,
    ROW_IDENTITY_HEADER_GROUPS,
    PRODUCT_IMAGE_ROW_HEIGHT,
    normalizeHeader,
    findColumnIndexByAliases,
    getIdentityColumnIndexes,
    columnNumberToLetter,
    isAvailableDataRow,
    buildHeaderInfo,
    getContext,
    inspectConnection,
    testConnection,
    createDefaultSpreadsheet,
    writeProduct,
    _resolveFieldConfiguration: resolveFieldConfiguration,
    _ensureValidFieldConfiguration: ensureValidFieldConfiguration,
    _buildCellValue: buildCellValue,
    _buildUpdateCellRequest: buildUpdateCellRequest,
    _buildRowHeightRequest: buildRowHeightRequest
  };
})();
