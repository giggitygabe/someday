// Background service worker
// Handles alarms, price checking, and notifications

const ALARM_NAME = 'daily-price-check';
const GALLERY_URL = chrome.runtime.getURL('gallery/index.html');

// Setup daily alarm on install
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, {
    when: getNextMorning(),
    periodInMinutes: 24 * 60
  });
  console.log('[Someday] Extension installed, daily alarm set.');
});

// Handle alarm
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await checkPrices();
  }
});

// Listen for messages from content script and popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SAVE_ITEM') {
    saveItem(msg.item).then(sendResponse);
    return true;
  }
  if (msg.type === 'GET_ITEMS') {
    getItems().then(sendResponse);
    return true;
  }
  if (msg.type === 'DELETE_ITEM') {
    deleteItem(msg.id).then(sendResponse);
    return true;
  }
  if (msg.type === 'OPEN_GALLERY') {
    openGallery();
    sendResponse({ ok: true });
  }
  if (msg.type === 'CHECK_PRICES_NOW') {
    checkPrices().then(sendResponse);
    return true;
  }
  if (msg.type === 'GET_PAGE_INFO') {
    // Handled by content script; nothing to do here
  }
});

function openGallery() {
  chrome.tabs.query({ url: GALLERY_URL }, (tabs) => {
    if (tabs.length > 0) {
      chrome.tabs.update(tabs[0].id, { active: true });
      chrome.windows.update(tabs[0].windowId, { focused: true });
    } else {
      chrome.tabs.create({ url: GALLERY_URL });
    }
  });
}

async function saveItem(item) {
  const items = await getItems();
  const existing = items.find(i => i.url === item.url);
  if (existing) {
    return { ok: false, message: 'Already in your Someday list.' };
  }
  item.id = Date.now().toString();
  item.savedAt = new Date().toISOString();
  item.priceHistory = item.price ? [{ price: item.price, date: new Date().toISOString() }] : [];
  items.push(item);
  await chrome.storage.local.set({ items });
  return { ok: true, item };
}

async function getItems() {
  const data = await chrome.storage.local.get('items');
  return data.items || [];
}

async function deleteItem(id) {
  const items = await getItems();
  const filtered = items.filter(i => i.id !== id);
  await chrome.storage.local.set({ items: filtered });
  return { ok: true };
}

async function checkPrices() {
  const items = await getItems();
  if (items.length === 0) return { ok: true, drops: 0 };

  const priceDrops = [];
  let changed = false;

  for (const item of items) {
    if (!item.url) continue;
    try {
      const newPrice = await fetchCurrentPrice(item.url);
      if (newPrice === null) continue;

      // Record price history regardless of direction
      item.priceHistory = item.priceHistory || [];
      const lastRecorded = item.priceHistory[item.priceHistory.length - 1];
      if (!lastRecorded || lastRecorded.price !== newPrice) {
        item.priceHistory.push({ price: newPrice, date: new Date().toISOString() });
        changed = true;
      }

      // Detect drop vs original saved price
      if (item.price && newPrice < item.price) {
        priceDrops.push({ item, oldPrice: item.price, newPrice });
        item.price = newPrice;
        changed = true;
      } else if (!item.price) {
        // We now have a price we didn't have before
        item.price = newPrice;
        changed = true;
      }
    } catch (e) {
      console.warn('[Someday] Price check failed for', item.url, e.message);
    }
  }

  if (changed) {
    await chrome.storage.local.set({ items });
  }

  if (priceDrops.length > 0) {
    sendPriceDropNotification(priceDrops);
  } else {
    sendDailyDigestNotification(items);
  }

  return { ok: true, drops: priceDrops.length };
}

// Fetch the page HTML in the background and extract price from it
async function fetchCurrentPrice(url) {
  try {
    const res = await fetch(url, {
      headers: {
        // Mimic a real browser enough to get product page HTML
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      }
    });

    if (!res.ok) return null;
    const html = await res.text();
    return extractPriceFromHTML(html);
  } catch (e) {
    console.warn('[Someday] fetch failed:', e.message);
    return null;
  }
}

