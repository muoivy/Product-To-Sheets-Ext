(() => {
  const registry = window.ProductToSheetsScrapers;
  const {
    buildWarnings,
    cleanText,
    formatPriceForSheets,
    getTextFromSelectors,
    isValidImageUrl,
    parsePriceText
  } = registry.shared;

  const INSTACART_CONFIG = {
    name: "Instacart",
    hostPattern: /(^|\.)instacart\.com$/i,
    productPathPattern: /\/products\/(\d+)(?:-|\/|$)/i,
    priceSelectors: [
      "[data-testid='product-price']",
      "[aria-label*='current price' i]",
      "[class*='Price']"
    ],
    imageSelectors: [
      "main img[src*='product-image']",
      "img[src*='product-image']",
      "picture img"
    ],
    requiredFields: [
      ["link", "Product Link"],
      ["brand", "Trademark"],
      ["price", "Cost"],
      ["variants", "Variants"],
      ["image", "Product Image"]
    ]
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

  function getBrand(product) {
    const brand = product?.brand;

    if (typeof brand === "string") {
      return cleanText(brand);
    }

    if (brand?.name) {
      return cleanText(brand.name);
    }

    const html = decodeHtml(document.documentElement.innerHTML);
    const match = html.match(/"brandName"\s*:\s*"([^"]+)"/i);

    return match?.[1] ? toDisplayName(match[1]) : "";
  }

  function getPrice(product, productId) {
    const purchaseCardPrice = getPriceFromPurchaseCard();

    if (purchaseCardPrice) {
      return purchaseCardPrice;
    }

    const html = decodeHtml(document.documentElement.innerHTML);
    const productPriceText = getProductScopedPriceText(html, productId);
    const originalPrice = getOriginalPrice(productPriceText);

    if (originalPrice) {
      return originalPrice;
    }

    const offer = Array.isArray(product?.offers) ? product.offers[0] : product?.offers;

    if (offer?.price) {
      const price = Number(String(offer.price).replace(/,/g, ""));

      if (Number.isFinite(price)) {
        return formatPriceForSheets(price);
      }
    }

    const appStatePrice = productPriceText.match(/"price"\s*:\s*"\$(\d[\d,]*(?:\.\d+)?)"/i) ||
      productPriceText.match(/"priceString"\s*:\s*"\$(\d[\d,]*(?:\.\d+)?)"/i);

    if (appStatePrice?.[1]) {
      return parsePriceText(appStatePrice[1]);
    }

    return parsePriceText(getTextFromSelectors(INSTACART_CONFIG.priceSelectors));
  }

  function getPriceFromPurchaseCard() {
    const addToCartElement = findAddToCartElement();

    if (!addToCartElement) {
      return "";
    }

    let node = addToCartElement.parentElement;

    for (let depth = 0; node && depth < 10; depth++) {
      const text = cleanText(node.textContent || "");
      const price = getPreferredPriceFromText(text);

      if (price) {
        return price;
      }

      node = node.parentElement;
    }

    return "";
  }

  function findAddToCartElement() {
    const candidates = Array.from(document.querySelectorAll("button, [role='button']"));

    return candidates.find(element => /add\s+to\s+cart/i.test(cleanText(element.textContent || ""))) || null;
  }

  function getPreferredPriceFromText(text) {
    if (!text || !/\$\d/.test(text)) {
      return "";
    }

    const originalPrice =
      text.match(/Original\s+price\s*:\s*\$(\d[\d,]*(?:\.\d+)?)/i) ||
      text.match(/\breg\.\s*\$(\d[\d,]*(?:\.\d+)?)/i);

    if (originalPrice?.[1]) {
      return parsePriceText(originalPrice[1]);
    }

    const currentPrice =
      text.match(/Current\s+price\s*:\s*\$(\d[\d,]*(?:\.\d+)?)/i) ||
      text.match(/\$(\d[\d,]*(?:\.\d+)?)/);

    return currentPrice?.[1] ? parsePriceText(currentPrice[1]) : "";
  }

  function getOriginalPrice(html) {
    const patterns = [
      /"plainFullPriceString"\s*:\s*"\$(\d[\d,]*(?:\.\d+)?)/i,
      /"fullPriceScreenReaderString"\s*:\s*"Original Price:\s*\$(\d[\d,]*(?:\.\d+)?)/i,
      /"priceAriaLabelString"\s*:\s*"[^"]*Original price:\s*\$(\d[\d,]*(?:\.\d+)?)/i,
      /Original price:\s*\$(\d[\d,]*(?:\.\d+)?)/i,
      /"fullPriceString"\s*:\s*"(?:reg\.\s*)?\$(\d[\d,]*(?:\.\d+)?)/i
    ];

    for (const pattern of patterns) {
      const match = html.match(pattern);

      if (match?.[1]) {
        return parsePriceText(match[1]);
      }
    }

    return "";
  }

  function getProductScopedPriceText(html, productId) {
    if (!productId) {
      return html;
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

    if (chunks.length === 0) {
      return html;
    }

    return chunks.join("\n");
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

  function toDisplayName(value) {
    return cleanText(value)
      .split(/\s+/)
      .map(part => part ? part.charAt(0).toUpperCase() + part.slice(1) : "")
      .join(" ");
  }

  function scrapeInstacartProduct(config) {
    const product = getJsonLdProducts()[0] || {};
    const link = getProductLink();
    const productId = extractProductIdFromUrl(link);
    const data = {
      source: config.name,
      link,
      brand: getBrand(product),
      price: getPrice(product, productId),
      variants: getVariants(product),
      image: getFirstProductImage(product, productId)
    };

    if (!data.link) {
      return {
        ok: false,
        error: "Không nhận diện được trang chi tiết sản phẩm Instacart. Hãy mở đúng trang sản phẩm rồi thử lại."
      };
    }

    return {
      ok: true,
      data,
      warnings: buildWarnings(data, config.requiredFields)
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
