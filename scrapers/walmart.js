(() => {
  const registry = window.ProductToSheetsScrapers;
  const {
    buildWarnings,
    cleanText,
    formatPriceForSheets,
    getNodeText,
    isValidImageUrl,
    parsePriceText
  } = registry.shared;

  const WALMART_CONFIG = {
    name: "Walmart",
    hostPattern: /(^|\.)walmart\.com$/i,
    productPathPattern: /\/ip\/(?:[^/?#]+\/)?(\d+)(?:[/?#]|$)/i,
    brandStorePattern: /^Visit\s+the\s+(.+?)\s+Store$/i,
    variantLabelPattern: /^(Pack Size|Size|Color|Flavor|Scent|Style|Count|Quantity|Configuration|Capacity|Pattern|Finish|Number of Pieces)\s*:?\s*(.*)$/i,
    requiredFields: [
      ["link", "Product Link"],
      ["brand", "Trademark"],
      ["price", "Cost"],
      ["variants", "Variation"],
      ["image", "Product Image"]
    ]
  };

  function extractItemIdFromUrl(value) {
    const match = String(value || "").match(WALMART_CONFIG.productPathPattern);

    return match?.[1] || "";
  }

  function getProductLink() {
    const currentUrl = new URL(window.location.href);
    const currentItemId = extractItemIdFromUrl(currentUrl.href);
    const canonicalHref = document.querySelector('link[rel="canonical"]')?.href || "";
    const candidates = [canonicalHref, currentUrl.href];

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }

      try {
        const url = new URL(candidate, currentUrl.origin);
        const itemId = extractItemIdFromUrl(url.href);

        if (!itemId || (currentItemId && itemId !== currentItemId)) {
          continue;
        }

        url.protocol = "https:";
        url.hostname = "www.walmart.com";
        url.port = "";
        url.search = "";
        url.hash = "";

        return url.href;
      } catch (error) {
        // Try the next candidate.
      }
    }

    return currentItemId ? `https://www.walmart.com/ip/${currentItemId}` : "";
  }

  function parseJsonScript(selector) {
    const script = document.querySelector(selector);
    const text = script?.textContent?.trim();

    if (!text) {
      return null;
    }

    try {
      return JSON.parse(text);
    } catch (error) {
      return null;
    }
  }

  function getNextData() {
    return parseJsonScript("#__NEXT_DATA__");
  }

  function getPreferredNextDataProduct(nextData) {
    return nextData?.props?.pageProps?.initialData?.data?.product || null;
  }

  function isProductCandidate(value, itemId) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }

    const ids = [
      value.usItemId,
      value.primaryUsItemId,
      value.itemId
    ]
      .filter(Boolean)
      .map(id => String(id));

    return Boolean(
      ids.includes(String(itemId || "")) &&
      (value.priceInfo || value.imageInfo || value.name || value.brand)
    );
  }

  function findProductInObject(root, itemId) {
    if (!root || !itemId) {
      return null;
    }

    const stack = [root];
    const visited = new Set();
    let inspected = 0;
    const maxObjectsToInspect = 50000;

    while (stack.length > 0 && inspected < maxObjectsToInspect) {
      const value = stack.pop();

      if (!value || typeof value !== "object" || visited.has(value)) {
        continue;
      }

      visited.add(value);
      inspected += 1;

      if (isProductCandidate(value, itemId)) {
        return value;
      }

      if (Array.isArray(value)) {
        for (let index = value.length - 1; index >= 0; index -= 1) {
          const child = value[index];

          if (child && typeof child === "object") {
            stack.push(child);
          }
        }
        continue;
      }

      const keys = Object.keys(value);

      for (let index = keys.length - 1; index >= 0; index -= 1) {
        const child = value[keys[index]];

        if (child && typeof child === "object") {
          stack.push(child);
        }
      }
    }

    return null;
  }

  function getNextDataProduct(itemId) {
    const nextData = getNextData();
    const preferredProduct = getPreferredNextDataProduct(nextData);

    if (
      preferredProduct &&
      (!itemId || isProductCandidate(preferredProduct, itemId) || !(
        preferredProduct.usItemId ||
        preferredProduct.primaryUsItemId ||
        preferredProduct.itemId
      ))
    ) {
      return preferredProduct;
    }

    return findProductInObject(nextData, itemId) || preferredProduct || {};
  }

  function collectJsonLdProducts(value, products) {
    if (!value) {
      return;
    }

    if (Array.isArray(value)) {
      value.forEach(item => collectJsonLdProducts(item, products));
      return;
    }

    if (typeof value !== "object") {
      return;
    }

    const type = value["@type"];
    const types = Array.isArray(type) ? type : [type];

    if (types.some(item => String(item || "").toLowerCase() === "product")) {
      products.push(value);
    }

    collectJsonLdProducts(value["@graph"], products);
  }

  function getJsonLdProducts() {
    const products = [];
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));

    scripts.forEach(script => {
      const text = script.textContent?.trim();

      if (!text) {
        return;
      }

      try {
        collectJsonLdProducts(JSON.parse(text), products);
      } catch (error) {
        // Ignore malformed JSON-LD blocks.
      }
    });

    return products;
  }

  function getJsonLdProduct(itemId) {
    const products = getJsonLdProducts();

    if (!itemId) {
      return products[0] || {};
    }

    return products.find(product => {
      const values = [
        product.productID,
        product.url,
        product["@id"]
      ].filter(Boolean);

      return values.some(value => String(value).includes(itemId));
    }) || products[0] || {};
  }

  function normalizeBrandValue(value) {
    if (typeof value === "string") {
      return cleanText(value);
    }

    if (value?.name) {
      return cleanText(value.name);
    }

    return "";
  }

  function getBrand(product, jsonLdProduct) {
    const structuredBrand =
      normalizeBrandValue(product?.brand) ||
      normalizeBrandValue(jsonLdProduct?.brand);

    if (structuredBrand) {
      return structuredBrand;
    }

    const links = Array.from(document.querySelectorAll("a"));

    for (const link of links) {
      const text = getNodeText(link);
      const match = text.match(WALMART_CONFIG.brandStorePattern);

      if (match?.[1]) {
        return cleanText(match[1]);
      }
    }

    return getBrandFromSpecifications();
  }

  function getBrandFromSpecifications() {
    const candidates = Array.from(
      document.querySelectorAll("main li, main tr, main dl, main div")
    );

    for (const element of candidates) {
      const text = getNodeText(element);

      if (!text || text.length > 160 || !/^Brand\b/i.test(text)) {
        continue;
      }

      const match = text.match(/^Brand\s*:?\s*(.+)$/i);

      if (match?.[1] && !/^Brand$/i.test(match[1])) {
        return cleanText(match[1]);
      }
    }

    return "";
  }

  function getPriceFromNumber(value) {
    const price = Number(value);

    return Number.isFinite(price) && price >= 0
      ? formatPriceForSheets(price)
      : "";
  }

  function getPriceFromValue(value) {
    if (value === null || value === undefined) {
      return "";
    }

    if (typeof value === "number") {
      return getPriceFromNumber(value);
    }

    if (typeof value === "string") {
      return parsePriceText(value);
    }

    if (typeof value === "object") {
      return (
        getPriceFromNumber(value.price) ||
        parsePriceText(value.priceString) ||
        parsePriceText(value.priceDisplay)
      );
    }

    return "";
  }

  function isPriceHigher(candidate, current) {
    const candidateNumber = Number(candidate);
    const currentNumber = Number(current);

    if (!Number.isFinite(candidateNumber) || candidateNumber <= 0) {
      return false;
    }

    if (!Number.isFinite(currentNumber) || currentNumber <= 0) {
      return true;
    }

    return candidateNumber > currentNumber + 0.009;
  }

  function getStructuredRegularPrice(priceInfo, currentPrice) {
    if (!priceInfo || typeof priceInfo !== "object") {
      return "";
    }

    // Walmart normally exposes the crossed-out pre-discount price as wasPrice.
    // listPrice/comparisonPrice are only fallbacks when Walmart also signals a reduction.
    const wasPrice = getPriceFromValue(priceInfo.wasPrice);

    if (wasPrice && isPriceHigher(wasPrice, currentPrice)) {
      return wasPrice;
    }

    const displayCodes = priceInfo.priceDisplayCodes || {};
    const hasReductionSignal = Boolean(
      priceInfo.isPriceReduced === true ||
      priceInfo.priceReducedDisplay ||
      priceInfo.savingsAmount ||
      displayCodes.rollback ||
      displayCodes.reducedPrice ||
      displayCodes.clearance ||
      displayCodes.strikethrough
    );

    if (!hasReductionSignal) {
      return "";
    }

    for (const value of [priceInfo.listPrice, priceInfo.comparisonPrice]) {
      const regularPrice = getPriceFromValue(value);

      if (regularPrice && isPriceHigher(regularPrice, currentPrice)) {
        return regularPrice;
      }
    }

    return "";
  }

  function getDomRegularPrice(currentPrice) {
    const selectors = [
      '[data-automation-id="product-was-price"]',
      '[data-testid="product-was-price"]',
      '[data-testid*="was-price" i]',
      '[data-automation-id="product-price"] s',
      '[data-automation-id="product-price"] del',
      '[data-testid="product-price"] s',
      '[data-testid="product-price"] del'
    ];

    for (const selector of selectors) {
      const elements = Array.from(document.querySelectorAll(selector));

      for (const element of elements) {
        const text = cleanText(
          element.getAttribute?.("aria-label") ||
          element.getAttribute?.("content") ||
          element.textContent ||
          ""
        );
        const regularPrice = parsePriceText(text);

        if (regularPrice && isPriceHigher(regularPrice, currentPrice)) {
          return regularPrice;
        }
      }
    }

    return "";
  }

  function getOfferPrice(offers) {
    const offer = Array.isArray(offers) ? offers[0] : offers;

    if (!offer) {
      return "";
    }

    return getPriceFromValue(offer.price) || getPriceFromValue(offer.priceSpecification?.price);
  }

  function getCurrentPrice(product, jsonLdProduct) {
    const structuredPrice =
      getPriceFromValue(product?.priceInfo?.currentPrice) ||
      getOfferPrice(jsonLdProduct?.offers);

    if (structuredPrice) {
      return structuredPrice;
    }

    const priceMeta = document.querySelector(
      'meta[itemprop="price"], meta[property="product:price:amount"]'
    );
    const metaPrice = getPriceFromValue(priceMeta?.content);

    if (metaPrice) {
      return metaPrice;
    }

    const currentPriceElements = Array.from(
      document.querySelectorAll(
        '[aria-label*="current price" i], [data-automation-id="product-price"], [data-testid="product-price"], [itemprop="price"]'
      )
    );

    for (const element of currentPriceElements) {
      const text = cleanText(
        element.getAttribute?.("aria-label") ||
        element.getAttribute?.("content") ||
        element.textContent ||
        ""
      );

      if (!text) {
        continue;
      }

      const currentPriceMatch = text.match(
        /(?:Current\s+price(?:\s+is)?|Now)(?:\s+[A-Z]{3})?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i
      );
      const price = currentPriceMatch?.[1]
        ? parsePriceText(currentPriceMatch[1])
        : parsePriceText(text);

      if (price) {
        return price;
      }
    }

    const mainText = cleanText(document.querySelector("main")?.textContent || "");
    const mainMatch = mainText.match(
      /(?:Current\s+price(?:\s+is)?|Now)(?:\s+[A-Z]{3})?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i
    );

    return mainMatch?.[1] ? parsePriceText(mainMatch[1]) : "";
  }

  function getPrice(product, jsonLdProduct) {
    const currentPrice = getCurrentPrice(product, jsonLdProduct);
    const regularPrice =
      getStructuredRegularPrice(product?.priceInfo, currentPrice) ||
      getDomRegularPrice(currentPrice);

    return regularPrice || currentPrice;
  }

  function getFirstImageUrl(value) {
    if (!value) {
      return "";
    }

    if (typeof value === "string") {
      return isValidImageUrl(value) ? value : "";
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        const url = getFirstImageUrl(item);

        if (url) {
          return url;
        }
      }

      return "";
    }

    if (typeof value === "object") {
      const direct = value.url || value.contentUrl || value.src;

      if (isValidImageUrl(direct)) {
        return direct;
      }
    }

    return "";
  }

  function getProductImage(product, jsonLdProduct) {
    const allImages = product?.imageInfo?.allImages;
    const structuredImage =
      getFirstImageUrl(allImages) ||
      getFirstImageUrl(product?.imageInfo?.thumbnailUrl) ||
      getFirstImageUrl(jsonLdProduct?.image);

    if (structuredImage) {
      return structuredImage;
    }

    const ogImage = document.querySelector('meta[property="og:image"]')?.content;

    if (isValidImageUrl(ogImage)) {
      return ogImage;
    }

    const productName = cleanText(
      product?.name ||
      jsonLdProduct?.name ||
      document.querySelector("h1")?.textContent ||
      ""
    ).toLowerCase();
    const images = Array.from(document.querySelectorAll("main img"));

    for (const image of images) {
      const src = image.currentSrc || image.src || image.getAttribute("data-src") || "";
      const alt = cleanText(image.alt || image.getAttribute("aria-label") || "").toLowerCase();

      if (
        isValidImageUrl(src) &&
        (
          /hero image|main image/i.test(alt) ||
          (productName && alt && (alt.includes(productName) || productName.includes(alt)))
        )
      ) {
        return src;
      }
    }

    return "";
  }

  function getSelectedVariantValue(criterion, itemId) {
    const direct =
      criterion?.selectedValue ||
      criterion?.selectedVariant ||
      criterion?.selectedOption;

    if (typeof direct === "string" && cleanText(direct)) {
      return cleanText(direct);
    }

    if (direct?.name) {
      return cleanText(direct.name);
    }

    const variantList = Array.isArray(criterion?.variantList)
      ? criterion.variantList
      : [];

    const selected = variantList.find(variant => {
      if (variant?.selected === true || variant?.isSelected === true) {
        return true;
      }

      const selectedProductId =
        variant?.selectedProduct?.usItemId ||
        variant?.selectedProduct?.primaryUsItemId ||
        variant?.selectedProduct?.itemId;

      return Boolean(itemId && selectedProductId && String(selectedProductId) === String(itemId));
    });

    return cleanText(selected?.name || selected?.displayName || "");
  }

  function normalizeVariantLabel(value) {
    return cleanText(value)
      .replace(/_/g, " ")
      .replace(/\b\w/g, character => character.toUpperCase());
  }

  function getVariantsFromNextData(product, itemId) {
    const criteria = Array.isArray(product?.variantCriteria)
      ? product.variantCriteria
      : [];
    const variants = [];

    criteria.forEach(criterion => {
      const label = normalizeVariantLabel(
        criterion?.displayName || criterion?.name || criterion?.id || ""
      );
      const value = getSelectedVariantValue(criterion, itemId);

      if (label && value) {
        variants.push(`${label}: ${value}`);
      }
    });

    return variants;
  }

  function getVariantsFromStructuredProduct(product, jsonLdProduct) {
    const candidates = [
      ["Size", product?.size || jsonLdProduct?.size],
      ["Color", product?.color || jsonLdProduct?.color]
    ];

    return candidates
      .filter(([, value]) => cleanText(value || ""))
      .map(([label, value]) => `${label}: ${cleanText(value)}`);
  }

  function getSelectedControlText(container) {
    if (!container) {
      return "";
    }

    const selected = container.querySelector(
      '[aria-checked="true"], [aria-selected="true"], button[aria-pressed="true"], input:checked'
    );

    if (!selected) {
      return "";
    }

    if (selected.matches?.("input")) {
      const id = selected.id;

      if (id) {
        try {
          const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
          const labelText = getNodeText(label);

          if (labelText) {
            return labelText;
          }
        } catch (error) {
          // Continue with parent/attribute fallbacks.
        }
      }
    }

    return cleanText(
      selected.getAttribute?.("aria-label") ||
      selected.textContent ||
      selected.parentElement?.textContent ||
      ""
    );
  }

  function getVariantsFromDom() {
    const main = document.querySelector("main") || document;
    const elements = Array.from(
      main.querySelectorAll("legend, h2, h3, h4, p, span, div")
    );
    const variants = [];
    const seenLabels = new Set();

    for (const element of elements) {
      const text = getNodeText(element);

      if (!text || text.length > 100) {
        continue;
      }

      const match = text.match(WALMART_CONFIG.variantLabelPattern);

      if (!match?.[1]) {
        continue;
      }

      const label = cleanText(match[1]);
      const labelKey = label.toLowerCase();

      if (seenLabels.has(labelKey)) {
        continue;
      }

      let value = cleanText(match[2] || "");

      if (!value) {
        let container = element.parentElement;

        for (let depth = 0; container && depth < 4 && !value; depth += 1) {
          value = getSelectedControlText(container);
          container = container.parentElement;
        }
      }

      value = value
        .replace(/^:\s*/, "")
        .replace(/\s+\$\d[\d,.]*(?:\s+\d+(?:\.\d+)?\s*¢\/\w+)?$/i, "")
        .trim();

      if (value && value.toLowerCase() !== labelKey) {
        variants.push(`${label}: ${value}`);
        seenLabels.add(labelKey);
      }
    }

    return variants;
  }

  function getVariants(product, jsonLdProduct, itemId) {
    const variants = [
      ...getVariantsFromNextData(product, itemId),
      ...getVariantsFromStructuredProduct(product, jsonLdProduct)
    ];

    if (variants.length === 0) {
      variants.push(...getVariantsFromDom());
    }

    return Array.from(new Set(variants)).join("\n");
  }

  function scrapeWalmartProduct(config) {
    const itemId = extractItemIdFromUrl(window.location.href);

    if (!itemId) {
      return {
        ok: false,
        error: "Không nhận diện được trang chi tiết sản phẩm Walmart. Hãy mở đúng URL /ip/.../<itemId> rồi thử lại."
      };
    }

    const product = getNextDataProduct(itemId);
    const jsonLdProduct = getJsonLdProduct(itemId);
    const data = {
      source: config.name,
      link: getProductLink(),
      brand: getBrand(product, jsonLdProduct),
      price: getPrice(product, jsonLdProduct),
      variants: getVariants(product, jsonLdProduct, itemId),
      image: getProductImage(product, jsonLdProduct)
    };

    if (!data.link) {
      return {
        ok: false,
        error: "Không lấy được Product Link Walmart. Hãy reload trang sản phẩm rồi thử lại."
      };
    }

    return {
      ok: true,
      data,
      warnings: buildWarnings(data, config.requiredFields)
    };
  }

  registry.registerScraper({
    id: "walmart",
    name: WALMART_CONFIG.name,
    matches: location =>
      WALMART_CONFIG.hostPattern.test(location.hostname) &&
      WALMART_CONFIG.productPathPattern.test(location.pathname),
    scrape: () => scrapeWalmartProduct(WALMART_CONFIG)
  });
})();
