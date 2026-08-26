const fs = require("fs");
const vm = require("vm");
const path = require("path");
const assert = require("assert");

const root = path.resolve(__dirname, "..");
const campbellsItemId = "19386014423";
const campbellsImageUrl = "https://i5.walmartimages.com/seo/Campbell-s-Condensed-Smothered-Chicken-Sauce-10-5-Oz-Can_b1f2cd74-5b46-4530-b242-cc64b0036dee.f027b239c7606d14d9e5fa2143543382.jpeg?odnBg=FFFFFF&odnHeight=573&odnWidth=573";
const campbellsHref = `https://www.walmart.com/ip/Campbell-s-Condensed-Smothered-Chicken-Sauce-10-5-Oz-Can/${campbellsItemId}?athbdg=L1100&from=/search`;
const campbellsCanonical = `https://www.walmart.com/ip/Campbell-s-Condensed-Smothered-Chicken-Sauce-10-5-Oz-Can/${campbellsItemId}`;

function createProduct({
  itemId,
  name,
  brand,
  imageUrl,
  currentPrice,
  wasPrice = null,
  priceDisplayCodes = {},
  isPriceReduced = false,
  variants = []
}) {
  return {
    usItemId: itemId,
    primaryUsItemId: itemId,
    name,
    brand,
    imageInfo: {
      thumbnailUrl: imageUrl,
      allImages: [{ id: "hero", url: imageUrl, zoomable: true }]
    },
    priceInfo: {
      currentPrice: {
        price: currentPrice,
        priceString: `$${currentPrice.toFixed(2)}`,
        currencyUnit: "USD"
      },
      wasPrice: wasPrice === null
        ? null
        : {
            price: wasPrice,
            priceString: `$${wasPrice.toFixed(2)}`,
            currencyUnit: "USD"
          },
      priceDisplayCodes,
      isPriceReduced
    },
    variantCriteria: variants
  };
}

function makeNextData(product) {
  return {
    props: {
      pageProps: {
        initialData: {
          data: { product }
        }
      }
    }
  };
}

function makeNode(text) {
  return {
    textContent: text,
    getAttribute(name) {
      return name === "aria-label" || name === "content" ? text : "";
    }
  };
}

function runScraper({ href, canonical, product, domWasPrice = "" }) {
  const parsed = new URL(href);
  const nextData = makeNextData(product);
  const nodes = {
    "#__NEXT_DATA__": { textContent: JSON.stringify(nextData) },
    'link[rel="canonical"]': { href: canonical }
  };

  const document = {
    documentElement: { innerHTML: "" },
    querySelector(selector) {
      return nodes[selector] || null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/ld+json"]' || selector === "a") {
        return [];
      }

      if (
        domWasPrice &&
        (
          selector === '[data-automation-id="product-was-price"]' ||
          selector === '[data-testid="product-was-price"]'
        )
      ) {
        return [makeNode(`$${domWasPrice}`)];
      }

      return [];
    }
  };

  const context = {
    console,
    URL,
    JSON,
    Number,
    String,
    Array,
    Object,
    Set,
    RegExp,
    Math,
    document,
    window: {
      location: {
        href,
        hostname: parsed.hostname,
        pathname: parsed.pathname
      }
    }
  };
  context.window.window = context.window;
  context.window.document = document;
  vm.createContext(context);

  for (const file of ["scrapers/shared.js", "scrapers/walmart.js"]) {
    const code = fs.readFileSync(path.join(root, file), "utf8");
    vm.runInContext(code, context, { filename: file });
  }

  const scraper = context.window.ProductToSheetsScrapers.scrapers.find(item => item.id === "walmart");
  assert(scraper, "Walmart scraper should register");
  assert.strictEqual(scraper.matches(context.window.location), true, "Walmart /ip/ URL should match");

  return { scraper, result: scraper.scrape() };
}

