// Content script — injected into every page
// Scrapes product metadata and listens for save requests

(function () {
  // Don't run in iframes
  if (window.top !== window.self) return;

  function extractPageInfo() {
    const info = {
      url: window.location.href,
      title: '',
      price: null,
      image: '',
      siteName: '',
      currency: 'USD'
    };

    // --- Title ---
    info.title =
      getMeta('og:title') ||
      getMeta('twitter:title') ||
      document.querySelector('h1')?.innerText?.trim() ||
      document.title;

    // --- Site name ---
    info.siteName =
      getMeta('og:site_name') ||
      window.location.hostname.replace('www.', '');

    // --- Image ---
    info.image =
      getMeta('og:image') ||
      getMeta('twitter:image') ||
      document.querySelector('img[data-main-image], img.primary-image, img#main-image, img.product-image')?.src ||
      document.querySelector('article img, main img')?.src ||
      '';

    // --- Price ---
    info.price = extractPrice();

    return info;
  }

  function getMeta(property) {
    const el =
      document.querySelector(`meta[property="${property}"]`) ||
      document.querySelector(`meta[name="${property}"]`);
    return el?.content?.trim() || '';
  }

  function extractPrice() {
    // Try structured data first (JSON-LD)
    const jsonLds = document.querySelectorAll('script[type="application/ld+json"]');
    for (const el of jsonLds) {
      try {
        const data = JSON.parse(el.textContent);
        const price = findPriceInJsonLD(data);
        if (price) return price;
      } catch (e) {}
    }

    // Try meta tags
    const metaPrice = getMeta('og:price:amount') || getMeta('product:price:amount');
    if (metaPrice) {
      const parsed = parseFloat(metaPrice.replace(/[^0-9.]/g, ''));
      if (!isNaN(parsed)) return parsed;
    }

    // Try common DOM selectors
    const selectors = [
      '[data-testid="price"]',
      '.price--sale .money',
      '.price .money',
      '.a-price .a-offscreen',
      '.price-box .price',
      '#priceblock_ourprice',
      '#priceblock_dealprice',
      '.product-price',
      '.offer-price',
      '.sale-price',
      '[class*="price"][class*="sale"]',
      '[class*="price"][class*="current"]',
      '[class*="price"][class*="now"]',
      '[itemprop="price"]',
      '.price',
    ];

    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = el.getAttribute('content') || el.innerText || el.textContent;
        const match = text.match(/[\d,]+\.?\d*/);
        if (match) {
          const parsed = parseFloat(match[0].replace(/,/g, ''));
          if (!isNaN(parsed) && parsed > 0 && parsed < 100000) return parsed;
        }
      }
    }

    return null;
  }

  function findPriceInJsonLD(data) {
    if (!data) return null;
    if (Array.isArray(data)) {
      for (const item of data) {
        const p = findPriceInJsonLD(item);
        if (p) return p;
      }
    }
    if (data['@type'] === 'Product' && data.offers) {
      const offers = Array.isArray(data.offers) ? data.offers : [data.offers];
      for (const offer of offers) {
        const price = parseFloat(offer.price || offer.lowPrice);
        if (!isNaN(price) && price > 0) return price;
      }
    }
    if (data['@type'] === 'Offer') {
      const price = parseFloat(data.price);
      if (!isNaN(price)) return price;
    }
    return null;
  }

  // Listen for messages from popup
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'GET_PAGE_INFO') {
      sendResponse(extractPageInfo());
    }
  });

  // Price checking is handled daily by the background service worker.
})();