function extractPriceFromHTML(html) {
  // 1. Try JSON-LD structured data
  const jsonLdMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const match of jsonLdMatches) {
    try {
      const data = JSON.parse(match[1]);
      const price = findPriceInJsonLD(Array.isArray(data) ? data : [data]);
      if (price) return price;
    } catch (e) {}
  }

  // 2. Try Open Graph / meta price tags
  const metaPatterns = [
    /property=["']og:price:amount["'][^>]*content=["']([0-9.,]+)["']/i,
    /content=["']([0-9.,]+)["'][^>]*property=["']og:price:amount["']/i,
    /property=["']product:price:amount["'][^>]*content=["']([0-9.,]+)["']/i,
    /itemprop=["']price["'][^>]*content=["']([0-9.,]+)["']/i,
    /content=["']([0-9.,]+)["'][^>]*itemprop=["']price["']/i,
  ];
  for (const pat of metaPatterns) {
    const m = html.match(pat);
    if (m) {
      const p = parseFloat(m[1].replace(/,/g, ''));
      if (!isNaN(p) && p > 0) return p;
    }
  }

  // 3. Try common price patterns in HTML text
  // Look for price near keywords
  const pricePatterns = [
    /"price"\s*:\s*"?([0-9]+\.?[0-9]*)[",$]/,
    /"price"\s*:\s*([0-9]+\.?[0-9]*)/,
    /data-price=["']([0-9]+\.?[0-9]*)["']/i,
    /class=["'][^"']*price[^"']*["'][^>]*>\s*\$?\s*([0-9,]+\.?[0-9]{0,2})/i,
  ];
  for (const pat of pricePatterns) {
    const m = html.match(pat);
    if (m) {
      const p = parseFloat(m[1].replace(/,/g, ''));
      if (!isNaN(p) && p > 0 && p < 100000) return p;
    }
  }

  return null;
}

function findPriceInJsonLD(nodes) {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node['@type'] === 'Product' && node.offers) {
      const offers = Array.isArray(node.offers) ? node.offers : [node.offers];
      for (const offer of offers) {
        const p = parseFloat(offer.price ?? offer.lowPrice);
        if (!isNaN(p) && p > 0) return p;
      }
    }
    if (node['@type'] === 'Offer') {
      const p = parseFloat(node.price);
      if (!isNaN(p) && p > 0) return p;
    }
    // Recurse into nested objects
    for (const val of Object.values(node)) {
      if (Array.isArray(val)) {
        const found = findPriceInJsonLD(val);
        if (found) return found;
      } else if (val && typeof val === 'object') {
        const found = findPriceInJsonLD([val]);
        if (found) return found;
      }
    }
  }
  return null;
}

function sendPriceDropNotification(drops) {
  const count = drops.length;
  const first = drops[0];
  const savings = (first.oldPrice - first.newPrice).toFixed(2);
  const title = count === 1
    ? `💸 Price drop on "${first.item.title}"`
    : `💸 ${count} price drops in your Someday list!`;
  const message = count === 1
    ? `Down $${savings} — now $${first.item.price.toFixed(2)}. Open your gallery to check it out.`
    : drops.map(d => `• ${d.item.title}: $${d.newPrice.toFixed(2)}`).join('\n');

  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title,
    message,
    priority: 2,
    buttons: [{ title: 'Open Gallery' }]
  });
}

function sendDailyDigestNotification(items, drops) {
  if (items.length === 0) return;
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: `✨ Your Someday digest`,
    message: `You have ${items.length} item${items.length > 1 ? 's' : ''} saved. No price drops today — keep dreaming.`,
    priority: 1
  });
}

chrome.notifications.onButtonClicked.addListener((notifId, btnIdx) => {
  if (btnIdx === 0) openGallery();
});

chrome.notifications.onClicked.addListener(() => {
  openGallery();
});

function getNextMorning() {
  const now = new Date();
  const next = new Date();
  next.setHours(9, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime();
}