const campbellsProduct = createProduct({
  itemId: campbellsItemId,
  name: "Campbell's Condensed Smothered Chicken Sauce, Savory with Creole Seasonings, 10.5 oz Can",
  brand: "Campbell's",
  imageUrl: campbellsImageUrl,
  currentPrice: 2.47,
  variants: [
    {
      name: "Pack Size",
      id: "multipack_quantity",
      type: "DROPDOWN",
      variantList: [
        {
          name: "Single",
          selectedProduct: {
            usItemId: campbellsItemId,
            canonicalUrl: `/ip/example/${campbellsItemId}`
          }
        },
        {
          name: "4 Pack",
          selectedProduct: { usItemId: "999999999" }
        }
      ]
    }
  ]
});

const regularCase = runScraper({
  href: campbellsHref,
  canonical: campbellsCanonical,
  product: campbellsProduct
});
assert.strictEqual(regularCase.result.ok, true, JSON.stringify(regularCase.result));
assert.deepStrictEqual(JSON.parse(JSON.stringify(regularCase.result.data)), {
  source: "Walmart",
  link: campbellsCanonical,
  brand: "Campbell's",
  price: "2.47",
  variants: "Pack Size: Single",
  image: campbellsImageUrl
});
assert.deepStrictEqual(JSON.parse(JSON.stringify(regularCase.result.warnings)), []);

// Sale rule v1.2.2: use Walmart's pre-discount wasPrice instead of currentPrice.
const quakerItemId = "10312440";
const quakerCanonical = `https://www.walmart.com/ip/Quaker-Whole-Grain-Oats-Quick-1-Minute-Instant-Oats-18oz/${quakerItemId}`;
const quakerImageUrl = "https://i5.walmartimages.com/seo/quaker-oats.jpeg";
const saleCase = runScraper({
  href: quakerCanonical,
  canonical: quakerCanonical,
  product: createProduct({
    itemId: quakerItemId,
    name: "Quaker Whole Grain Oats Quick 1-Minute Instant Oats 18oz",
    brand: "Quaker",
    imageUrl: quakerImageUrl,
    currentPrice: 2.98,
    wasPrice: 8.90,
    priceDisplayCodes: { reducedPrice: true },
    isPriceReduced: true
  })
});
assert.strictEqual(saleCase.result.ok, true, JSON.stringify(saleCase.result));
assert.strictEqual(saleCase.result.data.price, "8.90", "Sale products should use wasPrice");

// Guard: a stale/invalid wasPrice lower than currentPrice must not replace the current price.
const invalidWasPriceCase = runScraper({
  href: quakerCanonical,
  canonical: quakerCanonical,
  product: createProduct({
    itemId: quakerItemId,
    name: "Quaker Whole Grain Oats Quick 1-Minute Instant Oats 18oz",
    brand: "Quaker",
    imageUrl: quakerImageUrl,
    currentPrice: 2.98,
    wasPrice: 2.00,
    priceDisplayCodes: { reducedPrice: true },
    isPriceReduced: true
  })
});
assert.strictEqual(invalidWasPriceCase.result.data.price, "2.98");

// DOM fallback: if structured wasPrice is missing but Walmart renders product-was-price, use it.
const domFallbackCase = runScraper({
  href: quakerCanonical,
  canonical: quakerCanonical,
  product: createProduct({
    itemId: quakerItemId,
    name: "Quaker Whole Grain Oats Quick 1-Minute Instant Oats 18oz",
    brand: "Quaker",
    imageUrl: quakerImageUrl,
    currentPrice: 2.98
  }),
  domWasPrice: "8.90"
});
assert.strictEqual(domFallbackCase.result.data.price, "8.90", "DOM was-price fallback should be used");

const shortLocation = {
  href: `https://www.walmart.com/ip/${campbellsItemId}`,
  hostname: "www.walmart.com",
  pathname: `/ip/${campbellsItemId}`
};
assert.strictEqual(regularCase.scraper.matches(shortLocation), true, "Short Walmart /ip/<itemId> URL should match");
assert.strictEqual(
  regularCase.scraper.matches({ href: "https://www.walmart.com/search?q=soup", hostname: "www.walmart.com", pathname: "/search" }),
  false,
  "Walmart search pages must not match the product scraper"
);

console.log("Walmart scraper fixture tests passed");
