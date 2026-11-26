(() => {
  const registry = window.ProductToSheetsScrapers;
  const {
    findMissingFields,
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
    variantLabelPattern: /^(Actual Color|Pack Size|Size|Color|Flavor|Scent|Style|Count|Quantity|Configuration|Capacity|Pattern|Finish|Number of Pieces)\s*:?\s*(.*)$/i,
    requiredFields: ["title", "link", "currentPrice", "variants", "image", "stock"]
  };

  function extractItemIdFromUrl(value) {
    const match = String(value || "").match(WALMART_CONFIG.productPathPattern);

    return match?.[1] || "";
  }

  function getCanonicalHref() {
    return document.querySelector('link[rel="canonical"]')?.href || "";
  }

  function getProductLink() {
    const currentUrl = new URL(window.location.href);
    const currentItemId = extractItemIdFromUrl(currentUrl.href);
    const candidates = [getCanonicalHref(), currentUrl.href];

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

  function hasProductSignals(value) {
    return Boolean(
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value.priceInfo || value.imageInfo || value.variantCriteria || value.name)
    );
  }

  function hasExactItemId(value, itemId) {
    if (!hasProductSignals(value) || !itemId) {
      return false;
    }

    // usItemId is Walmart's exact variant/item identifier. Do not use
    // primaryUsItemId here because it may identify the parent/primary variant.
    if (value.usItemId !== null && value.usItemId !== undefined && value.usItemId !== "") {
      return String(value.usItemId) === String(itemId);
    }

    // Legacy fallback only when usItemId is absent.
    return Boolean(
      value.itemId !== null &&
      value.itemId !== undefined &&
      value.itemId !== "" &&
      String(value.itemId) === String(itemId)
    );
  }

  function getExactVariantMapProduct(owner, itemId) {
    const variantsMap = owner?.variantsMap;

    if (!variantsMap || typeof variantsMap !== "object") {
      return null;
    }

    for (const candidate of Object.values(variantsMap)) {
      if (hasExactItemId(candidate, itemId)) {
        return candidate;
      }
    }

    return null;
  }

  function findExactProductInObject(root, itemId) {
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

      if (hasExactItemId(value, itemId)) {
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

  function getNextDataProductContext(itemId) {
    const nextData = getNextData();
    const preferredProduct = getPreferredNextDataProduct(nextData);

    if (hasExactItemId(preferredProduct, itemId)) {
      return {
        product: preferredProduct,
        variantSource: preferredProduct
      };
    }

    // A parent/primary product can represent a different variant. If so,
    // resolve the exact current item from variantsMap instead of trusting
    // primaryUsItemId.
    const exactVariantProduct = getExactVariantMapProduct(preferredProduct, itemId);

    if (exactVariantProduct) {
      return {
        product: exactVariantProduct,
        variantSource: preferredProduct
      };
    }

    const exactProduct = findExactProductInObject(nextData, itemId);

    if (exactProduct) {
      return {
        product: exactProduct,
        variantSource: exactProduct
      };
    }

    return {
      product: {},
      variantSource: {}
    };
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

  function jsonLdMatchesItemId(product, itemId) {
    if (!product || !itemId) {
      return false;
    }

    if (product.productID && String(product.productID) === String(itemId)) {
      return true;
    }

    for (const value of [product.url, product["@id"]]) {
      if (!value) {
        continue;
      }

      const exactId = extractItemIdFromUrl(String(value));

      if (exactId && exactId === String(itemId)) {
        return true;
      }
    }

    return false;
  }

  function getJsonLdProduct(itemId) {
    if (!itemId) {
      return {};
    }

    return getJsonLdProducts().find(product => jsonLdMatchesItemId(product, itemId)) || {};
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

  function hasReductionSignal(priceInfo) {
    if (!priceInfo || typeof priceInfo !== "object") {
      return false;
    }

    const displayCodes = priceInfo.priceDisplayCodes || {};

    return Boolean(
      priceInfo.isPriceReduced === true ||
      priceInfo.priceReducedDisplay ||
      priceInfo.savingsAmount ||
      displayCodes.rollback ||
      displayCodes.reducedPrice ||
      displayCodes.clearance ||
      displayCodes.strikethrough
    );
  }

  function getStructuredRegularPrice(priceInfo, currentPrice) {
    if (!priceInfo || typeof priceInfo !== "object") {
      return "";
    }

    // Walmart normally exposes the crossed-out pre-discount price as wasPrice.
    const wasPrice = getPriceFromValue(priceInfo.wasPrice);

    if (wasPrice && isPriceHigher(wasPrice, currentPrice)) {
      return wasPrice;
    }

    if (!hasReductionSignal(priceInfo)) {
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

  function getOfferPrice(offers) {
    const offer = Array.isArray(offers) ? offers[0] : offers;

    if (!offer) {
      return "";
    }

    return getPriceFromValue(offer.price) || getPriceFromValue(offer.priceSpecification?.price);
  }

  function getHeroPriceElement() {
    return (
      document.querySelector('[data-seo-id="hero-price"][itemprop="price"]') ||
      document.querySelector('[data-seo-id="hero-price"]') ||
      null
    );
  }

  function getHeroPrice() {
    const element = getHeroPriceElement();

    if (!element) {
      return "";
    }

    return parsePriceText(
      cleanText(
        element.getAttribute?.("content") ||
        element.getAttribute?.("aria-label") ||
        element.textContent ||
        ""
      )
    );
  }

  function getMainPriceScope() {
    const heroPrice = getHeroPriceElement();

    if (heroPrice?.closest) {
      const priceSection = heroPrice.closest("section");

      if (priceSection) {
        return priceSection;
      }

      const buyBox =
        heroPrice.closest('[data-testid="buy-box-inner-container"]') ||
        heroPrice.closest('[data-testid="buy-box-container"]');

      if (buyBox) {
        return buyBox;
      }
    }

    return (
      document.querySelector('[data-testid="buy-box-inner-container"]') ||
      document.querySelector('[data-testid="buy-box-container"]') ||
      null
    );
  }

  function getScopedDomRegularPrice(currentPrice) {
    const scope = getMainPriceScope();

    if (!scope?.querySelectorAll) {
      return "";
    }

    const selectors = [
      '[data-automation-id="product-was-price"]',
      '[data-testid="product-was-price"]',
      '[data-testid*="was-price" i]',
      "s",
      "del"
    ];

    for (const selector of selectors) {
      const elements = Array.from(scope.querySelectorAll(selector));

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

  function getPriceInfo(product, jsonLdProduct) {
    const priceInfo = product?.priceInfo;
    const exactCurrentPrice = getPriceFromValue(priceInfo?.currentPrice);

    if (exactCurrentPrice) {
      let originalPrice = getStructuredRegularPrice(priceInfo, exactCurrentPrice);

      if (!originalPrice && hasReductionSignal(priceInfo)) {
        // Rare fallback: exact product signals a reduction but omits the old
        // price. Only inspect the main price/buy-box scope, never the whole page.
        originalPrice = getScopedDomRegularPrice(exactCurrentPrice);
      }

      return {
        currentPrice: exactCurrentPrice,
        originalPrice: originalPrice || ""
      };
    }

    // JSON-LD is used only when it matched the exact Item ID.
    const jsonLdCurrentPrice = getOfferPrice(jsonLdProduct?.offers);

    if (jsonLdCurrentPrice) {
      const originalPrice = getScopedDomRegularPrice(jsonLdCurrentPrice);
      return {
        currentPrice: jsonLdCurrentPrice,
        originalPrice: originalPrice || ""
      };
    }

    // Final fallback is Walmart's hero price in the main buy box.
    const heroPrice = getHeroPrice();

    if (!heroPrice) {
      return { currentPrice: "", originalPrice: "" };
    }

    const originalPrice = getScopedDomRegularPrice(heroPrice);
    return {
      currentPrice: heroPrice,
      originalPrice: originalPrice || ""
    };
  }



  function getBrandNameFromValue(value) {
    if (!value) {
      return "";
    }

    if (typeof value === "string") {
      return cleanText(value);
    }

    if (typeof value === "object") {
      return cleanText(value.name || value.brand || "");
    }

    return "";
  }

  function getBrand(product, jsonLdProduct) {
    return (
      getBrandNameFromValue(product?.brand) ||
      getBrandNameFromValue(jsonLdProduct?.brand) ||
      ""
    );
  }

  function normalizeRatingValue(value) {
    if (value === null || value === undefined || value === "") {
      return "";
    }

    const rating = Number(value);

    if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
      return "";
    }

    return String(rating);
  }

  function normalizeCountValue(value) {
    if (value === null || value === undefined || value === "") {
      return "";
    }

    const count = Number(String(value).replace(/,/g, ""));

    if (!Number.isFinite(count) || count < 0) {
      return "";
    }

    return String(Math.trunc(count));
  }

  function getRating(product, jsonLdProduct) {
    return (
      normalizeRatingValue(product?.averageRating) ||
      normalizeRatingValue(jsonLdProduct?.aggregateRating?.ratingValue) ||
      ""
    );
  }

  function getRatingCount(product, jsonLdProduct) {
    return (
      normalizeCountValue(product?.numberOfReviews) ||
      normalizeCountValue(jsonLdProduct?.aggregateRating?.reviewCount) ||
      normalizeCountValue(jsonLdProduct?.aggregateRating?.ratingCount) ||
      ""
    );
  }

  function getProductTitle(product, jsonLdProduct, variantSource) {
    const structuredTitle = cleanText(
      product?.name ||
      product?.productName ||
      variantSource?.name ||
      variantSource?.productName ||
      jsonLdProduct?.name ||
      ""
    );

    if (structuredTitle) {
      return structuredTitle;
    }

    return cleanText(
      document.querySelector("h1")?.textContent ||
      document.querySelector('[itemprop="name"]')?.textContent ||
      ""
    );
  }

  function normalizeAvailability(value) {
    const text = cleanText(value || "");

    if (!text) return "";

    const token = text.split(/[\/#]/).filter(Boolean).pop() || text;
    const normalized = token.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");

    if (/^(?:in stock|available)$/i.test(normalized)) return "In Stock";
    if (/^(?:out of stock|unavailable)$/i.test(normalized)) return "Out of Stock";
    if (/^low stock$/i.test(normalized)) return "Low Stock";

    return cleanText(normalized);
  }

  function getStock(product, jsonLdProduct) {
    const exactDisplay = normalizeAvailability(product?.availabilityStatusV2?.display);

    if (exactDisplay) {
      return exactDisplay;
    }

    const exactStatus =
      product?.availabilityStatus ||
      product?.itemPageAvailabilityStatus ||
      product?.availabilityStatusV2?.value;
    const normalizedExact = normalizeAvailability(exactStatus);

    if (normalizedExact) {
      return normalizedExact;
    }

    const offers = Array.isArray(jsonLdProduct?.offers)
      ? jsonLdProduct.offers
      : [jsonLdProduct?.offers];

    for (const offer of offers) {
      const normalized = normalizeAvailability(offer?.availability);

      if (normalized) {
        return normalized;
      }
    }

    return "";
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

  function getProductImage(product, jsonLdProduct, itemId) {
    const structuredImage =
      getFirstImageUrl(product?.imageInfo?.allImages) ||
      getFirstImageUrl(product?.imageInfo?.thumbnailUrl);

    if (structuredImage) {
      return structuredImage;
    }

    const jsonLdImage = getFirstImageUrl(jsonLdProduct?.image);

    if (jsonLdImage) {
      return jsonLdImage;
    }

    // og:image belongs to the canonical product page. Only trust it when the
    // canonical URL still resolves to the Item ID currently being scraped.
    const canonicalItemId = extractItemIdFromUrl(getCanonicalHref());
    const ogImage = document.querySelector('meta[property="og:image"]')?.content;

    if (canonicalItemId === String(itemId) && isValidImageUrl(ogImage)) {
      return ogImage;
    }

    const heroImage =
      document.querySelector('[data-testid="hero-image"][data-seo-id="hero-image"]') ||
      document.querySelector('#hero-image-zoom-0') ||
      document.querySelector('#hero-image-default-0');
    const heroImageUrl =
      heroImage?.currentSrc ||
      heroImage?.src ||
      heroImage?.getAttribute?.("data-src") ||
      "";

    return isValidImageUrl(heroImageUrl) ? heroImageUrl : "";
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
          const escapedId = typeof CSS !== "undefined" && CSS.escape
            ? CSS.escape(id)
            : id.replace(/(["\\])/g, "\\$1");
          const label = document.querySelector(`label[for="${escapedId}"]`);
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

  function getVariantDomRoots() {
    const roots = [];

    for (const selector of [
      '[data-testid="variantGroup"]',
      '#item-page-variant-group-bg-div'
    ]) {
      const root = document.querySelector(selector);

      if (root && !roots.includes(root)) {
        roots.push(root);
      }
    }

    return roots;
  }

  function getVariantsFromDom() {
    const variants = [];
    const seenLabels = new Set();

    for (const root of getVariantDomRoots()) {
      const elements = Array.from(
        root.querySelectorAll("legend, h2, h3, h4, p, span, div")
      );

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
    }

    return variants;
  }

  function getVariants(product, variantSource, jsonLdProduct, itemId) {
    const variants = [
      ...getVariantsFromNextData(variantSource, itemId),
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
        error: "Could not identify a Walmart product detail page. Open a valid /ip/.../<itemId> product URL and try again."
      };
    }

    const productContext = getNextDataProductContext(itemId);
    const product = productContext.product;
    const jsonLdProduct = getJsonLdProduct(itemId);
    const priceInfo = getPriceInfo(product, jsonLdProduct);
    const data = {
      title: getProductTitle(product, jsonLdProduct, productContext.variantSource),
      productId: itemId,
      brand: getBrand(product, jsonLdProduct),
      link: getProductLink(),
      currentPrice: priceInfo.currentPrice,
      originalPrice: priceInfo.originalPrice,
      variants: getVariants(product, productContext.variantSource, jsonLdProduct, itemId),
      image: getProductImage(product, jsonLdProduct, itemId),
      stock: getStock(product, jsonLdProduct),
      rating: getRating(product, jsonLdProduct),
      ratingCount: getRatingCount(product, jsonLdProduct),
      boughtPastMonth: ""
    };

    if (!data.link) {
      return {
        ok: false,
        error: "Could not retrieve the Walmart product link. Reload the product page and try again."
      };
    }

    return {
      ok: true,
      data,
      missingFields: findMissingFields(data, config.requiredFields)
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
