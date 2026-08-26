/**
 * Google Apps Script standalone project.
 *
 * Dung cho Apps Script project tao rieng tai:
 * https://script.google.com/home
 */

// Dan Spreadsheet ID cua file Google Sheets vao day.
// Vi du URL sheet:
// https://docs.google.com/spreadsheets/d/1AbcDEFxxxxxxxxxxxx/edit
// thi Spreadsheet ID la phan: 1AbcDEFxxxxxxxxxxxx
const SPREADSHEET_ID = "PASTE_YOUR_SPREADSHEET_ID_HERE";

// Ten tab sheet ben duoi Google Sheets.
// Phai khop chinh xac chu hoa/thuong va khoang trang.
const SHEET_NAME = "Listing Product";

const HEADER_ROW = 1;
const DATA_START_ROW = 2;

// Quet theo tung khoi va dung ngay khi gap dong co the ghi dau tien.
// Khong dung getLastRow() va khong luu con tro dong, nen khong bo lai khoang trong.
const ROW_SCAN_CHUNK_SIZE = 1000;

/**
 * FORMULA = hien thi anh truc tiep trong o bang =IMAGE("url")
 * URL     = chi luu URL anh dang text
 */
const PRODUCT_IMAGE_MODE = "FORMULA";

/**
 * Mapping field tu Extension sang ten cot trong Google Sheets.
 *
 * Co the doi thu tu cot thoai mai.
 * Neu doi ten header, them ten moi vao alias tuong ung.
 */
const HEADER_ALIASES = {
  source: [
    "Source",
    "Marketplace",
    "Retailer",
    "Platform",
    "Store",
    "Amazon",
    "Instacart",
    "Walmart",
    "Amazon/Instacart",
    "Amazon Instacart",
    "Amazon/Instacart/Walmart",
    "Amazon Instacart Walmart"
  ],

  link: [
    "Product Link",
    "Link",
    "URL"
  ],

  brand: [
    "TRADEMARK",
    "Trademark",
    "Brand",
    "Product Brand"
  ],

  variants: [
    "Variants",
    "Variant",
    "Variation",
    "Size"
  ],

  price: [
    "Cost",
    "Price",
    "Product Cost"
  ],

  image: [
    "Product Image",
    "Image",
    "Image URL",
    "Main Image"
  ]
};

/**
 * Cac cot nhan dien mot dong listing dang duoc su dung.
 *
 * Neu mot cong thuc co ket qua hien thi trong cac cot nay (vi du
 * =HYPERLINK(...) tai Product Link), dong van duoc xem la dang su dung.
 * Cong thuc template tai cac cot khac se khong lam dong trong bi bo qua.
 */
const ROW_IDENTITY_HEADER_GROUPS = [
  HEADER_ALIASES.source,
  ["Goods ID", "Goods Id", "GoodsID"],
  ["SKU ID", "SKU Id", "SKUID", "SKU-ID"],
  HEADER_ALIASES.link,
  ["SKU"]
];

