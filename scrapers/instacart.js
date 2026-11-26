(() => {
  const registry = window.ProductToSheetsScrapers;
  const {
    findMissingFields,
    cleanText,
    formatPriceForSheets,
    isValidImageUrl,
    parsePriceText
  } = registry.shared;

  const INSTACART_CONFIG = {
    name: "Instacart",
    hostPattern: /(^|\.)instacart\.com$/i,
    productPathPattern: /\/products\/(\d+)(?:-|\/|$)/i,
    requiredFields: ["title", "link", "currentPrice", "variants", "image", "stock"]
  };

  function getJsonLdProducts() {
    const products = [];
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));

    scripts.forEach(script => {
      try {
        const data = JSON.parse(script.textContent.trim());
        collectProducts(data, products);
      } catch (error) {
        // Ignore invalid structured data blocks.
      }
    });

    return products;
  }

  function collectProducts(value, products) {
    if (!value) {
      return;
    }

    if (Array.isArray(value)) {
      value.forEach(item => collectProducts(item, products));
      return;
    }

    if (typeof value !== "object") {
      return;
    }

    const type = value["@type"];
    const types = Array.isArray(type) ? type : [type];

    if (types.some(item => String(item).toLowerCase() === "product")) {
      products.push(value);
    }

    collectProducts(value["@graph"], products);
  }

  function extractProductIdFromUrl(url = window.location.href) {
    const match = url.match(INSTACART_CONFIG.productPathPattern);

    return match?.[1] || "";
  }

  function getProductLink() {
    const url = new URL(window.location.href);
    const productId = extractProductIdFromUrl(url.href);
    const canonical = document.querySelector('link[rel="canonical"]')?.href;
    const link = canonical ? new URL(canonical) : new URL(url.origin + url.pathname);

    if (productId && !extractProductIdFromUrl(link.href)) {
      link.pathname = `/products/${productId}`;
    }

    const retailerSlug = url.searchParams.get("retailerSlug");
    link.search = "";

    if (retailerSlug) {
      link.searchParams.set("retailerSlug", retailerSlug);
    }

    return link.href;
  }

  const INSTACART_IMAGE_PLACEHOLDER_PATTERNS = [
    /\/assets\/missing-item-/i,
    /\bmissing[-_ ]?item\b/i,
    /\bplaceholder\b/i,
    /\bno[-_ ]?image\b/i,
    /\bimage[-_ ]?not[-_ ]?available\b/i,
    /\bdefault[-_ ]?(?:product[-_ ]?)?image\b/i
  ];

  function normalizeInstacartImageUrl(value) {
    let url = String(value || "")
      .replace(/\\u002F/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/&amp;/gi, "&")
      .trim();

    if (url.startsWith("//")) {
      url = `https:${url}`;
    }

    return unwrapInstacartImageProxy(url);
  }

  function unwrapInstacartImageProxy(value) {
    const url = String(value || "").trim();

    if (!/^https?:\/\/(?:www\.)?instacart\.com\/image-server\//i.test(url)) {
      return url;
    }

    let decoded = url;

    try {
      decoded = decodeURIComponent(url);
    } catch (error) {
      // Keep the original URL when percent-decoding fails.
    }

    // Instacart image-server URLs can contain unresolved template dimensions
    // such as {width=}x{height=}. The original CDN image is embedded later in
    // the proxy path. Google Sheets IMAGE() cannot reliably load the templated
    // proxy, so store the direct CDN URL instead.
    const absoluteMatches = Array.from(decoded.matchAll(
      /https?:\/\/[^\s"'<>]+\.(?:jpe?g|png|webp)(?:\?[^\s"'<>]*)?/gi
    ));

    for (let index = absoluteMatches.length - 1; index >= 0; index--) {
      const candidate = absoluteMatches[index][0];

      if (!/^https?:\/\/(?:www\.)?instacart\.com\/image-server\//i.test(candidate)) {
        return candidate;
      }
    }

    try {
      const parsed = new URL(decoded);
      const segments = parsed.pathname.split("/").filter(Boolean);

      for (let index = 0; index < segments.length; index++) {
        const segment = segments[index];

        if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(segment)) {
          continue;
        }

        if (/(?:^|\.)instacart\.com$/i.test(segment)) {
          continue;
        }

        const path = segments.slice(index + 1).join("/");

        if (!/\.(?:jpe?g|png|webp)(?:$|\?)/i.test(path)) {
          continue;
        }

        return `https://${segment}/${path}`;
      }
    } catch (error) {
      // Fall through to the original proxy URL if parsing fails.
    }

    return url;
  }

  function isInstacartPlaceholderImage(url) {
    const normalized = normalizeInstacartImageUrl(url);

    return INSTACART_IMAGE_PLACEHOLDER_PATTERNS.some(pattern => pattern.test(normalized));
  }

  function isUsableInstacartImageUrl(url) {
    const normalized = normalizeInstacartImageUrl(url);

    if (!normalized || !/^https?:\/\//i.test(normalized) || isInstacartPlaceholderImage(normalized)) {
      return false;
    }

    // Keep the shared extension check, but also allow Instacart/CDN image URLs
    // that do not expose a file extension in the path.
    return isValidImageUrl(normalized) ||
      /(?:product-image|images?\/|image\/|cloudfront\.net|instacart)/i.test(normalized);
  }

  function scoreInstacartImageUrl(url) {
    const normalized = normalizeInstacartImageUrl(url);
    let score = 0;

    if (/product-image/i.test(normalized)) score += 80;
    if (/cloudfront\.net/i.test(normalized)) score += 15;
    if (/\.(?:jpe?g|png|webp)(?:\?|$)/i.test(normalized)) score += 10;
    if (/(?:^|\/)(?:images?|image)(?:\/|[-_])/i.test(normalized)) score += 20;
    if (/\/assets\//i.test(normalized)) score -= 40;
    if (/(?:logo|icon|sprite|avatar|badge)/i.test(normalized)) score -= 100;

    return score;
  }

  function getImageCandidatesFromProduct(product) {
    const image = product?.image;
    const rawImages = Array.isArray(image) ? image : [image];

    return rawImages
      .map(item => typeof item === "string" ? item : item?.url || item?.contentUrl || "")
      .map(normalizeInstacartImageUrl)
      .filter(isUsableInstacartImageUrl);
  }

  function getProductScopedImageCandidates(productId) {
    const html = getProductScopedImageText(
      decodeHtml(document.documentElement.innerHTML),
      productId
    )
      .replace(/\\u002F/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/&amp;/gi, "&");

    if (!html) {
      return [];
    }

    const candidates = [];
    const propertyPatterns = [
      /"(?:imageUrl|image_url|largeImageUrl|thumbnailUrl|productImageUrl|image)"\s*:\s*"(https?:\/\/[^"<>]+)"/gi,
      /(https?:\/\/[^"'<>\s]+(?:product-image|\.jpe?g|\.png|\.webp)[^"'<>\s]*)/gi
    ];

    for (const pattern of propertyPatterns) {
      let match;

      while ((match = pattern.exec(html)) !== null) {
        const candidate = normalizeInstacartImageUrl(match[1]);

        if (isUsableInstacartImageUrl(candidate)) {
          candidates.push(candidate);
        }
      }
    }

    return Array.from(new Set(candidates))
      .sort((a, b) => scoreInstacartImageUrl(b) - scoreInstacartImageUrl(a));
  }

  function getProductScopedImageText(html, productId) {
    if (!productId) {
      return "";
    }

    const escapedProductId = escapeRegExp(productId);
    const anchors = [
      new RegExp(`"itemId"\\s*:\\s*"items_\\d+-${escapedProductId}"`, "i"),
      new RegExp(`"id"\\s*:\\s*"items_\\d+-${escapedProductId}"`, "i"),
      new RegExp(`"product_id"\\s*:\\s*"${escapedProductId}"`, "i"),
      new RegExp(`"productId"\\s*:\\s*"${escapedProductId}"`, "i")
    ];
    const chunks = [];

    for (const anchor of anchors) {
      const match = anchor.exec(html);

      if (!match) {
        continue;
      }

      const start = Math.max(0, match.index - 8000);
      const end = Math.min(html.length, match.index + 24000);
      chunks.push(html.slice(start, end));
    }

    return chunks.join("\n");
  }

  function getDomImageCandidates(productName) {
    const selectors = [
      "main [data-testid*='product-image' i] img",
      "main [data-testid*='product-image' i]",
      "main [aria-label*='product image' i] img",
      "main img[src*='product-image']",
      "img[src*='product-image']",
      "main picture img",
      "picture img"
    ];
    const candidates = [];
    const normalizedName = cleanText(productName).toLowerCase();

    for (const selector of selectors) {
      const elements = Array.from(document.querySelectorAll(selector));

      for (const element of elements) {
        const alt = cleanText(element?.getAttribute?.("alt") || "").toLowerCase();
        const sources = [
          element?.currentSrc,
          element?.src,
          element?.getAttribute?.("data-src"),
          element?.getAttribute?.("data-lazy-src")
        ];
        const srcset = element?.getAttribute?.("srcset") || element?.getAttribute?.("data-srcset") || "";

        if (srcset) {
          srcset.split(",").forEach(part => {
            const url = cleanText(part).split(/\s+/)[0];
            if (url) {
              sources.push(url);
            }
          });
        }

        for (const source of sources) {
          const candidate = normalizeInstacartImageUrl(source);

          if (!isUsableInstacartImageUrl(candidate)) {
            continue;
          }

          let score = scoreInstacartImageUrl(candidate);

          if (/main/i.test(selector)) score += 20;
          if (normalizedName && alt && (alt.includes(normalizedName) || normalizedName.includes(alt))) score += 30;

          candidates.push({ url: candidate, score });
        }
      }
    }

    return candidates
      .sort((a, b) => b.score - a.score)
      .map(item => item.url)
      .filter((url, index, all) => all.indexOf(url) === index);
  }

  function getFirstProductImage(product, productId) {
    const productCandidates = getImageCandidatesFromProduct(product);

    if (productCandidates.length > 0) {
      return productCandidates[0];
    }

    // Prefer image URLs found close to the current product ID in Instacart's
    // embedded app state before using broad DOM fallbacks. This avoids taking
    // a related-product image when the page contains many product cards.
    const scopedCandidates = getProductScopedImageCandidates(productId);

    if (scopedCandidates.length > 0) {
      return scopedCandidates[0];
    }

    const domCandidates = getDomImageCandidates(product?.name || "");

    return domCandidates[0] || "";
  }

  function normalizePriceInfo(currentPrice, originalPrice) {
    const current = String(currentPrice || "");
    const original = String(originalPrice || "");
    const currentNumber = Number(current);
    const originalNumber = Number(original);
    const usableOriginal = original && (
      !Number.isFinite(currentNumber) ||
      currentNumber <= 0 ||
      (Number.isFinite(originalNumber) && originalNumber > currentNumber + 0.009)
    )
      ? original
      : "";

    return {
      currentPrice: current,
      originalPrice: usableOriginal
    };
  }

  function getPriceInfo(product, productId) {
    // Instacart's SSR document contains an exact item record in
    // #node-apollo-state. Prefer that source because it is tied to the
    // current Product ID and exposes both current and original prices.
    const exactApolloPrice = getExactApolloPriceInfo(productId);

    if (exactApolloPrice.currentPrice || exactApolloPrice.originalPrice) {
      return exactApolloPrice;
    }

    // Fallback only to the main PDP container. Do not search Add-to-cart
    // buttons or price selectors across the whole document because product
    // recommendations can contain unrelated prices.
    const mainProductPrice = getMainProductDomPriceInfo();

    if (mainProductPrice.currentPrice || mainProductPrice.originalPrice) {
      return mainProductPrice;
    }

    // Some Instacart revisions expose the same product record elsewhere in
    // the SSR document. Scope the raw text around the exact Product ID before
    // reading price strings.
    const html = decodeHtml(document.documentElement.innerHTML);
    const productPriceText = getProductScopedPriceText(html, productId);
    const scopedPrice = getPriceInfoFromText(productPriceText);

    if (scopedPrice.currentPrice || scopedPrice.originalPrice) {
      return scopedPrice;
    }

    // JSON-LD generally exposes only the current Offer price, so it is a
    // last-resort fallback after original-price-aware sources above.
    const offer = Array.isArray(product?.offers) ? product.offers[0] : product?.offers;
    const currentPrice = offer?.price ? parsePriceText(String(offer.price)) : "";

    return normalizePriceInfo(currentPrice, "");
  }


  function getNodeApolloState() {
    const script = document.querySelector("#node-apollo-state");
    const raw = String(script?.textContent || "").trim();

    if (!raw) {
      return null;
    }

    const candidates = [raw];

    try {
      candidates.unshift(decodeURIComponent(raw));
    } catch (error) {
      // Keep the raw candidate when URL decoding fails.
    }

    for (const candidate of candidates) {
      try {
        return JSON.parse(candidate);
      } catch (error) {
        // Try the next representation.
      }
    }

    return null;
  }

  function getExactApolloItem(productId) {
    const target = String(productId || "").trim();

    if (!target) {
      return null;
    }

    const state = getNodeApolloState();

    if (!state || typeof state !== "object") {
      return null;
    }

    // Current Instacart SSR state groups product records under `Items`, but
    // recurse inside that namespace so query-key/layout changes do not force
    // us back to a broad document price scan.
    const roots = state.Items ? [state.Items] : [state];

    for (const root of roots) {
      const match = findExactApolloItem(root, target, new Set());

      if (match) {
        return match;
      }
    }

    return null;
  }

  function findExactApolloItem(value, productId, seen) {
    if (!value || typeof value !== "object" || seen.has(value)) {
      return null;
    }

    seen.add(value);

    const exactProductId = String(value.productId || "").trim();
    const itemId = String(value.id || value.itemId || "").trim();
    const exactIdMatch = exactProductId === productId;
    const scopedItemIdMatch = !exactProductId && new RegExp(`-${escapeRegExp(productId)}$`).test(itemId);

    if ((exactIdMatch || scopedItemIdMatch) && value.price?.viewSection) {
      return value;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        const match = findExactApolloItem(item, productId, seen);

        if (match) {
          return match;
        }
      }

      return null;
    }

    for (const nested of Object.values(value)) {
      const match = findExactApolloItem(nested, productId, seen);

      if (match) {
        return match;
      }
    }

    return null;
  }

  function getExactApolloPriceInfo(productId) {
    const item = getExactApolloItem(productId);
    const viewSection = item?.price?.viewSection;

    if (!viewSection) {
      return normalizePriceInfo("", "");
    }

    // itemDetails is the PDP-specific representation. itemCard contains the
    // same price semantics on current Instacart builds and is a safe fallback
    // because it lives on this exact Product ID record.
    const sections = [viewSection.itemDetails, viewSection.itemCard].filter(Boolean);

    for (const section of sections) {
      const currentPrice = getCurrentPriceFromExactSection(section);
      const originalPrice = getOriginalPriceFromExactSection(section, currentPrice);
      const info = normalizePriceInfo(currentPrice, originalPrice);

      if (info.currentPrice || info.originalPrice) {
        return info;
      }
    }

    return normalizePriceInfo("", "");
  }


  function getCurrentPriceFromExactSection(section) {
    const values = [
      section?.priceScreenReaderString,
      section?.priceString
    ];

    for (const value of values) {
      const currentMatch = String(value || "").match(/Current\s+price\s*:\s*\$(\d[\d,]*(?:\.\d+)?)/i);

      if (currentMatch?.[1]) {
        return parsePriceText(currentMatch[1]);
      }

      const parsed = parsePriceText(value);

      if (parsed) {
        return parsed;
      }
    }

    return "";
  }

  function getOriginalPriceFromExactSection(section, currentPrice) {
    const labeledValues = [
      section?.fullPriceScreenReaderString,
      section?.priceAriaLabelString
    ];

    for (const value of labeledValues) {
      const price = getOriginalPrice(String(value || ""));

      if (price) {
        return price;
      }
    }

    const directValues = [
      section?.plainFullPriceString,
      section?.fullPriceString,
      getFormattedPriceText(section?.secondaryBottomStringFormatted)
    ];
    const currentNumber = Number(currentPrice);

    for (const value of directValues) {
      const candidate = parsePriceText(value);

      if (!candidate) {
        continue;
      }

      const candidateNumber = Number(candidate);

      // A full/regular price should not replace the current price when the
      // candidate is lower. Equal values are harmless on non-sale products.
      if (!Number.isFinite(currentNumber) || !Number.isFinite(candidateNumber) || candidateNumber >= currentNumber) {
        return candidate;
      }
    }

    return "";
  }

  function getFormattedPriceText(value) {
    const sections = Array.isArray(value?.sections) ? value.sections : [];

    return sections
      .map(section => cleanText(section?.content || section?.text || ""))
      .filter(Boolean)
      .join(" ");
  }

  function getMainProductDomPriceInfo() {
    const root = document.querySelector("#item_details");

    if (!root) {
      return normalizePriceInfo("", "");
    }

    return getPriceInfoFromText(cleanText(root.textContent || ""));
  }


  function getPriceInfoFromText(text) {
    if (!text || !/\$\s*\d/.test(text)) {
      return normalizePriceInfo("", "");
    }

    const currentMatch =
      text.match(/Current\s+price\s*:\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i) ||
      text.match(/\$\s*(\d[\d,]*(?:\.\d+)?)/);
    const currentPrice = currentMatch?.[1] ? parsePriceText(currentMatch[1]) : "";
    const originalPrice = getOriginalPrice(text);

    return normalizePriceInfo(currentPrice, originalPrice);
  }


  function getOriginalPrice(text) {
    const patterns = [
      /"plainFullPriceString"\s*:\s*"\$(\d[\d,]*(?:\.\d+)?)/i,
      /"fullPriceScreenReaderString"\s*:\s*"Original\s+Price:\s*\$(\d[\d,]*(?:\.\d+)?)/i,
      /"priceAriaLabelString"\s*:\s*"[^"]*Original\s+price:\s*\$(\d[\d,]*(?:\.\d+)?)/i,
      /Original\s+price\s*:\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i,
      /\breg\.\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i,
      /"fullPriceString"\s*:\s*"(?:reg\.\s*)?\$(\d[\d,]*(?:\.\d+)?)/i
    ];

    for (const pattern of patterns) {
      const match = String(text || "").match(pattern);

      if (match?.[1]) {
        return parsePriceText(match[1]);
      }
    }

    return "";
  }

  function getProductScopedPriceText(html, productId) {
    if (!productId) {
      return "";
    }

    const escapedProductId = escapeRegExp(productId);
    const anchors = [
      new RegExp(`"itemId"\\s*:\\s*"items_\\d+-${escapedProductId}"`, "i"),
      new RegExp(`"id"\\s*:\\s*"items_\\d+-${escapedProductId}"`, "i"),
      new RegExp(`"product_id"\\s*:\\s*"${escapedProductId}"`, "i"),
      new RegExp(`"productId"\\s*:\\s*"${escapedProductId}"`, "i")
    ];
    const chunks = [];

    for (const anchor of anchors) {
      const match = anchor.exec(html);

      if (!match) {
        continue;
      }

      const start = Math.max(0, match.index - 8000);
      const end = Math.min(html.length, match.index + 24000);
      chunks.push(html.slice(start, end));
    }

    // Never fall back to the whole document here. Related/recommended items
    // can expose other prices and are not valid evidence for this Product ID.
    return chunks.join("\n");
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

  function getBrand(product, productId) {
    const exactItem = getExactApolloItem(productId);
    const exactBrand = cleanText(exactItem?.brandName || "");

    if (exactBrand) {
      return exactBrand;
    }

    return getBrandNameFromValue(product?.brand);
  }

  function normalizeRatingValue(value) {
    if (value === null || value === undefined || value === "") {
      return "";
    }

    // Only accept a scalar value tied to the exact product record. Instacart's
    // supplied SSR sample exposes productRating=null, so do not infer ratings
    // from unrelated product cards or unknown nested shapes.
    if (typeof value !== "number" && typeof value !== "string") {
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

  function getMainProductDomRatingInfo() {
    const root = document.querySelector("#item_details");

    if (!root || typeof root.querySelector !== "function") {
      return { rating: "", ratingCount: "" };
    }

    // Instacart exposes the current PDP rating in a product-scoped block:
    //   data-testid="product-rating-label"
    //     product-rating-average -> 3.8
    //     product-rating-count   -> (44)
    // Scope the lookup to #item_details so ratings from recommendations or
    // other product cards are never used for the current Product ID.
    const label = root.querySelector('[data-testid="product-rating-label"]');

    if (!label || typeof label.querySelector !== "function") {
      return { rating: "", ratingCount: "" };
    }

    const ratingText = cleanText(
      label.querySelector('[data-testid="product-rating-average"]')?.textContent || ""
    );
    const countText = cleanText(
      label.querySelector('[data-testid="product-rating-count"]')?.textContent || ""
    );
    const countMatch = countText.match(/([\d][\d,]*)/);

    return {
      rating: normalizeRatingValue(ratingText),
      ratingCount: normalizeCountValue(countMatch?.[1] || "")
    };
  }

  function getRating(product, productId) {
    const exactItem = getExactApolloItem(productId);
    const exactRating = normalizeRatingValue(exactItem?.productRating);

    if (exactRating) {
      return exactRating;
    }

    const domRating = getMainProductDomRatingInfo().rating;

    if (domRating) {
      return domRating;
    }

    return normalizeRatingValue(product?.aggregateRating?.ratingValue);
  }

  function getRatingCount(product) {
    const domCount = getMainProductDomRatingInfo().ratingCount;

    if (domCount) {
      return domCount;
    }

    return (
      normalizeCountValue(product?.aggregateRating?.ratingCount) ||
      normalizeCountValue(product?.aggregateRating?.reviewCount) ||
      ""
    );
  }

  function getProductTitle(product, productId) {
    const exactItem = getExactApolloItem(productId);
    const exactTitle = cleanText(exactItem?.name || "");

    if (exactTitle) {
      return exactTitle;
    }

    const structuredTitle = cleanText(product?.name || "");

    if (structuredTitle) {
      return structuredTitle;
    }

    return cleanText(document.querySelector("#item_details h1")?.textContent || "");
  }

  function normalizeAvailability(value) {
    const text = cleanText(value || "");

    if (!text) return "";

    const token = text.split(/[\/#]/).filter(Boolean).pop() || text;
    const normalized = token.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");

    if (/^in stock$/i.test(normalized)) return "In Stock";
    if (/^out of stock$/i.test(normalized)) return "Out of Stock";

    return cleanText(normalized);
  }

  function getStock(product, productId) {
    const exactItem = getExactApolloItem(productId);
    const availability = exactItem?.availability;
    const label = cleanText(
      availability?.viewSection?.stockLevelLabelString ||
      availability?.viewSection?.replacementsStockLevelLabelString ||
      ""
    );

    if (label) {
      return label;
    }

    if (availability?.available === true) {
      return "In Stock";
    }

    if (availability?.available === false) {
      return "Out of Stock";
    }

    const offer = Array.isArray(product?.offers) ? product.offers[0] : product?.offers;
    return normalizeAvailability(offer?.availability);
  }

  function getVariants(product) {
    const variants = [];
    const size = cleanText(product?.size || "");
    const html = decodeHtml(document.documentElement.innerHTML);
    const variantDimensions = html.match(/"variantDimensionsString"\s*:\s*"([^"]+)"/i);

    if (size) {
      variants.push(`Size: ${size}`);
    }

    if (variantDimensions?.[1]) {
      variants.push(`Variant: ${cleanText(variantDimensions[1])}`);
    }

    return Array.from(new Set(variants)).join("\n");
  }

  function decodeHtml(value) {
    const text = String(value || "");

    try {
      return decodeURIComponent(text.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));
    } catch (error) {
      return text;
    }
  }

  function scrapeInstacartProduct(config) {
    const product = getJsonLdProducts()[0] || {};
    const link = getProductLink();
    const productId = extractProductIdFromUrl(link);
    const priceInfo = getPriceInfo(product, productId);
    const data = {
      title: getProductTitle(product, productId),
      productId,
      brand: getBrand(product, productId),
      link,
      currentPrice: priceInfo.currentPrice,
      originalPrice: priceInfo.originalPrice,
      variants: getVariants(product),
      image: getFirstProductImage(product, productId),
      stock: getStock(product, productId),
      rating: getRating(product, productId),
      ratingCount: getRatingCount(product),
      boughtPastMonth: ""
    };

    if (!data.link) {
      return {
        ok: false,
        error: "Could not identify an Instacart product detail page. Open the correct product page and try again."
      };
    }

    return {
      ok: true,
      data,
      missingFields: findMissingFields(data, config.requiredFields)
    };
  }

  registry.registerScraper({
    id: "instacart",
    name: INSTACART_CONFIG.name,
    matches: location =>
      INSTACART_CONFIG.hostPattern.test(location.hostname) &&
      INSTACART_CONFIG.productPathPattern.test(location.pathname),
    scrape: () => scrapeInstacartProduct(INSTACART_CONFIG)
  });
})();
