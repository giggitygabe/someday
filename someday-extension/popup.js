// popup.js

document.getElementById('openGallery').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_GALLERY' });
  window.close();
});

let pageInfo = null;

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Request page info from content script
  try {
    pageInfo = await new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_INFO' }, (res) => {
        if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
        else resolve(res);
      });
    });
  } catch (e) {
    // Content script not ready or blocked page
    pageInfo = {
      url: tab.url,
      title: tab.title || 'Untitled',
      price: null,
      image: '',
      siteName: new URL(tab.url).hostname.replace('www.', '')
    };
  }

  render(pageInfo);
}

function formatPrice(p) {
  if (!p) return null;
  return '$' + parseFloat(p).toFixed(2);
}

function render(info) {
  const root = document.getElementById('root');
  root.innerHTML = `
    <div class="product-card">
      <div class="product-image-wrap">
        ${info.image
          ? `<img src="${escHtml(info.image)}" alt="" onerror="this.parentElement.innerHTML='<span class=no-img>🛍️</span>'" />`
          : `<span class="no-img">🛍️</span>`
        }
      </div>
      <div class="site-tag">${escHtml(info.siteName)}</div>
      <div class="product-title" id="titleDisplay">${escHtml(info.title)}</div>
      <div class="product-price ${info.price ? '' : 'no-price'}" id="priceDisplay">
        ${info.price ? formatPrice(info.price) : 'Price not detected'}
      </div>

      <div class="edit-row">
        <input type="text" id="titleInput" placeholder="Edit title…" value="${escAttr(info.title)}" />
      </div>
      <div class="edit-row">
        <input type="number" id="priceInput" placeholder="Price (optional)" step="0.01" min="0"
          value="${info.price ? info.price : ''}" />
      </div>
      <div class="note-row">
        <textarea id="noteInput" placeholder="Add a note… why do you want this?"></textarea>
      </div>

      <button class="save-btn" id="saveBtn">Add to my Someday list</button>
      <div class="status" id="status"></div>
    </div>
  `;

  document.getElementById('saveBtn').addEventListener('click', saveItem);
}

async function saveItem() {
  const btn = document.getElementById('saveBtn');
  const status = document.getElementById('status');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  const title = document.getElementById('titleInput').value.trim() || pageInfo.title;
  const priceVal = document.getElementById('priceInput').value;
  const price = priceVal ? parseFloat(priceVal) : pageInfo.price;
  const note = document.getElementById('noteInput').value.trim();

  const item = {
    url: pageInfo.url,
    title,
    price: price || null,
    image: pageInfo.image,
    siteName: pageInfo.siteName,
    note
  };

  const res = await new Promise(resolve =>
    chrome.runtime.sendMessage({ type: 'SAVE_ITEM', item }, resolve)
  );

  if (res?.ok) {
    btn.textContent = '✓ Saved!';
    status.textContent = 'It\'s in your gallery.';
    status.className = 'status success';
  } else {
    btn.textContent = 'Add to my Someday list';
    btn.disabled = false;
    status.textContent = res?.message || 'Something went wrong.';
    status.className = 'status error';
  }
}

function escHtml(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function escAttr(str) {
  return String(str || '').replace(/"/g, '&quot;');
}

init();
