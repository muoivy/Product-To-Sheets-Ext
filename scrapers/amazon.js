(() => {
  const registry = window.ProductToSheetsScrapers;
  const {
    findMissingFields,
    cleanText,
    escapeRegExp,
    getNodeHtmlOrText,
    getNodeText,
    isValidImageUrl,
    parsePriceText,
    queryAll,
    queryOne
  } = registry.shared;

  const AMAZON_CONFIG = {
    name: "Amazon",
    hostPattern: /(^|\.)amazon\./i,
    productUrlBase: "https://www.amazon.com/dp/",
    urlPatterns: [
      /\/dp\/([A-Z0-9]{10})/i,
      /\/gp\/product\/([A-Z0-9]{10})/i,
      /\/product\/([A-Z0-9]{10})/i
    ],
    price: {
      rootSelectors: [
        "#apex_desktop #corePriceDisplay_desktop_feature_div",
        "#corePriceDisplay_desktop_feature_div"
      ],
      referenceLabels: [
        "Typical Price",
        "List Price",
        "Was Price",
        "Bundle Was Price"
      ],
      referenceLabelSelectors: [
        ".a-size-small.aok-offscreen"
      ],
      currentPriceLabelSelector: "#apex-pricetopay-accessibility-label",
      currentPriceSelectors: [
        ".priceToPay",
        ".apexPriceToPay",
        ".a-price:not(.a-text-price)"
      ],
      pricePartSelectors: {
        hidden: ".a-offscreen, .aok-offscreen",
        symbol: ".a-price-symbol",
        whole: ".a-price-whole",
        fraction: ".a-price-fraction"
      }
    },
    variants: {
      rootSelector: "#twister-plus-inline-twister",
      fields: [
        {
          label: "Flavor Name",
          selector: "#inline-twister-expanded-dimension-text-flavor_name"
        },
        {
          label: "Size",
          selector: "#inline-twister-expanded-dimension-text-size_name"
        },
        {
          label: "Style",
          selector: "#inline-twister-expanded-dimension-text-style_name"
        }
      ]
    },
    salesTrend: {
      selector: "#social-proofing-faceout-title-tk_bought"
    },
    image: {
      selectors: [
        "#landingImage",
        "#imgTagWrapperId img",
        "#main-image-container img",
        "#imageBlock img",
        "#altImages img"
      ],
      dynamicImageAttribute: "data-a-dynamic-image",
      fallbackPattern: /https?:\/\/[^"']*m\.media-amazon\.com\/images\/I\/[^"']+\.(?:jpg|jpeg|png|webp)/i
    },
    requiredFields: ["title", "link", "currentPrice", "variants", "image", "stock"]
  };

  function extractProductCodeFromUrl(config, value) {
    const url = String(value || "");

    for (const pattern of config.urlPatterns) {
      const match = url.match(pattern);

      if (match?.[1]) {
        return match[1].toUpperCase();
      }
    }

    return "";
  }

  function getProductLink(config) {
    const canonical = document.querySelector('link[rel="canonical"]')?.href;
    const candidates = [canonical, window.location.href].filter(Boolean);

    for (const candidate of candidates) {
      const productCode = extractProductCodeFromUrl(config, candidate);

      if (productCode) {
        return config.productUrlBase + productCode;
      }
    }

    return "";
  }

  function getProductId(config) {
    const canonical = document.querySelector('link[rel="canonical"]')?.href;
    const candidates = [canonical, window.location.href].filter(Boolean);

    for (const candidate of candidates) {
      const productCode = extractProductCodeFromUrl(config, candidate);

      if (productCode) {
        return productCode;
      }
    }

    return "";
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

  function normalizeAmazonBylineBrand(value) {
    const text = cleanText(value);

    if (!text) {
      return "";
    }

    const patterns = [
      /^Visit the (.+?) Store$/i,
      /^Shop the (.+?) Store$/i,
      /^Brand\s*:\s*(.+)$/i,
      /^Visit (.+?) Store$/i
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);

      if (match?.[1]) {
        return cleanText(match[1]);
      }
    }

    return "";
  }

  function getBrand() {
    const jsonLdProduct = getAmazonJsonLdProduct();
    const structuredBrand = getBrandNameFromValue(jsonLdProduct?.brand);

    if (structuredBrand) {
      return structuredBrand;
    }

    return normalizeAmazonBylineBrand(
      document.querySelector("#bylineInfo")?.textContent || ""
    );
  }

  function normalizeRatingValue(value) {
    if (value === null || value === undefined || value === "") {
      return "";
    }

    const text = cleanText(value);
    const match = text.match(/(\d+(?:\.\d+)?)\s*(?:out of\s*5|\/\s*5)?/i);
    const rating = Number(match?.[1]);

    if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
      return "";
    }

    return String(rating);
  }

  function normalizeCountValue(value) {
    if (value === null || value === undefined || value === "") {
      return "";
    }

    if (typeof value === "number") {
      return Number.isFinite(value) && value >= 0 ? String(Math.trunc(value)) : "";
    }

    const match = cleanText(value).match(/(\d[\d,]*)/);

    if (!match?.[1]) {
      return "";
    }

    const count = Number(match[1].replace(/,/g, ""));
    return Number.isFinite(count) && count >= 0 ? String(Math.trunc(count)) : "";
  }

  function getRating() {
    const mainRating = document.querySelector("#acrPopover");
    const domRating = normalizeRatingValue(
      mainRating?.getAttribute?.("title") ||
      mainRating?.getAttribute?.("aria-label") ||
      mainRating?.textContent ||
      ""
    );

    if (domRating) {
      return domRating;
    }

    const aggregateRating = getAmazonJsonLdProduct()?.aggregateRating;
    return normalizeRatingValue(aggregateRating?.ratingValue);
  }

  function getRatingCount() {
    const mainCount = normalizeCountValue(
      document.querySelector("#acrCustomerReviewText")?.textContent || ""
    );

    if (mainCount) {
      return mainCount;
    }

    const aggregateRating = getAmazonJsonLdProduct()?.aggregateRating;
    return normalizeCountValue(
      aggregateRating?.reviewCount ?? aggregateRating?.ratingCount
    );
  }

  function normalizeBoughtPastMonth(value) {
    const text = cleanText(value);

    if (!text) {
      return "";
    }

    const match = text.match(
      /(?:^|\s)(\d[\d,.]*\s*(?:K|M)?\+?)\s+bought\s+in\s+(?:the\s+)?past\s+month\b/i
    );

    if (!match?.[1]) {
      return "";
    }

    return match[1].replace(/\s+/g, "").toUpperCase();
  }

  function getBoughtPastMonth(config) {
    const socialProof = document.querySelector(config.salesTrend.selector);

    if (!socialProof) {
      return "";
    }

    return normalizeBoughtPastMonth(socialProof.textContent || "");
  }

  function parseReferencePriceText(text, labels) {
    const clean = cleanText(text);

    for (const label of labels) {
      const labelPattern = escapeRegExp(label).replace(/\s+/g, "\\s+");
      const match = clean.match(
        new RegExp(`${labelPattern}\\s*:?\\s*[$€£¥₹]\\s*(\\d[\\d,]*(?:\\.\\d+)?)`, "i")
      );

      if (match?.[1]) {
        return parsePriceText(match[1]);
      }
    }

    return "";
  }

  function getPriceFromPriceElement(priceElement, selectors) {
    if (!priceElement) {
      return "";
    }

    const hiddenPrice = parsePriceText(
      priceElement.querySelector(selectors.hidden)?.textContent
    );

    if (hiddenPrice) {
      return hiddenPrice;
    }

    const symbol = getNodeText(priceElement.querySelector(selectors.symbol));
    const whole = getNodeText(priceElement.querySelector(selectors.whole))
      .replace(/[^\d,]/g, "");
    const fraction = getNodeText(priceElement.querySelector(selectors.fraction))
      .replace(/\D/g, "");

    if (!whole) {
      return "";
    }

    return parsePriceText(`${symbol || "$"}${whole}${fraction ? `.${fraction}` : ""}`);
  }

  function getPriceInfo(config) {
    const priceRoot = queryOne(config.price.rootSelectors);

    if (!priceRoot) {
      return {
        currentPrice: "",
        originalPrice: ""
      };
    }

    const currentPrice = getCurrentPrice(config, priceRoot);
    const referencePrice = getReferencePrice(config, priceRoot);
    const currentNumber = Number(currentPrice);
    const referenceNumber = Number(referencePrice);
    const originalPrice = referencePrice && (
      !Number.isFinite(currentNumber) ||
      currentNumber <= 0 ||
      (Number.isFinite(referenceNumber) && referenceNumber > currentNumber + 0.009)
    )
      ? referencePrice
      : "";

    return {
      currentPrice,
      originalPrice
    };
  }


  function getReferencePrice(config, priceRoot) {
    const labels = config.price.referenceLabels;
    const offscreenLabels = queryAll(config.price.referenceLabelSelectors, priceRoot);

    for (const labelElement of offscreenLabels) {
      const price = parseReferencePriceText(getNodeHtmlOrText(labelElement), labels);

      if (price) {
        return price;
      }
    }

    return parseReferencePriceText(getNodeHtmlOrText(priceRoot), labels);
  }

  function getCurrentPrice(config, priceRoot) {
    const currentPriceLabel = priceRoot.querySelector(config.price.currentPriceLabelSelector);

    if (currentPriceLabel) {
      return parsePriceText(getNodeHtmlOrText(currentPriceLabel));
    }

    const priceElement = queryOne(config.price.currentPriceSelectors, priceRoot);

    return getPriceFromPriceElement(priceElement, config.price.pricePartSelectors);
  }


  function getProductTitle() {
    const title = cleanText(
      document.querySelector("#productTitle")?.textContent ||
      document.querySelector("h1#title")?.textContent ||
      ""
    );

    if (title) {
      return title;
    }

    const jsonLdProduct = getAmazonJsonLdProduct();
    return cleanText(jsonLdProduct?.name || "");
  }

  function getAmazonJsonLdProduct() {
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    const candidates = [];

    for (const script of scripts) {
      try {
        const data = JSON.parse(script.textContent || "{}");
        collectAmazonJsonLdProducts(data, candidates);
      } catch (error) {
        // Ignore malformed JSON-LD blocks.
      }
    }

    if (!candidates.length) {
      return {};
    }

    const productId = getProductId(AMAZON_CONFIG);

    if (productId) {
      const exact = candidates.find(product => {
        for (const value of [product?.sku, product?.productID, product?.asin, product?.mpn]) {
          if (value && String(value).toUpperCase() === productId) {
            return true;
          }
        }

        for (const value of [product?.url, product?.["@id"]]) {
          if (extractProductCodeFromUrl(AMAZON_CONFIG, value) === productId) {
            return true;
          }
        }

        return false;
      });

      if (exact) {
        return exact;
      }
    }

    // A single Product block on a PDP is safe as a fallback. If multiple
    // Product blocks exist and none can be tied to the current ASIN, do not
    // guess which one belongs to the main product.
    return candidates.length === 1 ? candidates[0] : {};
  }

  function collectAmazonJsonLdProducts(value, output) {
    if (!value) return;

    if (Array.isArray(value)) {
      value.forEach(item => collectAmazonJsonLdProducts(item, output));
      return;
    }

    if (typeof value !== "object") return;

    const type = value["@type"];
    const types = Array.isArray(type) ? type : [type];

    if (types.some(item => String(item || "").toLowerCase() === "product")) {
      output.push(value);
    }

    collectAmazonJsonLdProducts(value["@graph"], output);
  }

  function normalizeAvailability(value) {
    const text = cleanText(value || "");

    if (!text) return "";

    const token = text.split(/[\/#]/).filter(Boolean).pop() || text;
    const normalized = token.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");

    if (/^in stock$/i.test(normalized)) return "In Stock";
    if (/^out of stock$/i.test(normalized)) return "Out of Stock";
    if (/^sold out$/i.test(normalized)) return "Out of Stock";
    if (/^pre order$/i.test(normalized)) return "Preorder";

    return cleanText(normalized);
  }

  function getStock() {
    const selectors = [
      "#availability span",
      "#availability",
      "#outOfStock",
      "#deliveryBlockMessage .a-color-success",
      "#deliveryBlockMessage .a-color-error"
    ];

    for (const selector of selectors) {
      const text = cleanText(document.querySelector(selector)?.textContent || "");

      if (text) {
        return text;
      }
    }

    const product = getAmazonJsonLdProduct();
    const offers = Array.isArray(product?.offers) ? product.offers : [product?.offers];

    for (const offer of offers) {
      const availability = normalizeAvailability(offer?.availability);

      if (availability) {
        return availability;
      }
    }

    return "";
  }

  function getVariants(config) {
    const root = document.querySelector(config.variants.rootSelector) || document;
    const variants = [];

    for (const field of config.variants.fields) {
      const value = getNodeText(root.querySelector(field.selector));

      if (value) {
        variants.push(`${field.label}: ${value}`);
      }
    }

    return variants.join("\n");
  }

  function normalizeAmazonImageUrl(value) {
    let imageUrl = String(value || "").trim();

    if (!imageUrl) {
      return "";
    }

    // Amazon sometimes exposes escaped URLs inside page attributes / HTML.
    imageUrl = imageUrl
      .replace(/\\u002F/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/\\:/g, ":")
      .replace(/\\_/g, "_");

    try {
      const parsed = new URL(imageUrl);

      if (!/(^|\.)media-amazon\.com$/i.test(parsed.hostname)) {
        return imageUrl;
      }

      // Example:
      // /images/W/BW_MEDIAX_AVIF_MEASUREMENT_1306696-T2/images/I/ABC._AC_SL1500_.jpg
      // -> /images/I/ABC._AC_SL1500_.jpg
      //
      // The W/... segment is an Amazon media delivery/measurement wrapper. The
      // actual image key and transformation suffix live after the second
      // /images/I/ segment, so preserve that portion exactly.
      const wrappedPath = parsed.pathname.match(
        /^\/images\/W\/[^/]+\/images\/I\/(.+)$/i
      );

      if (wrappedPath?.[1]) {
        parsed.pathname = `/images/I/${wrappedPath[1]}`;
      }

      return parsed.href;
    } catch (error) {
      // Keep a narrow string fallback for valid Amazon CDN URLs that URL()
      // cannot parse because the page source is partially escaped.
      return imageUrl.replace(
        /(https?:\/\/[^/]*media-amazon\.com)\/images\/W\/[^/]+\/images\/I\//i,
        "$1/images/I/"
      );
    }
  }

  function getLargestImageFromDynamicImage(dynamicImageValue) {
    if (!dynamicImageValue) {
      return "";
    }

    try {
      const imageMap = JSON.parse(dynamicImageValue);
      let bestUrl = "";
      let bestArea = 0;

      Object.keys(imageMap).forEach(url => {
        const size = imageMap[url];

        if (!Array.isArray(size) || size.length < 2) {
          return;
        }

        const width = Number(size[0]) || 0;
        const height = Number(size[1]) || 0;
        const area = width * height;

        if (area > bestArea) {
          bestArea = area;
          bestUrl = normalizeAmazonImageUrl(url);
        }
      });

      return bestUrl;
    } catch (error) {
      return "";
    }
  }

  function getProductImage(config) {
    for (const selector of config.image.selectors) {
      const image = document.querySelector(selector);

      if (!image) {
        continue;
      }

      const dynamicImage = getLargestImageFromDynamicImage(
        image.getAttribute(config.image.dynamicImageAttribute)
      );
      const imageUrl = normalizeAmazonImageUrl(
        image.getAttribute("data-old-hires") ||
        dynamicImage ||
        image.currentSrc ||
        image.src ||
        image.getAttribute("data-src")
      );

      if (isValidImageUrl(imageUrl)) {
        return imageUrl;
      }
    }

    const match = document.documentElement.innerHTML.match(config.image.fallbackPattern);
    const fallbackUrl = normalizeAmazonImageUrl(match?.[0] || "");

    return isValidImageUrl(fallbackUrl) ? fallbackUrl : "";
  }

  function scrapeAmazonProduct(config) {
    const priceInfo = getPriceInfo(config);
    const data = {
      title: getProductTitle(),
      productId: getProductId(config),
      brand: getBrand(),
      link: getProductLink(config),
      currentPrice: priceInfo.currentPrice,
      originalPrice: priceInfo.originalPrice,
      variants: getVariants(config),
      image: getProductImage(config),
      stock: getStock(),
      rating: getRating(),
      ratingCount: getRatingCount(),
      boughtPastMonth: getBoughtPastMonth(config)
    };

    if (!data.link) {
      return {
        ok: false,
        error: "Could not identify an Amazon product detail page. Open the correct product page and try again."
      };
    }

    return {
      ok: true,
      data,
      missingFields: findMissingFields(data, config.requiredFields)
    };
  }

  registry.registerScraper({
    id: "amazon",
    name: AMAZON_CONFIG.name,
    matches: location => AMAZON_CONFIG.hostPattern.test(location.hostname),
    scrape: () => scrapeAmazonProduct(AMAZON_CONFIG)
  });
})();
