(() => {
  const root = globalThis.ProductToSheetsServices = globalThis.ProductToSheetsServices || {};

  const FIELD_ORDER = Object.freeze([
    "title",
    "productId",
    "brand",
    "link",
    "image",
    "variants",
    "currentPrice",
    "originalPrice",
    "stock",
    "rating",
    "ratingCount",
    "boughtPastMonth"
  ]);

  const FIELD_DEFINITIONS = Object.freeze({
    title: Object.freeze({
      key: "title",
      label: "Product Title",
      aliases: Object.freeze(["Product Title", "Title", "Product Name"]),
      type: "text"
    }),
    productId: Object.freeze({
      key: "productId",
      label: "Product ID",
      aliases: Object.freeze(["Product ID", "ProductId", "Product Identifier"]),
      type: "text"
    }),
    brand: Object.freeze({
      key: "brand",
      label: "Brand",
      aliases: Object.freeze(["Brand", "Brand Name"]),
      type: "text"
    }),
    link: Object.freeze({
      key: "link",
      label: "Product Link",
      aliases: Object.freeze(["Product Link", "Link", "URL"]),
      type: "link"
    }),
    image: Object.freeze({
      key: "image",
      label: "Product Image",
      aliases: Object.freeze(["Product Image", "Image", "Image URL", "Main Image"]),
      type: "image"
    }),
    variants: Object.freeze({
      key: "variants",
      label: "Variation",
      aliases: Object.freeze(["Variants", "Variant", "Variation", "Size"]),
      type: "text"
    }),
    currentPrice: Object.freeze({
      key: "currentPrice",
      label: "Current Price",
      aliases: Object.freeze(["Current Price", "Sale Price", "Now Price"]),
      type: "number"
    }),
    originalPrice: Object.freeze({
      key: "originalPrice",
      label: "Original Price",
      aliases: Object.freeze(["Original Price", "Regular Price", "Was Price", "List Price"]),
      type: "number"
    }),
    stock: Object.freeze({
      key: "stock",
      label: "Stock",
      aliases: Object.freeze(["Stock", "Availability", "Stock Status"]),
      type: "text"
    }),
    rating: Object.freeze({
      key: "rating",
      label: "Rating",
      aliases: Object.freeze(["Rating", "Product Rating", "Average Rating"]),
      type: "number"
    }),
    ratingCount: Object.freeze({
      key: "ratingCount",
      label: "Rating Count",
      aliases: Object.freeze(["Rating Count", "Review Count", "Number of Ratings", "Ratings Count", "Number of Reviews", "Reviews Count"]),
      type: "number"
    }),
    boughtPastMonth: Object.freeze({
      key: "boughtPastMonth",
      label: "Bought in Past Month",
      aliases: Object.freeze(["Bought in Past Month", "Bought Past Month", "Amazon Sales Trend"]),
      type: "text"
    })
  });

  const DEFAULT_ENABLED_FIELDS = Object.freeze([...FIELD_ORDER]);

  function normalizeHeader(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function migrateLegacyFieldKey(field) {
    const key = String(field || "").trim();
    return key === "reviewCount" ? "ratingCount" : key;
  }

  function normalizeEnabledFields(value) {
    if (!Array.isArray(value)) {
      return [...DEFAULT_ENABLED_FIELDS];
    }

    const seen = new Set();
    const result = [];

    value.forEach(field => {
      const key = migrateLegacyFieldKey(field);

      if (!FIELD_DEFINITIONS[key] || seen.has(key)) {
        return;
      }

      seen.add(key);
      result.push(key);
    });

    return FIELD_ORDER.filter(field => result.includes(field));
  }

  function normalizeColumnMapping(value) {
    const input = value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
    const result = {};

    FIELD_ORDER.forEach(field => {
      const legacyField = field === "ratingCount" ? "reviewCount" : "";
      const header = String(input[field] || (legacyField ? input[legacyField] : "") || "").trim();

      if (header) {
        result[field] = header;
      }
    });

    return result;
  }

  function getDefinition(field) {
    return FIELD_DEFINITIONS[field] || null;
  }

  function getDefinitionsForUi() {
    return FIELD_ORDER.map(field => ({
      key: field,
      label: FIELD_DEFINITIONS[field].label,
      type: FIELD_DEFINITIONS[field].type
    }));
  }

  function findHeaderIndex(headers, headerName) {
    const wanted = normalizeHeader(headerName);

    if (!wanted) {
      return -1;
    }

    return headers.findIndex(header => normalizeHeader(header) === wanted);
  }

  function findHeaderIndexByAliases(headers, aliases) {
    for (const alias of aliases || []) {
      const index = findHeaderIndex(headers, alias);

      if (index >= 0) {
        return index;
      }
    }

    return -1;
  }

  function resolveColumnMapping(headersInput, enabledFieldsInput, columnMappingInput) {
    const headers = Array.isArray(headersInput) ? headersInput : [];
    const enabledFields = normalizeEnabledFields(enabledFieldsInput);
    const savedMapping = normalizeColumnMapping(columnMappingInput);
    const columnMapping = {};
    const columnIndexes = {};
    const unmappedFields = [];
    const staleMappedFields = [];

    enabledFields.forEach(field => {
      const definition = FIELD_DEFINITIONS[field];
      const savedHeader = savedMapping[field];

      if (savedHeader) {
        const savedIndex = findHeaderIndex(headers, savedHeader);

        if (savedIndex >= 0) {
          columnMapping[field] = headers[savedIndex];
          columnIndexes[field] = savedIndex + 1;
        } else {
          staleMappedFields.push(field);
        }

        return;
      }

      const autoIndex = findHeaderIndexByAliases(headers, definition.aliases);

      if (autoIndex >= 0) {
        columnMapping[field] = headers[autoIndex];
        columnIndexes[field] = autoIndex + 1;
      } else {
        unmappedFields.push(field);
      }
    });

    const fieldByColumn = new Map();
    const collisions = [];

    enabledFields.forEach(field => {
      const columnIndex = columnIndexes[field];

      if (!columnIndex) {
        return;
      }

      if (fieldByColumn.has(columnIndex)) {
        collisions.push({
          columnIndex,
          fields: [fieldByColumn.get(columnIndex), field]
        });
        return;
      }

      fieldByColumn.set(columnIndex, field);
    });

    return {
      enabledFields,
      savedMapping,
      columnMapping,
      columnIndexes,
      unmappedFields,
      staleMappedFields,
      collisions
    };
  }

  function labelsForFields(fields) {
    return (fields || [])
      .map(field => FIELD_DEFINITIONS[field]?.label || field)
      .filter(Boolean);
  }

  root.FieldConfig = {
    FIELD_ORDER,
    FIELD_DEFINITIONS,
    DEFAULT_ENABLED_FIELDS,
    normalizeHeader,
    normalizeEnabledFields,
    normalizeColumnMapping,
    getDefinition,
    getDefinitionsForUi,
    findHeaderIndex,
    findHeaderIndexByAliases,
    resolveColumnMapping,
    labelsForFields
  };
})();
