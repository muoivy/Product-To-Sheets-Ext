const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const productId = '92160371';
const href = `https://www.instacart.com/products/${productId}-marketside-chicken-sausage-gumbo-deli-soup-16-oz?retailerSlug=walmart`;
const canonical = `https://www.instacart.com/products/${productId}-marketside-chicken-sausage-gumbo-deli-soup-16-oz`;
const placeholder = 'https://d1s8987jlndkbs.cloudfront.net/assets/missing-item-4bbe82b8555e4d1c12626fd482cb2409713e8e30835645ff3650ef66a725d03c.png';
const actualImage = 'https://d2lnr5mha7bycj.cloudfront.net/product-image/file/large_marketside-gumbo.jpg';
const reportedOriginalImage = 'https://d2lnr5mha7bycj.cloudfront.net/product-image/file/large_b1a40ae3-c8aa-495e-abb3-7da8298da106.jpeg';
const reportedProxyImage = 'https://www.instacart.com/image-server/{width=}x{height=}/filters:fill(FFFFFF,true):format(webp):quality(80)/d2lnr5mha7bycj.cloudfront.net/product-image/file/large_b1a40ae3-c8aa-495e-abb3-7da8298da106.jpeg';

function makeImageNode(src, alt = '') {
  return {
    src,
    currentSrc: src,
    textContent: '',
    getAttribute(name) {
      if (name === 'alt') return alt;
      if (name === 'src') return src;
      return '';
    }
  };
}

function runCase({ embeddedImage = '', domImages = [] }) {
  const product = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Marketside Chicken & Sausage Gumbo Soup',
    brand: { '@type': 'Brand', name: 'Marketside' },
    size: '16 oz',
    image: placeholder,
    offers: { '@type': 'Offer', price: '4.97', priceCurrency: 'USD' }
  };

  const ldNode = { textContent: JSON.stringify(product) };
  const html = embeddedImage
    ? `{"productId":"${productId}","imageUrl":"${embeddedImage}","price":"$4.97"}`
    : `{"productId":"${productId}","price":"$4.97"}`;

  const document = {
    documentElement: { innerHTML: html },
    querySelector(selector) {
      if (selector === 'link[rel="canonical"]') return { href: canonical };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/ld+json"]') return [ldNode];
      if (selector === "button, [role='button']") return [];
      if (selector.includes('img') || selector.includes('product-image')) return domImages;
      return [];
    }
  };

  const parsed = new URL(href);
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

  for (const file of ['scrapers/shared.js', 'scrapers/instacart.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }

  const scraper = context.window.ProductToSheetsScrapers.scrapers.find(item => item.id === 'instacart');
  assert(scraper, 'Instacart scraper should register');
  return scraper.scrape();
}

// Exact reported placeholder must never be written when a scoped real image exists.
const scoped = runCase({ embeddedImage: actualImage });
assert.strictEqual(scoped.ok, true, JSON.stringify(scoped));
assert.strictEqual(scoped.data.image, actualImage);
assert.notStrictEqual(scoped.data.image, placeholder);

// DOM fallback should also skip the placeholder and use the real main image.
const dom = runCase({
  domImages: [
    makeImageNode(placeholder, 'Marketside Chicken & Sausage Gumbo Soup'),
    makeImageNode(actualImage, 'Marketside Chicken & Sausage Gumbo Soup')
  ]
});
assert.strictEqual(dom.data.image, actualImage);

// If Instacart exposes only its missing-item placeholder, return empty and warn rather than storing a wrong image.
const onlyPlaceholder = runCase({
  domImages: [makeImageNode(placeholder, 'Marketside Chicken & Sausage Gumbo Soup')]
});
assert.strictEqual(onlyPlaceholder.data.image, '');
assert(onlyPlaceholder.warnings.includes('Product Image'));



// Instacart image-server URLs can contain unresolved {width=}x{height=} placeholders.
// The scraper must unwrap them to the original CDN image before sending to Sheets.
const proxyScoped = runCase({ embeddedImage: reportedProxyImage });
assert.strictEqual(proxyScoped.data.image, reportedOriginalImage);
assert(!proxyScoped.data.image.includes('{width=}'));
assert(!proxyScoped.data.image.includes('/image-server/'));

const proxyDom = runCase({
  domImages: [makeImageNode(reportedProxyImage, 'Marketside Chicken & Sausage Gumbo Soup')]
});
assert.strictEqual(proxyDom.data.image, reportedOriginalImage);

console.log('Instacart image placeholder/proxy tests passed');