function doGet() {
  return jsonResponse({
    ok: true,
    message: "Product to Google Sheets Web App is running in gapless append mode.",
    spreadsheetId: SPREADSHEET_ID,
    sheetName: SHEET_NAME
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(10000);

    if (!e || !e.postData || !e.postData.contents) {
      throw new Error("No POST data received.");
    }

    if (!SPREADSHEET_ID || SPREADSHEET_ID === "PASTE_YOUR_SPREADSHEET_ID_HERE") {
      throw new Error("Ban chua cau hinh SPREADSHEET_ID trong Code.gs.");
    }

    const data = JSON.parse(e.postData.contents);
    const incomingLink = String(data.link || "").trim();

    if (!incomingLink) {
      throw new Error("Khong nhan duoc Product Link tu Extension.");
    }

    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sheet = getTargetSheet(ss);
    const headerInfo = getHeaderInfo(sheet);
    const headerMap = headerInfo.map;
    const valuesToWrite = {
      source: data.source || inferSourceFromLink(incomingLink),
      link: incomingLink,
      brand: data.brand || "",
      variants: data.variants || "",
      price: data.price || "",
      image: data.image || ""
    };
    const columnIndexes = getColumnIndexes(headerMap, valuesToWrite);

    if (!columnIndexes.link) {
      throw new Error(
        "Khong tim thay header Product Link. " +
        "Hay kiem tra hang 1 hoac them alias trong HEADER_ALIASES.link."
      );
    }

    const identityColumnIndexes = getIdentityColumnIndexes(headerMap);

    // Luon tim tu DATA_START_ROW de lap khoang trong som nhat.
    // Khong dung Script Properties/con tro nen viec xoa, chen, sap xep dong
    // hoac du lieu con sot se khong lam cac lan ghi sau nhay qua nhieu dong.
    const targetRow = findFirstAvailableDataRow(
      sheet,
      headerInfo.lastHeaderColumn,
      identityColumnIndexes
    );

    ensureRowExists(sheet, targetRow);

    // Cot Source cua Sheet co the dang la dropdown chi cho phep Amazon/Instacart.
    // Neu retailer moi (vi du Walmart) chua co trong validation, tu bo sung vao
    // validation cua dung o dich truoc khi ghi de khong lam request that bai.
    ensureSourceValidationAllowsValue(
      sheet,
      targetRow,
      columnIndexes.source,
      valuesToWrite.source
    );

    Object.keys(valuesToWrite).forEach(field => {
      const columnIndex = columnIndexes[field];
      const value = valuesToWrite[field];

      if (!columnIndex || value === "" || value === null || value === undefined) {
        return;
      }

      writeCellValue(sheet, targetRow, columnIndex, field, value);
    });

    return jsonResponse({
      ok: true,
      message: "Da them san pham moi vao Google Sheets (row " + targetRow + ").",
      row: targetRow,
      action: "inserted"
    });
  } catch (error) {
    return jsonResponse({
      ok: false,
      error: error.message || "Unknown Apps Script error."
    });
  } finally {
    try {
      lock.releaseLock();
    } catch (error) {
      // Ignore lock release error.
    }
  }
}

/**
 * Tim dong co the ghi dau tien, bat dau tu DATA_START_ROW moi request.
 *
 * Mot dong duoc xem la dang su dung neu:
 * - Co it nhat mot gia tri that (khong phai cong thuc) trong bat ky cot nao;
 * - Hoac co cong thuc dang hien thi du lieu trong cot nhan dien listing
 *   nhu Source, Goods ID, SKU ID, Product Link hoac SKU.
 *
 * Mot dong duoc xem la co the ghi neu:
 * - Chi co dropdown/data validation rong;
 * - Hoac chi co cong thuc template tai cac cot khac;
 * - Hoac hoan toan trong.
 *
 * Cach nay vua lap khoang trong som nhat, vua tranh viec cong thuc/template
 * o cac cot phia sau day dong ghi xuong rat xa.
 */
function findFirstAvailableDataRow(
  sheet,
  lastHeaderColumn,
  identityColumnIndexes
) {
  if (!Number.isInteger(lastHeaderColumn) || lastHeaderColumn < 1) {
    throw new Error("Khong xac dinh duoc pham vi cot de tim dong trong.");
  }

  let currentRow = DATA_START_ROW;

  while (true) {
    const maxRows = sheet.getMaxRows();

    if (currentRow > maxRows) {
      sheet.insertRowsAfter(maxRows, 1);
      return currentRow;
    }

    const numberOfRows = Math.min(
      ROW_SCAN_CHUNK_SIZE,
      maxRows - currentRow + 1
    );
    const range = sheet.getRange(
      currentRow,
      1,
      numberOfRows,
      lastHeaderColumn
    );
    const displayedValues = range.getDisplayValues();
    const formulas = range.getFormulas();

    for (let rowOffset = 0; rowOffset < numberOfRows; rowOffset += 1) {
      if (
        isAvailableDataRow(
          displayedValues[rowOffset],
          formulas[rowOffset],
          identityColumnIndexes
        )
      ) {
        return currentRow + rowOffset;
      }
    }

    currentRow += numberOfRows;
  }
}

function isAvailableDataRow(
  displayedRowValues,
  formulaRowValues,
  identityColumnIndexes
) {
  for (let index = 0; index < displayedRowValues.length; index += 1) {
    const displayedValue = String(displayedRowValues[index] || "").trim();

    if (!displayedValue) {
      continue;
    }

    const formula = String(formulaRowValues[index] || "").trim();

    // Gia tri nhap that, dropdown da chon, checkbox co gia tri, v.v.
    if (!formula) {
      return false;
    }

    // Cong thuc o cot nhan dien listing van bao ve dong khoi bi ghi de.
    const columnIndex = index + 1;

    if (identityColumnIndexes.has(columnIndex)) {
      return false;
    }

    // Cong thuc template tai cot khac duoc bo qua.
  }

  return true;
}

function getIdentityColumnIndexes(headerMap) {
  const columnIndexes = new Set();

  ROW_IDENTITY_HEADER_GROUPS.forEach(aliases => {
    const columnIndex = findColumnIndexByAliases(headerMap, aliases);

    if (columnIndex) {
      columnIndexes.add(columnIndex);
    }
  });

  return columnIndexes;
}

/**
 * Gapless append khong con luu con tro dong. Giu cac ham nay de ban nang cap tu
 * v1.1.1/v1.1.2 co the chay ma khong bi loi; ham chi xoa property cu neu co.
 */
function resetNextDataRowPointer() {
  clearLegacyNextRowProperties();
  Logger.log(
    "Gapless append khong dung con tro dong. Da xoa cac property cu neu ton tai."
  );
}

function resetNextProductRowPointer() {
  resetNextDataRowPointer();
}

function clearLegacyNextRowProperties() {
  try {
    const properties = PropertiesService.getScriptProperties();
    const allProperties = properties.getProperties();

    Object.keys(allProperties).forEach(key => {
      if (
        key.indexOf("NEXT_EMPTY_DATA_ROW_") === 0 ||
        key.indexOf("NEXT_PRODUCT_ROW_") === 0
      ) {
        properties.deleteProperty(key);
      }
    });
  } catch (error) {
    // Khong anh huong den qua trinh ghi du lieu.
  }
}

/**
 * Chay thu cong de xem mot dong dang bi xem la trong hay dang su dung.
 * Ket qua nam trong Execution log cua Apps Script.
 */
function inspectDataRow(rowIndex) {
  if (!Number.isInteger(rowIndex) || rowIndex < DATA_START_ROW) {
    throw new Error("rowIndex phai la so nguyen tu " + DATA_START_ROW + " tro len.");
  }

  if (!SPREADSHEET_ID || SPREADSHEET_ID === "PASTE_YOUR_SPREADSHEET_ID_HERE") {
    throw new Error("Ban chua cau hinh SPREADSHEET_ID trong Code.gs.");
  }

  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = getTargetSheet(ss);
  const headerInfo = getHeaderInfo(sheet);
  const identityColumnIndexes = getIdentityColumnIndexes(headerInfo.map);
  const range = sheet.getRange(rowIndex, 1, 1, headerInfo.lastHeaderColumn);
  const displayedValues = range.getDisplayValues()[0];
  const formulas = range.getFormulas()[0];
  const headers = headerInfo.headers;
  const blockingCells = [];

  displayedValues.forEach((displayedValue, index) => {
    const text = String(displayedValue || "").trim();

    if (!text) {
      return;
    }

    const formula = String(formulas[index] || "").trim();
    const columnIndex = index + 1;
    const blocksRow = !formula || identityColumnIndexes.has(columnIndex);

    if (blocksRow) {
      blockingCells.push({
        column: columnIndex,
        header: headers[index] || "",
        displayedValue: text,
        hasFormula: Boolean(formula)
      });
    }
  });

  const result = {
    row: rowIndex,
    available: blockingCells.length === 0,
    blockingCells: blockingCells
  };

  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * Dam bao o Source chap nhan marketplace dang duoc ghi.
 *
 * Ho tro hai kieu dropdown pho bien cua Google Sheets:
 * - Dropdown nhap truc tiep danh sach gia tri (VALUE_IN_LIST).
 * - Dropdown lay gia tri tu mot range (VALUE_IN_RANGE).
 *
 * Voi VALUE_IN_RANGE, script KHONG sua range nguon de tranh tac dong den cac
 * sheet/rule khac. Chi o Source cua dong dang ghi duoc chuyen thanh danh sach
 * cuc bo gom cac gia tri cu + retailer moi.
 */
function ensureSourceValidationAllowsValue(
  sheet,
  rowIndex,
  columnIndex,
  value
) {
  if (
    !columnIndex ||
    value === "" ||
    value === null ||
    value === undefined
  ) {
    return;
  }

  const range = sheet.getRange(rowIndex, columnIndex);
  const rule = range.getDataValidation();

  if (!rule) {
    return;
  }

  const wantedValue = String(value).trim();

  if (!wantedValue) {
    return;
  }

  const criteriaType = rule.getCriteriaType();
  const criteriaValues = rule.getCriteriaValues();
  const listCriteria = SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST;
  const rangeCriteria = SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE;

  if (criteriaType === listCriteria) {
    const currentValues = Array.isArray(criteriaValues[0])
      ? criteriaValues[0]
      : [];

    if (validationListContains(currentValues, wantedValue)) {
      return;
    }

    const showDropdown = criteriaValues.length > 1
      ? criteriaValues[1] !== false
      : true;
    const updatedValues = appendUniqueValidationValue(
      currentValues,
      wantedValue
    );
    const updatedRule = rule
      .copy()
      .withCriteria(listCriteria, [updatedValues, showDropdown])
      .build();

    range.setDataValidation(updatedRule);
    return;
  }

  if (criteriaType === rangeCriteria) {
    const sourceRange = criteriaValues[0];
    const showDropdown = criteriaValues.length > 1
      ? criteriaValues[1] !== false
      : true;
    let currentValues = [];

    if (
      sourceRange &&
      typeof sourceRange.getDisplayValues === "function"
    ) {
      currentValues = sourceRange
        .getDisplayValues()
        .reduce((result, row) => result.concat(row), [])
        .map(item => String(item || "").trim())
        .filter(Boolean);
    }

    if (validationListContains(currentValues, wantedValue)) {
      return;
    }

    const updatedValues = appendUniqueValidationValue(
      currentValues,
      wantedValue
    );
    const updatedRule = rule
      .copy()
      .withCriteria(listCriteria, [updatedValues, showDropdown])
      .build();

    range.setDataValidation(updatedRule);
  }
}

function validationListContains(values, wantedValue) {
  const normalizedWanted = normalizeValidationValue(wantedValue);

  return values.some(value => {
    return normalizeValidationValue(value) === normalizedWanted;
  });
}

function appendUniqueValidationValue(values, valueToAdd) {
  const result = [];
  const seen = new Set();

  values.concat([valueToAdd]).forEach(value => {
    const text = String(value || "").trim();
    const normalized = normalizeValidationValue(text);

    if (!text || seen.has(normalized)) {
      return;
    }

    seen.add(normalized);
    result.push(text);
  });

  return result;
}

function normalizeValidationValue(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function getColumnIndexes(headerMap, valuesToWrite) {
  const columnIndexes = {};

  Object.keys(valuesToWrite).forEach(field => {
    columnIndexes[field] = findColumnIndexByAliases(
      headerMap,
      HEADER_ALIASES[field]
    );
  });

  return columnIndexes;
}

function writeCellValue(sheet, rowIndex, columnIndex, field, value) {
  const range = sheet.getRange(rowIndex, columnIndex);

  if (field === "image") {
    if (PRODUCT_IMAGE_MODE === "FORMULA") {
      range.setFormula('=IMAGE("' + escapeFormulaString(value) + '", 1)');
      sheet.setRowHeight(rowIndex, 75);
      return;
    }

    range.setValue(value);
    return;
  }

  range.setValue(value);
}

function ensureRowExists(sheet, rowIndex) {
  const maxRows = sheet.getMaxRows();

  if (rowIndex > maxRows) {
    sheet.insertRowsAfter(maxRows, rowIndex - maxRows);
  }
}

function escapeFormulaString(value) {
  return String(value || "").replace(/"/g, '""');
}

function getTargetSheet(ss) {
  const sheet = ss.getSheetByName(SHEET_NAME);

  if (!sheet) {
    throw new Error(
      "Khong tim thay tab sheet ten '" + SHEET_NAME + "'. " +
      "Hay doi ten tab sheet hoac sua SHEET_NAME trong Code.gs."
    );
  }

  return sheet;
}

function normalizeHeader(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function getHeaderInfo(sheet) {
  const sheetLastColumn = sheet.getLastColumn();

  if (sheetLastColumn < 1) {
    throw new Error("Sheet chua co header o hang 1.");
  }

  const headers = sheet
    .getRange(HEADER_ROW, 1, 1, sheetLastColumn)
    .getDisplayValues()[0];
  const headerMap = {};
  let lastHeaderColumn = 0;

  headers.forEach((header, index) => {
    const normalized = normalizeHeader(header);

    if (normalized) {
      headerMap[normalized] = index + 1;
      lastHeaderColumn = index + 1;
    }
  });

  if (lastHeaderColumn < 1) {
    throw new Error("Sheet chua co header o hang 1.");
  }

  return {
    map: headerMap,
    headers: headers.slice(0, lastHeaderColumn),
    lastHeaderColumn: lastHeaderColumn
  };
}

function findColumnIndexByAliases(headerMap, aliases) {
  for (const alias of aliases) {
    const normalizedAlias = normalizeHeader(alias);

    if (headerMap[normalizedAlias]) {
      return headerMap[normalizedAlias];
    }
  }

  return null;
}

function inferSourceFromLink(value) {
  const text = String(value || "").trim();

  if (/amazon\./i.test(text)) {
    return "Amazon";
  }

  if (/instacart\.com/i.test(text)) {
    return "Instacart";
  }

  if (/walmart\.com/i.test(text)) {
    return "Walmart";
  }

  return "";
}

function jsonResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
