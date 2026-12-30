/**
 * app.js — Universal Home Inventory System v2.0 (Mobile-First PWA)
 * Implements all 10 improvements on top of GitHub Pages + GAS JSON API + Google Sheet.
 */

import {
  applyConfigFromUrlHash,
  buildMagicSetupUrl,
  callApi,
  clearSession,
  flushOfflineQueue,
  getRuntimeConfig,
  getStoredMode,
  getStoredSessionToken,
  importLocalBackupIntoDemo,
  loadCachedState,
  loadPendingQueue,
  loginWithGoogleIdToken,
  saveCachedState,
  savePendingQueue,
  saveRuntimeConfig,
  startDemoMode,
} from './lib/api.js';
import {
  CATEGORIES,
  HK_STARTER_TEMPLATES,
  addBarcodeEntry,
  computeConsumptionAnalytics,
  computeShoppingList,
  findItemByBarcode,
  getExpiryInfo,
  getStockStatus,
  parseBarcodes,
  serializeBarcodes,
} from './lib/domain.js';
import {
  decodeBarcodeFromFile,
  detectBarcodeFromCanvas,
  loadZxingLibrary,
} from './lib/barcodeDecoder.js';
import { icon } from './lib/icons.js';
import {
  COLOR_SCHEMES,
  THEME_MODES,
  applyThemeToDocument,
  loadThemePrefs,
  saveThemePrefs,
} from './lib/theme.js';
import { downloadJsonBackup, downloadXlsxBackup } from './lib/xlsxExport.js';
import {
  esc,
  renderAppearanceControls,
  renderAppearanceModal,
  renderBarcodeModal,
  renderBatchRestockModal,
  renderItemModal,
  renderScanResultModal,
  renderTemplateModal,
  renderTransferModal,
} from './views/modals.js';

const appEl = document.getElementById('app');

const store = {
  data: null,
  activeTab: 'inventory', // 'inventory' | 'shopping' | 'history' | 'settings'
  selectedLocationId: 'ALL',
  selectedCategory: 'ALL',
  quickFilter: 'ALL', // 'ALL' | 'LOW' | 'EXPIRING'
  searchQuery: '',
  // Audit log filters
  logUserFilter: 'ALL',
  logActionFilter: 'ALL',
  logSearch: '',
  // Sync & UI state
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  syncing: false,
  loginError: '',
  showConfigPanel: false,
  modal: null,
  toasts: [],
  // Shopping list planned buy qty map
  buyQtyDraft: {},
  // Theme state (Day/Night/System + 5 colour schemes)
  theme: applyThemeToDocument(loadThemePrefs()),
};

// Debounced Optimistic +/- queue (Improvement #3)
const pendingDeltas = new Map(); // itemId -> { itemId, delta, origQty }
let debounceTimer = null;
let scannerStream = null;
let scannerTimer = null;
let scannerTorchOn = false;

function isAdmin() {
  return store.data?.user?.role === 'admin';
}

function showToast(message, options = {}) {
  const id = `t_${Date.now()}_${Math.random()}`;
  store.toasts.push({ id, message, undoAction: options.onUndo || null });
  renderToastsOnly();
  setTimeout(() => {
    store.toasts = store.toasts.filter((t) => t.id !== id);
    renderToastsOnly();
  }, options.duration || 5000);
}

function renderToastsOnly() {
  let stack = document.getElementById('toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'toast-stack';
    stack.className = 'toast-stack';
    document.body.appendChild(stack);
  }
  stack.innerHTML = store.toasts
    .map(
      (t) => `
      <div class="toast" role="status">
        <span>${esc(t.message)}</span>
        ${t.undoAction ? `<button type="button" class="toast-undo-btn" data-toast-undo="${esc(t.id)}">撤銷</button>` : ''}
      </div>
    `
    )
    .join('');

  stack.querySelectorAll('[data-toast-undo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tid = btn.getAttribute('data-toast-undo');
      const found = store.toasts.find((t) => t.id === tid);
      store.toasts = store.toasts.filter((t) => t.id !== tid);
      renderToastsOnly();
      if (found?.undoAction) found.undoAction();
    });
  });
}

function stopBarcodeScanner() {
  if (scannerTimer) {
    clearInterval(scannerTimer);
    scannerTimer = null;
  }
  scannerTorchOn = false;
  if (scannerStream) {
    scannerStream.getTracks().forEach((tr) => tr.stop());
    scannerStream = null;
  }
}

function closeModal() {
  stopBarcodeScanner();
  store.modal = null;
  render();
}

/* ======================== OPTIMISTIC +/- ENGINE ======================== */

function queueStockStep(itemId, delta) {
  if (!isAdmin() || !store.data) return;
  const item = store.data.items.find((i) => i.id === itemId);
  if (!item) return;

  const beforeQty = Number(item.quantity || 0);
  const nextQty = Math.max(0, beforeQty + delta);
  const actualDelta = nextQty - beforeQty;
  if (actualDelta === 0) return;

  // Immediate 0ms Optimistic UI update
  item.quantity = nextQty;
  if (nextQty === 0) item.inShoppingList = true;
  else if (actualDelta > 0 && nextQty > (item.minStock ?? 1)) item.inShoppingList = false;
  item.updatedAt = new Date().toISOString();

  const existing = pendingDeltas.get(itemId);
  if (existing) {
    existing.delta += actualDelta;
  } else {
    pendingDeltas.set(itemId, { itemId, delta: actualDelta, origQty: beforeQty });
  }

  saveCachedState(store.data);
  render();

  // 5-second Undo toast (Improvement #3)
  const labelDelta = actualDelta > 0 ? `+${actualDelta}` : `${actualDelta}`;
  showToast(
    nextQty === 0
      ? `「${item.name}」已減至 0，自動加入購物清單`
      : `「${item.name}」存量 ${labelDelta}（現有 ${nextQty}${item.unit || ''}）`,
    {
      onUndo: () => queueStockStep(itemId, -actualDelta),
    }
  );

  // Coalesce rapid taps into 1 single atomic GAS call after 800ms
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(flushDebouncedSteps, 800);
}

async function flushDebouncedSteps() {
  if (pendingDeltas.size === 0) return;
  const adjustments = [...pendingDeltas.values()]
    .filter((entry) => entry.delta !== 0)
    .map((entry) => ({ itemId: entry.itemId, delta: entry.delta }));
  pendingDeltas.clear();

  if (!adjustments.length) return;

  if (getStoredMode() === 'live' && !navigator.onLine) {
    const q = loadPendingQueue();
    q.push(...adjustments);
    savePendingQueue(q);
    render();
    showToast('離線模式：已暫存變更，恢復網絡後自動同步');
    return;
  }

  try {
    store.syncing = true;
    render();
    const fresh = await callApi('batchAdjust', { adjustments });
    store.data = fresh;
  } catch (err) {
    showToast(`同步失敗：${err.message}`);
  } finally {
    store.syncing = false;
    render();
  }
}

async function runMutation(action, payload, successMsg) {
  if (!isAdmin()) {
    showToast('唯讀帳號不可修改資料');
    return null;
  }
  try {
    store.syncing = true;
    render();
    const fresh = await callApi(action, payload);
    store.data = fresh;
    if (successMsg) showToast(successMsg);
    return fresh;
  } catch (err) {
    showToast(`操作失敗：${err.message}`);
    return null;
  } finally {
    store.syncing = false;
    render();
  }
}

/* ======================== BARCODE SCANNER (Hybrid iOS/Android + Multi-Barcode) ======================== */

function playScanFeedback() {
  try {
    navigator.vibrate?.(70);
  } catch {
    // ignore
  }
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1046;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close().catch(() => {});
    }, 110);
  } catch {
    // Audio feedback is optional
  }
}

async function toggleCameraTorch() {
  const track = scannerStream?.getVideoTracks?.()[0];
  if (!track) return;
  try {
    scannerTorchOn = !scannerTorchOn;
    await track.applyConstraints({ advanced: [{ torch: scannerTorchOn }] });
    const btn = document.getElementById('barcode-torch-btn');
    if (btn) btn.classList.toggle('btn-primary', scannerTorchOn);
  } catch {
    scannerTorchOn = false;
    showToast('此鏡頭不支援開啟補光燈');
  }
}

async function startBarcodeScanner() {
  const video = document.getElementById('barcode-video');
  const statusEl = document.getElementById('barcode-status');
  if (!video || !statusEl) return;

  if (!navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = '此瀏覽器不支援即時鏡頭，請使用下方「影相／相簿辨識條碼」或手動輸入。';
    return;
  }

  try {
    scannerStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    video.srcObject = scannerStream;
    await video.play();

    // Try continuous autofocus & detect torch support
    const track = scannerStream.getVideoTracks()[0];
    if (track?.getCapabilities) {
      const caps = track.getCapabilities();
      if (caps.focusMode?.includes?.('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
      if (caps.torch) {
        const torchBtn = document.getElementById('barcode-torch-btn');
        if (torchBtn) torchBtn.style.display = 'inline-flex';
      }
    }

    // Prepare Layer 1 (Native), Layer 2 (Built-in offline EAN), Layer 3 (ZXing async)
    let nativeDetector = null;
    if ('BarcodeDetector' in window) {
      try {
        nativeDetector = new window.BarcodeDetector({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'],
        });
      } catch {
        nativeDetector = null;
      }
    }

    let zxingReader = null;
    loadZxingLibrary().then((ZXing) => {
      if (ZXing && scannerStream) {
        try {
          zxingReader = new ZXing.MultiFormatReader();
        } catch {
          zxingReader = null;
        }
      }
    });

    statusEl.textContent =
      '掃描引擎已就緒（支援 iPhone / Android 離線 EAN-13／EAN-8／UPC 及多格式條碼），請將條碼橫放對準綠線…';

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let busy = false;

    scannerTimer = setInterval(async () => {
      if (!scannerStream || busy || video.readyState < 2 || !video.videoWidth) return;
      busy = true;
      try {
        // Capture full frame scaled down to max 960px wide for fast, sharp decoding
        const scale = Math.min(1, 960 / video.videoWidth);
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const hit = await detectBarcodeFromCanvas(canvas, nativeDetector, zxingReader);
        if (hit && scannerStream) {
          playScanFeedback();
          handleBarcodeResult(hit);
        }
      } catch {
        // ignore single-frame decode error
      } finally {
        busy = false;
      }
    }, 180);
  } catch {
    statusEl.textContent =
      '未能開啟即時鏡頭，請點下方「影相／相簿辨識條碼」或直接手動輸入條碼數字。';
  }
}

function handleBarcodeResult(code) {
  const clean = String(code || '').trim();
  if (!clean) return;
  const targetMode = store.modal?.returnToItem;
  const prevItemDraft = store.modal?.itemDraft;
  stopBarcodeScanner();

  if (targetMode) {
    const updatedBarcodes = addBarcodeEntry(prevItemDraft?.barcodes || prevItemDraft?.barcode, clean, '');
    store.modal = {
      type: 'item',
      item: {
        ...(prevItemDraft || {}),
        barcode: serializeBarcodes(updatedBarcodes),
      },
      barcodes: updatedBarcodes,
      defaultLocationId: prevItemDraft?.locationId,
    };
    render();
    showToast(`已新增條碼 ${clean}（目前共 ${updatedBarcodes.length} 個條碼，可繼續掃描其他牌子）`);
    return;
  }

  const hit = findItemByBarcode(store.data?.items || [], clean);
  store.modal = {
    type: 'scanResult',
    code: clean,
    matchedItemId: hit ? hit.item.id : null,
  };
  render();
}

/* ======================== GOOGLE SIGN-IN (GIS) ======================== */

function mountGoogleSignInButton() {
  const host = document.getElementById('gsi-button-host');
  const { googleClientId, gasApiUrl } = getRuntimeConfig();
  if (!host || !googleClientId || !gasApiUrl) return;

  const initGsi = () => {
    const liveHost = document.getElementById('gsi-button-host');
    if (!liveHost || !window.google?.accounts?.id) return;
    window.google.accounts.id.initialize({
      client_id: googleClientId,
      callback: async (resp) => {
        if (!resp?.credential) return;
        try {
          store.loginError = '';
          store.syncing = true;
          render();
          const data = await loginWithGoogleIdToken(resp.credential);
          store.data = data;
          showToast(`歡迎返嚟，${data.user.name}！`);
        } catch (err) {
          store.loginError = err.message || '登入失敗，請確認帳號在授權白名單內。';
        } finally {
          store.syncing = false;
          render();
        }
      },
    });
    liveHost.innerHTML = '';
    window.google.accounts.id.renderButton(liveHost, {
      theme: store.theme.effective === 'dark' ? 'filled_black' : 'outline',
      size: 'large',
      shape: 'pill',
      text: 'signin_with',
      width: 300,
      locale: 'zh_HK',
    });
  };

  if (window.google?.accounts?.id) {
    initGsi();
    return;
  }

  let script = document.getElementById('gsi-client-script');
  if (!script) {
    script = document.createElement('script');
    script.id = 'gsi-client-script';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }
  script.addEventListener('load', initGsi, { once: true });
}

/* ======================== VIEW RENDERERS ======================== */

function renderLoginScreen() {
  const cfg = getRuntimeConfig();
  const isConfigured = !!(cfg.gasApiUrl && cfg.googleClientId);
  const isDark = store.theme.effective === 'dark';

  const configFormHtml = `
    <form id="login-config-form" style="display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:var(--radius-md);background:var(--bg-canvas);border:1px solid var(--border-hairline);">
      <div class="field-group">
        <label class="field-label" for="cfg-gas-url">GAS Web App API 網址</label>
        <input id="cfg-gas-url" class="field-input" name="gasApiUrl" required placeholder="https://script.google.com/macros/s/.../exec" value="${esc(cfg.gasApiUrl)}" />
      </div>
      <div class="field-group">
        <label class="field-label" for="cfg-client-id">Google OAuth 2.0 Web Client ID</label>
        <input id="cfg-client-id" class="field-input" name="googleClientId" required placeholder="xxxx.apps.googleusercontent.com" value="${esc(cfg.googleClientId)}" />
      </div>
      <button type="submit" class="btn btn-primary btn-sm">儲存設定並前往 Google 登入</button>
    </form>
  `;

  return `
    <main class="login-shell">
      <section class="login-card">
        <div class="login-top-bar">
          <div class="login-head">
            <div class="brand-mark"><img src="./icons/app-icon.svg" alt="家居物品存量系統" /></div>
            <div>
              <h1>家居物品存量系統 v2.0</h1>
              <p>跨地點、雙人即時同步・GitHub Pages PWA ＋ Google Sheet</p>
            </div>
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button type="button" class="btn-icon btn-ghost" data-action="toggle-day-night" title="${isDark ? '切換日間模式' : '切換夜間模式'}" aria-label="切換日夜間模式">
              ${icon(isDark ? 'sun' : 'moon', 17)}
            </button>
            <button type="button" class="btn-icon btn-ghost" data-action="open-appearance" title="配色主題設定" aria-label="配色主題設定">
              ${icon('palette', 17)}
            </button>
          </div>
        </div>

        ${store.loginError ? `<div class="notice-box error">${esc(store.loginError)}</div>` : ''}

        ${
          isConfigured
            ? `
              <div style="display:flex;flex-direction:column;align-items:center;gap:12px;padding:6px 0;">
                <span class="tag ok">${icon('check', 13)} 已記憶連線設定・無需重複填寫</span>
                <p style="margin:0;font-size:0.875rem;color:var(--text-secondary);text-align:center;">
                  請直接以授權 Google 帳號登入：
                </p>
                ${
                  store.syncing
                    ? `<div class="notice-box" style="width:100%;text-align:center;">正在驗證授權並同步屋企存貨…</div>`
                    : `<div id="gsi-button-host" class="gsi-host"></div>`
                }
              </div>

              <div style="text-align:center;padding-top:4px;border-top:1px solid var(--border-subtle);">
                <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-login-config" style="font-size:0.76rem;color:var(--text-muted);">
                  ${store.showConfigPanel ? '收合進階選項' : '更改連線設定 ／ 示範模式'}
                </button>
              </div>

              ${
                store.showConfigPanel
                  ? `
                    ${configFormHtml}
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                      <button type="button" class="btn btn-soft btn-sm" data-action="enter-demo" data-role="admin">
                        ${icon('sparkles', 14)} 示範模式（Admin）
                      </button>
                      <button type="button" class="btn btn-sm" data-action="enter-demo" data-role="readonly">
                        示範模式（唯讀）
                      </button>
                    </div>
                  `
                  : ''
              }
            `
            : `
              <div class="notice-box">
                <strong>首次使用此裝置</strong><br/>
                只需填寫一次 GAS API 網址與 Google Client ID（或打開另一位分享嘅免設定連結），之後每次登入都會直接跳過此步驟。
              </div>

              ${configFormHtml}

              <div class="divider">或者先試用新版功能</div>

              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                <button type="button" class="btn btn-soft" data-action="enter-demo" data-role="admin">
                  ${icon('sparkles', 15)} 示範模式（Admin）
                </button>
                <button type="button" class="btn" data-action="enter-demo" data-role="readonly">
                  示範模式（唯讀）
                </button>
              </div>
            `
        }
      </section>
    </main>
    ${store.modal?.type === 'appearance' ? renderAppearanceModal(store.theme, THEME_MODES, COLOR_SCHEMES) : ''}
  `;
}

function renderInventoryView() {
  const { items, locations, settings } = store.data;
  const activeItems = items.filter((i) => !i.archived);
  const activeLocs = locations.filter((l) => !l.archived);
  const locMap = Object.fromEntries(activeLocs.map((l) => [l.id, l.name]));
  const warnDays = settings?.expiryWarnDays ?? 30;
  const defaultMin = settings?.lowStockDefault ?? 1;

  // Alert counters
  const outCount = activeItems.filter((i) => getStockStatus(i, defaultMin) === 'out').length;
  const lowCount = activeItems.filter((i) => getStockStatus(i, defaultMin) === 'low').length;
  const expiringCount = activeItems.filter((i) => {
    const e = getExpiryInfo(i.earliestExpiryDate, warnDays);
    return e.status === 'expired' || e.status === 'danger' || e.status === 'warn';
  }).length;

  // Filtering
  const q = store.searchQuery.trim().toLowerCase();
  const filtered = activeItems
    .filter((i) => {
      if (store.selectedLocationId !== 'ALL' && i.locationId !== store.selectedLocationId) {
        return false;
      }
      if (store.selectedCategory !== 'ALL' && (i.category || '調味醬料') !== store.selectedCategory) {
        return false;
      }
      if (store.quickFilter === 'LOW') {
        const st = getStockStatus(i, defaultMin);
        if (st !== 'out' && st !== 'low') return false;
      }
      if (store.quickFilter === 'EXPIRING') {
        const e = getExpiryInfo(i.earliestExpiryDate, warnDays);
        if (e.status === 'none' || e.status === 'ok') return false;
      }
      if (q) {
        const hay = `${i.name} ${i.remarks} ${i.category} ${i.barcode} ${locMap[i.locationId] || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      // Sort out-of-stock / low-stock gently or alphabetically by Chinese locale
      return a.name.localeCompare(b.name, 'zh-HK');
    });

  const admin = isAdmin();

  return `
    ${
      settings?.announcement
        ? `<div class="announcement-bar">${icon('alert', 17)}<span>${esc(settings.announcement)}</span></div>`
        : ''
    }

    ${
      outCount + lowCount + expiringCount > 0
        ? `
          <div class="alert-strip">
            ${
              outCount + lowCount > 0
                ? `<button type="button" class="alert-chip ${outCount > 0 ? 'danger' : 'warn'} ${store.quickFilter === 'LOW' ? 'active' : ''}" data-action="toggle-quick-filter" data-filter="LOW">
                    ${icon('alert', 14)} 缺貨 ${outCount} ・ 低存量 ${lowCount}
                  </button>`
                : ''
            }
            ${
              expiringCount > 0
                ? `<button type="button" class="alert-chip warn ${store.quickFilter === 'EXPIRING' ? 'active' : ''}" data-action="toggle-quick-filter" data-filter="EXPIRING">
                    ${icon('calendar', 14)} 即將到期／已過期：${expiringCount} 項
                  </button>`
                : ''
            }
            ${
              store.quickFilter !== 'ALL'
                ? `<button type="button" class="btn btn-sm btn-ghost" data-action="toggle-quick-filter" data-filter="ALL">清除篩選</button>`
                : ''
            }
          </div>
        `
        : ''
    }

    <div class="location-tabs" role="tablist" aria-label="存放地點">
      <button type="button" class="loc-tab ${store.selectedLocationId === 'ALL' ? 'active' : ''}" data-action="select-loc" data-loc="ALL">
        全部地點 <span class="loc-tab-count tabular">${activeItems.length}</span>
      </button>
      ${activeLocs
        .map((loc) => {
          const cnt = activeItems.filter((i) => i.locationId === loc.id).length;
          return `
            <button type="button" class="loc-tab ${store.selectedLocationId === loc.id ? 'active' : ''}" data-action="select-loc" data-loc="${esc(loc.id)}">
              ${esc(loc.name)} <span class="loc-tab-count tabular">${cnt}</span>
            </button>
          `;
        })
        .join('')}
    </div>

    <div class="search-toolbar">
      <div class="search-box">
        ${icon('search', 16)}
        <input
          id="inventory-search"
          class="search-input"
          type="search"
          placeholder="搜尋物品、備註、地點或條碼…"
          value="${esc(store.searchQuery)}"
        />
        ${
          store.searchQuery
            ? `<button type="button" class="search-clear" data-action="clear-search" aria-label="清除搜尋">${icon('x', 15)}</button>`
            : ''
        }
      </div>

      <div class="toolbar-actions">
        <button type="button" class="btn" data-action="open-scanner" title="條碼掃描">
          ${icon('scan', 16)} 掃碼
        </button>
        ${
          admin
            ? `
              <button type="button" class="btn" data-action="open-batch">
                ${icon('layers', 16)} 批量補貨
              </button>
              <button type="button" class="btn btn-soft" data-action="open-templates">
                ${icon('sparkles', 16)} 家庭範本
              </button>
              <button type="button" class="btn btn-primary" data-action="open-add-item">
                ${icon('plus', 16)} 新增物品
              </button>
            `
            : ''
        }
      </div>
    </div>

    <div class="category-pills">
      <button type="button" class="cat-pill ${store.selectedCategory === 'ALL' ? 'active' : ''}" data-action="select-cat" data-cat="ALL">全部分類</button>
      ${CATEGORIES.map(
        (c) =>
          `<button type="button" class="cat-pill ${store.selectedCategory === c ? 'active' : ''}" data-action="select-cat" data-cat="${esc(c)}">${esc(c)}</button>`
      ).join('')}
    </div>

    ${
      filtered.length === 0
        ? `
          <div class="empty-state">
            ${icon('box', 32)}
            <h3>${activeItems.length === 0 ? '呢個櫃位仲未有物品' : '搵唔到符合條件嘅物品'}</h3>
            <p>${
              store.selectedLocationId !== 'ALL' && admin
                ? '你可以用「香港家庭範本」一鍵勾選紙巾、日用品、乾糧，10 秒填滿呢個櫃位！'
                : '試下清除搜尋或切換其他地點／分類。'
            }</p>
            ${
              admin
                ? `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
                    <button type="button" class="btn btn-soft" data-action="open-templates">${icon('sparkles', 15)} 用家庭範本快速建檔</button>
                    <button type="button" class="btn btn-primary" data-action="open-add-item">${icon('plus', 15)} 手動新增物品</button>
                  </div>`
                : ''
            }
          </div>
        `
        : `
          <div class="item-grid">
            ${filtered
              .map((item) => {
                const st = getStockStatus(item, defaultMin);
                const exp = getExpiryInfo(item.earliestExpiryDate, warnDays);
                const locName = locMap[item.locationId] || '未分類地點';
                return `
                  <article class="item-card ${st === 'out' ? 'is-out' : ''}">
                    <div class="item-card-top">
                      <div class="item-info">
                        <div class="item-name-row">
                          <h3 class="item-name">${esc(item.name)}</h3>
                          ${
                            st === 'out'
                              ? `<span class="tag out">缺貨・已入購物清單</span>`
                              : st === 'low'
                                ? `<span class="tag low">低存量 ≤${item.minStock ?? defaultMin}</span>`
                                : ''
                          }
                          ${
                            exp.status === 'expired' || exp.status === 'danger'
                              ? `<span class="tag expiry-danger">${icon('calendar', 12)} ${esc(exp.label)}</span>`
                              : exp.status === 'warn'
                                ? `<span class="tag expiry-warn">${icon('calendar', 12)} ${esc(exp.label)}</span>`
                                : ''
                          }
                        </div>
                        <div class="item-meta">
                          <span class="tag">${esc(locName)}</span>
                          <span class="tag">${esc(item.category || '調味醬料')}</span>
                          ${(() => {
                            const bcs = parseBarcodes(item.barcode);
                            return bcs.length > 0
                              ? `<span class="tag">${icon('scan', 11)} ${bcs.length} 個條碼</span>`
                              : '';
                          })()}
                          ${exp.status === 'ok' ? `<span>到期：${esc(exp.label)}</span>` : ''}
                        </div>
                        ${item.remarks ? `<p class="item-remarks">${esc(item.remarks)}</p>` : ''}
                      </div>
                    </div>

                    <div class="item-card-bottom">
                      <div class="stepper" aria-label="${esc(item.name)} 數量調整">
                        <button
                          type="button"
                          class="step-btn"
                          data-action="step-qty"
                          data-id="${esc(item.id)}"
                          data-delta="-1"
                          aria-label="減少 1"
                          ${!admin || item.quantity <= 0 ? 'disabled' : ''}
                        >−</button>
                        <span class="step-qty tabular">
                          ${item.quantity}<span class="step-unit">${esc(item.unit || '')}</span>
                        </span>
                        <button
                          type="button"
                          class="step-btn"
                          data-action="step-qty"
                          data-id="${esc(item.id)}"
                          data-delta="1"
                          aria-label="增加 1"
                          ${!admin ? 'disabled' : ''}
                        >+</button>
                      </div>

                      ${
                        admin
                          ? `
                            <div class="card-quick-actions">
                              <button
                                type="button"
                                class="icon-action ${item.inShoppingList ? 'pinned' : ''}"
                                data-action="toggle-pin-shop"
                                data-id="${esc(item.id)}"
                                title="${item.inShoppingList ? '從購物清單移除' : '加入購物清單'}"
                              >${icon('cart', 16)}</button>
                              <button
                                type="button"
                                class="icon-action"
                                data-action="open-transfer"
                                data-id="${esc(item.id)}"
                                title="調撥至其他地點"
                                ${item.quantity <= 0 ? 'disabled' : ''}
                              >${icon('transfer', 16)}</button>
                              <button
                                type="button"
                                class="icon-action"
                                data-action="open-edit-item"
                                data-id="${esc(item.id)}"
                                title="編輯物品資料"
                              >${icon('edit', 16)}</button>
                            </div>
                          `
                          : `<span style="font-size:0.74rem;color:var(--text-muted);">唯讀</span>`
                      }
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>
        `
    }
  `;
}

function renderShoppingView() {
  const { items, locations, settings } = store.data;
  const locMap = Object.fromEntries(locations.map((l) => [l.id, l.name]));
  const list = computeShoppingList(items, settings?.lowStockDefault ?? 1);
  const admin = isAdmin();

  return `
    <div class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">待補貨／購物清單（${list.length} 項）</h2>
          <p class="panel-subtitle">存量歸 0 或低於安全存量門檻會自動顯示於此，無需刪除原物品</p>
        </div>
        ${
          admin && list.length > 0
            ? `<button type="button" class="btn btn-primary btn-sm" data-action="buy-all-shopping">
                ${icon('check', 15)} 全部已買入庫
              </button>`
            : ''
        }
      </div>

      ${
        list.length === 0
          ? `
            <div class="empty-state" style="border:none;padding:24px 8px;">
              ${icon('check', 30)}
              <h3>屋企物資非常充足！</h3>
              <p>暫時未有缺貨或低於安全存量門檻的物品。你亦可以喺存貨頁點選購物車圖示手動加入清單。</p>
            </div>
          `
          : list
              .map((item) => {
                const planned = store.buyQtyDraft[item.id] ?? item.suggestedBuy;
                return `
                  <div class="shopping-row">
                    <div class="shopping-row-left">
                      <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                        <strong>${esc(item.name)}</strong>
                        <span class="tag ${item.stockStatus === 'out' ? 'out' : item.stockStatus === 'low' ? 'low' : ''}">
                          ${esc(item.reason)}
                        </span>
                      </div>
                      <div class="item-meta">
                        <span>${esc(locMap[item.locationId] || '')}</span>
                        <span>・現有 <strong class="tabular">${item.quantity}${esc(item.unit)}</strong></span>
                        ${item.remarks ? `<span>・${esc(item.remarks)}</span>` : ''}
                      </div>
                    </div>

                    ${
                      admin
                        ? `
                          <div class="shopping-row-actions">
                            <input
                              type="number"
                              min="1"
                              class="buy-qty-input tabular"
                              value="${planned}"
                              data-action="shop-qty-change"
                              data-id="${esc(item.id)}"
                              aria-label="購買數量"
                            />
                            <button
                              type="button"
                              class="btn btn-primary btn-sm"
                              data-action="buy-one-shopping"
                              data-id="${esc(item.id)}"
                            >
                              ${icon('check', 14)} 已買 +${planned}
                            </button>
                            ${
                              item.stockStatus === 'ok'
                                ? `<button type="button" class="icon-action" data-action="toggle-pin-shop" data-id="${esc(item.id)}" title="移除標記">${icon('x', 15)}</button>`
                                : ''
                            }
                          </div>
                        `
                        : ''
                    }
                  </div>
                `;
              })
              .join('')
      }
    </div>
  `;
}

function renderHistoryView() {
  const { auditLogs, items } = store.data;
  const analytics = computeConsumptionAnalytics(auditLogs, items);
  const maxConsumed = Math.max(1, ...(analytics.topConsumed.map((x) => x.count) || [1]));
  const maxRestocked = Math.max(1, ...(analytics.topRestocked.map((x) => x.count) || [1]));

  const uniqueActors = [...new Set(auditLogs.map((l) => l.userName || l.userEmail).filter(Boolean))];
  const lq = store.logSearch.trim().toLowerCase();

  const filteredLogs = auditLogs.filter((l) => {
    const actor = l.userName || l.userEmail;
    if (store.logUserFilter !== 'ALL' && actor !== store.logUserFilter) return false;
    if (store.logActionFilter !== 'ALL' && l.action !== store.logActionFilter) return false;
    if (lq) {
      const hay = `${l.itemName} ${l.locationName} ${l.details} ${actor}`.toLowerCase();
      if (!hay.includes(lq)) return false;
    }
    return true;
  });

  const formatTime = (iso) => {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat('zh-HK', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(iso));
    } catch {
      return iso.slice(0, 16).replace('T', ' ');
    }
  };

  return `
    <div class="stat-row">
      <div class="stat-card">
        <div class="stat-label">現存物品款式</div>
        <div class="stat-value tabular">${analytics.activeItemCount}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">總存貨件數</div>
        <div class="stat-value tabular">${analytics.totalUnits}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">累計補貨件數</div>
        <div class="stat-value tabular" style="color:var(--ok-text);">+${analytics.totalRestocked}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">累計消耗件數</div>
        <div class="stat-value tabular" style="color:var(--danger-text);">−${analytics.totalConsumed}</div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;">
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">高頻消耗排行</h2>
            <p class="panel-subtitle">根據歷史扣減紀錄統計</p>
          </div>
        </div>
        ${
          analytics.topConsumed.length === 0
            ? `<p class="panel-subtitle">暫未有消耗紀錄</p>`
            : `<div class="bar-list">
                ${analytics.topConsumed
                  .map(
                    (row) => `
                    <div class="bar-item">
                      <div class="bar-label-row">
                        <span>${esc(row.name)}</span>
                        <strong class="tabular">−${row.count}</strong>
                      </div>
                      <div class="bar-track"><div class="bar-fill outflow" style="width:${Math.round((row.count / maxConsumed) * 100)}%"></div></div>
                    </div>
                  `
                  )
                  .join('')}
              </div>`
        }
      </section>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">最常補貨排行 & 協作統計</h2>
            <p class="panel-subtitle">
              ${analytics.userActivity.map((u) => `${esc(u.name)} ${u.count} 次`).join(' ・ ')}
            </p>
          </div>
        </div>
        ${
          analytics.topRestocked.length === 0
            ? `<p class="panel-subtitle">暫未有補貨紀錄</p>`
            : `<div class="bar-list">
                ${analytics.topRestocked
                  .map(
                    (row) => `
                    <div class="bar-item">
                      <div class="bar-label-row">
                        <span>${esc(row.name)}</span>
                        <strong class="tabular">+${row.count}</strong>
                      </div>
                      <div class="bar-track"><div class="bar-fill" style="width:${Math.round((row.count / maxRestocked) * 100)}%"></div></div>
                    </div>
                  `
                  )
                  .join('')}
              </div>`
        }
      </section>
    </div>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">結構化操作紀錄（${filteredLogs.length} / ${auditLogs.length}）</h2>
          <p class="panel-subtitle">完整保留原 v1.3 歷史與新版所有變動</p>
        </div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
        <input id="log-search-input" class="field-input" style="flex:1;min-width:180px;" placeholder="搜尋紀錄關鍵字…" value="${esc(store.logSearch)}" />
        <select id="log-user-filter" class="field-select" style="width:auto;min-width:140px;">
          <option value="ALL">全部使用者</option>
          ${uniqueActors.map((a) => `<option value="${esc(a)}" ${store.logUserFilter === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
        </select>
        <select id="log-action-filter" class="field-select" style="width:auto;min-width:140px;">
          <option value="ALL">全部動作</option>
          <option value="UPDATE_STOCK" ${store.logActionFilter === 'UPDATE_STOCK' ? 'selected' : ''}>更新存量</option>
          <option value="ADD_ITEM" ${store.logActionFilter === 'ADD_ITEM' ? 'selected' : ''}>新增物品</option>
          <option value="TRANSFER" ${store.logActionFilter === 'TRANSFER' ? 'selected' : ''}>跨櫃調撥</option>
          <option value="ARCHIVE_ITEM" ${store.logActionFilter === 'ARCHIVE_ITEM' ? 'selected' : ''}>移入回收筒</option>
          <option value="CREATE_LOCATION" ${store.logActionFilter === 'CREATE_LOCATION' ? 'selected' : ''}>建立地點</option>
        </select>
      </div>

      <div class="log-list">
        ${filteredLogs
          .slice(0, 120)
          .map((l) => {
            const deltaClass = l.delta > 0 ? 'plus' : l.delta < 0 ? 'minus' : 'neutral';
            const deltaText =
              typeof l.delta === 'number' && l.delta !== 0
                ? `${l.delta > 0 ? '+' : ''}${l.delta}`
                : l.action;
            return `
              <div class="log-row">
                <div>
                  <div>${esc(l.details)}</div>
                  <div class="log-meta">
                    ${esc(formatTime(l.timestamp))} ・ ${esc(l.userName || l.userEmail)}
                    ${l.locationName ? `・ ${esc(l.locationName)}` : ''}
                  </div>
                </div>
                <span class="delta-badge ${deltaClass} tabular">${esc(deltaText)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

function renderSettingsView() {
  const { locations, items, settings, users, user } = store.data;
  const archivedItems = items.filter((i) => i.archived);
  const cfg = getRuntimeConfig();
  const admin = isAdmin();
  const mode = getStoredMode();

  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">外觀、日夜間模式與配色主題</h2>
          <p class="panel-subtitle">個人裝置偏好即時套用並自動儲存（不會影響另一位使用者的外觀）</p>
        </div>
      </div>
      ${renderAppearanceControls(store.theme, THEME_MODES, COLOR_SCHEMES)}
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">存放地點管理（防誤刪保護）</h2>
          <p class="panel-subtitle">仍有存貨的地點禁止直接刪除，避免誤清空屋企資料</p>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
        ${locations
          .filter((l) => !l.archived)
          .map((loc) => {
            const cnt = items.filter((i) => !i.archived && i.locationId === loc.id).length;
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border-hairline);border-radius:var(--radius-md);background:var(--bg-canvas);">
                <div>
                  <strong>${esc(loc.name)}</strong>
                  <span class="tag" style="margin-left:6px;">${cnt} 項物品</span>
                </div>
                ${
                  admin
                    ? `<div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-sm" data-action="rename-loc" data-id="${esc(loc.id)}" data-name="${esc(loc.name)}">改名</button>
                        <button type="button" class="btn btn-sm btn-danger-soft" data-action="delete-loc" data-id="${esc(loc.id)}" data-name="${esc(loc.name)}" ${cnt > 0 ? 'disabled title="請先移走此地點物品"' : ''}>刪除</button>
                      </div>`
                    : ''
                }
              </div>
            `;
          })
          .join('')}
      </div>

      ${
        admin
          ? `<form id="add-location-form" style="display:flex;gap:8px;">
              <input class="field-input" name="name" required placeholder="新增地點名稱（例如：雪櫃冷凍格、洗手間鏡櫃）" />
              <button type="submit" class="btn btn-primary">${icon('plus', 15)} 新增地點</button>
            </form>`
          : ''
      }
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">軟刪除回收筒（${archivedItems.length}）</h2>
          <p class="panel-subtitle">誤刪物品會先放喺度，隨時一鍵還原</p>
        </div>
      </div>
      ${
        archivedItems.length === 0
          ? `<p class="panel-subtitle">回收筒目前是空的。</p>`
          : `<div style="display:flex;flex-direction:column;gap:8px;">
              ${archivedItems
                .map(
                  (it) => `
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border-hairline);border-radius:var(--radius-md);">
                    <div>
                      <strong>${esc(it.name)}</strong>
                      <div class="log-meta">最後數量：${it.quantity}${esc(it.unit)}</div>
                    </div>
                    ${
                      admin
                        ? `<div style="display:flex;gap:6px;">
                            <button type="button" class="btn btn-sm btn-soft" data-action="restore-item" data-id="${esc(it.id)}">${icon('restore', 14)} 還原</button>
                            <button type="button" class="btn btn-sm btn-danger-soft" data-action="purge-item" data-id="${esc(it.id)}" data-name="${esc(it.name)}">永久刪除</button>
                          </div>`
                        : ''
                    }
                  </div>
                `
                )
                .join('')}
            </div>`
      }
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">系統通告與提醒門檻</h2>
          <p class="panel-subtitle">修改後同步儲存於 Google Sheet 的 Settings 工作表</p>
        </div>
      </div>
      <form id="settings-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="field-group">
          <label class="field-label" for="s-app-name">系統名稱</label>
          <input id="s-app-name" class="field-input" name="appName" value="${esc(settings.appName)}" ${!admin ? 'disabled' : ''} />
        </div>
        <div class="field-group">
          <label class="field-label" for="s-announcement">頂部系統通告（留空則隱藏）</label>
          <textarea id="s-announcement" class="field-textarea" name="announcement" ${!admin ? 'disabled' : ''}>${esc(settings.announcement)}</textarea>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="s-low-default">預設低存量門檻</label>
            <input id="s-low-default" class="field-input tabular" type="number" min="0" name="lowStockDefault" value="${esc(settings.lowStockDefault ?? 1)}" ${!admin ? 'disabled' : ''} />
          </div>
          <div class="field-group">
            <label class="field-label" for="s-exp-days">到期日提前提醒天數</label>
            <input id="s-exp-days" class="field-input tabular" type="number" min="1" name="expiryWarnDays" value="${esc(settings.expiryWarnDays ?? 30)}" ${!admin ? 'disabled' : ''} />
          </div>
        </div>
        ${admin ? `<div><button type="submit" class="btn btn-primary">儲存系統設定</button></div>` : ''}
      </form>
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">一鍵備份匯出與本機匯入</h2>
          <p class="panel-subtitle">匯出的 .xlsx 包含與原版相容的 5 個工作表（User / Locations / Inventory / Settings / AuditLog）</p>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" class="btn btn-primary" data-action="export-xlsx">${icon('download', 16)} 下載 Excel (.xlsx 5表)</button>
        <button type="button" class="btn" data-action="export-json">${icon('download', 16)} 下載 JSON 備份</button>
        ${
          mode === 'demo'
            ? `<label class="btn btn-soft" style="cursor:pointer;">
                ${icon('upload', 16)} 匯入本地 seed_data.json 預覽
                <input type="file" accept="application/json" id="import-json-input" hidden />
              </label>`
            : ''
        }
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">授權白名單與連線設定</h2>
          <p class="panel-subtitle">目前身分：${esc(user.name)}（${esc(user.email)}・${user.role === 'admin' ? 'Admin 管理員' : '唯讀 Readonly'}）</p>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;">
        ${(users || [])
          .map(
            (u) =>
              `<span class="tag">${esc(u.name)} (${esc(u.email)})・<strong>${u.role === 'admin' ? 'Admin' : 'Readonly'}</strong></span>`
          )
          .join('')}
      </div>

      <form id="settings-conn-form" style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px;">
        <div class="field-group">
          <label class="field-label" for="sc-gas">GAS Web App API 網址</label>
          <input id="sc-gas" class="field-input" name="gasApiUrl" value="${esc(cfg.gasApiUrl)}" placeholder="https://script.google.com/macros/s/.../exec" />
        </div>
        <div class="field-group">
          <label class="field-label" for="sc-client">Google OAuth Client ID</label>
          <input id="sc-client" class="field-input" name="googleClientId" value="${esc(cfg.googleClientId)}" placeholder="xxxx.apps.googleusercontent.com" />
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button type="submit" class="btn btn-soft">更新連線設定</button>
          ${
            cfg.gasApiUrl && cfg.googleClientId
              ? `<button type="button" class="btn btn-primary" data-action="copy-magic-link">${icon('sparkles', 15)} 複製免設定登入連結（給另一位／新裝置）</button>`
              : ''
          }
          ${
            mode === 'demo'
              ? `<button type="button" class="btn" data-action="reset-demo">重設示範資料</button>`
              : `<button type="button" class="btn" data-action="run-migrate" ${!admin ? 'disabled' : ''}>執行 v2.0 欄位檢查／升級</button>`
          }
          <button type="button" class="btn btn-danger-soft" data-action="logout" style="margin-left:auto;">${icon('logout', 15)} 登出 / 切換帳號</button>
        </div>
      </form>
    </section>
  `;
}

function renderMainShell() {
  const { settings, user, items } = store.data;
  const shopCount = computeShoppingList(items, settings?.lowStockDefault ?? 1).length;
  const mode = getStoredMode();
  const pendingCount = loadPendingQueue().length;

  let syncClass = '';
  let syncText = '已同步';
  let syncIcon = 'cloud';
  if (mode === 'demo') {
    syncClass = 'demo';
    syncText = '展示模式';
    syncIcon = 'sparkles';
  } else if (!store.online) {
    syncClass = 'offline';
    syncText = pendingCount > 0 ? `離線（待同步 ${pendingCount}）` : '離線快取';
    syncIcon = 'wifiOff';
  } else if (store.syncing) {
    syncClass = 'syncing';
    syncText = '同步中…';
    syncIcon = 'refresh';
  }

  let viewHtml = '';
  if (store.activeTab === 'inventory') viewHtml = renderInventoryView();
  if (store.activeTab === 'shopping') viewHtml = renderShoppingView();
  if (store.activeTab === 'history') viewHtml = renderHistoryView();
  if (store.activeTab === 'settings') viewHtml = renderSettingsView();

  let modalHtml = '';
  if (store.modal?.type === 'item') modalHtml = renderItemModal(store.modal, store.data);
  if (store.modal?.type === 'batch') modalHtml = renderBatchRestockModal(store.modal, store.data);
  if (store.modal?.type === 'transfer') modalHtml = renderTransferModal(store.modal, store.data);
  if (store.modal?.type === 'templates') modalHtml = renderTemplateModal(store.modal, store.data);
  if (store.modal?.type === 'scanner') modalHtml = renderBarcodeModal(store.modal);
  if (store.modal?.type === 'scanResult') {
    modalHtml = renderScanResultModal(store.modal, store.data, isAdmin());
  }
  if (store.modal?.type === 'appearance') {
    modalHtml = renderAppearanceModal(store.theme, THEME_MODES, COLOR_SCHEMES);
  }

  const isDark = store.theme.effective === 'dark';

  const navItems = [
    { id: 'inventory', label: '存貨', iconName: 'box', badge: 0 },
    { id: 'shopping', label: '購物清單', iconName: 'cart', badge: shopCount },
    { id: 'history', label: '紀錄統計', iconName: 'history', badge: 0 },
    { id: 'settings', label: '設定備份', iconName: 'settings', badge: 0 },
  ];

  return `
    <div class="app-shell">
      <aside class="sidebar" aria-label="主導覽列">
        <div class="sidebar-brand">
          <div class="brand-mark"><img src="./icons/app-icon.svg" alt="" /></div>
          <div class="sidebar-brand-text">
            <h1>${esc(settings.appName || '家居物品存量系統 v2.0')}</h1>
            <p>Google Sheet 即時同步</p>
          </div>
        </div>

        <nav class="sidebar-nav">
          ${navItems
            .map(
              (n) => `
              <button type="button" class="sidebar-btn ${store.activeTab === n.id ? 'active' : ''}" data-nav="${n.id}" title="${n.label}">
                <span class="sidebar-btn-left">${icon(n.iconName, 18)}<span>${n.label}</span></span>
                ${n.badge > 0 ? `<span class="sidebar-count tabular">${n.badge}</span>` : ''}
              </button>
            `
            )
            .join('')}
        </nav>

        <div class="sidebar-user">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span class="sidebar-user-name">${esc(user.name)}</span>
            <span class="role-pill ${user.role}">${user.role === 'admin' ? 'Admin' : '唯讀'}</span>
          </div>
          <span class="sidebar-user-email">${esc(user.email)}</span>
        </div>
      </aside>

      <div class="main-column">
        <header class="topbar">
          <div class="topbar-left">
            <div class="brand-mark"><img src="./icons/app-icon.svg" alt="" /></div>
            <div class="topbar-title-group">
              <h1 class="topbar-title">${esc(settings.appName || '家居物品存量系統 v2.0')}</h1>
              <div class="topbar-sub">
                <span>${esc(user.name)}</span>
                <span class="role-pill ${user.role}">${user.role === 'admin' ? 'Admin' : '唯讀'}</span>
              </div>
            </div>
          </div>

          <div class="topbar-right">
            <span class="sync-chip ${syncClass}" title="${esc(syncText)}">${icon(syncIcon, 14)}<span class="sync-chip-text">${esc(syncText)}</span></span>
            <button type="button" class="btn-icon btn" data-action="toggle-day-night" title="${isDark ? '切換日間模式' : '切換夜間模式'}" aria-label="切換日夜間模式">
              ${icon(isDark ? 'sun' : 'moon', 16)}
            </button>
            <button type="button" class="btn-icon btn" data-action="open-appearance" title="選擇配色主題" aria-label="選擇配色主題">
              ${icon('palette', 16)}
            </button>
            <button type="button" class="btn-icon btn" data-action="refresh" title="重新整理最新資料" aria-label="重新整理">
              ${icon('refresh', 16)}
            </button>
          </div>
        </header>

        <main class="content-container">
          ${viewHtml}
        </main>
      </div>

      <nav class="bottom-nav" aria-label="手機底部導覽列">
        ${navItems
          .map(
            (n) => `
            <button type="button" class="nav-item ${store.activeTab === n.id ? 'active' : ''}" data-nav="${n.id}">
              ${icon(n.iconName, 20)}
              <span>${n.label}</span>
              ${n.badge > 0 ? `<span class="nav-badge tabular">${n.badge}</span>` : ''}
            </button>
          `
          )
          .join('')}
      </nav>
    </div>
    ${modalHtml}
  `;
}

/* ======================== EVENT BINDING ======================== */

function bindEvents() {
  // Navigation
  appEl.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.activeTab = btn.getAttribute('data-nav');
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  // Modal backdrop close
  appEl.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target === el || el.tagName === 'BUTTON') {
        closeModal();
      }
    });
  });

  // Search inputs (preserve focus cleanly)
  const invSearch = document.getElementById('inventory-search');
  if (invSearch) {
    invSearch.addEventListener('input', (e) => {
      store.searchQuery = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const again = document.getElementById('inventory-search');
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    });
  }

  const logSearch = document.getElementById('log-search-input');
  if (logSearch) {
    logSearch.addEventListener('input', (e) => {
      store.logSearch = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const again = document.getElementById('log-search-input');
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    });
  }

  document.getElementById('log-user-filter')?.addEventListener('change', (e) => {
    store.logUserFilter = e.target.value;
    render();
  });
  document.getElementById('log-action-filter')?.addEventListener('change', (e) => {
    store.logActionFilter = e.target.value;
    render();
  });

  // Delegated click actions
  appEl.querySelectorAll('[data-action]').forEach((el) => {
    const act = el.getAttribute('data-action');
    if (el.tagName === 'SELECT' || el.tagName === 'INPUT') return;

    el.addEventListener('click', async () => {
      if (act === 'toggle-day-night') {
        const nextMode = store.theme.effective === 'dark' ? 'light' : 'dark';
        store.theme = applyThemeToDocument(saveThemePrefs({ ...store.theme, mode: nextMode }));
        render();
        showToast(nextMode === 'dark' ? '已切換至夜間模式' : '已切換至日間模式', { duration: 2200 });
      } else if (act === 'open-appearance') {
        store.modal = { type: 'appearance' };
        render();
      } else if (act === 'set-theme-mode') {
        const nextMode = el.getAttribute('data-mode') || 'system';
        store.theme = applyThemeToDocument(saveThemePrefs({ ...store.theme, mode: nextMode }));
        render();
      } else if (act === 'set-color-scheme') {
        const nextScheme = el.getAttribute('data-scheme') || 'sage';
        store.theme = applyThemeToDocument(saveThemePrefs({ ...store.theme, scheme: nextScheme }));
        const found = COLOR_SCHEMES.find((s) => s.id === nextScheme);
        render();
        if (found) showToast(`已套用「${found.label}」配色主題`, { duration: 2200 });
      } else if (act === 'copy-magic-link') {
        const url = buildMagicSetupUrl();
        if (!url) {
          showToast('請先填妥 GAS 網址與 Client ID');
        } else if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(url);
          showToast('已複製免設定登入連結！傳給另一位或在新手機打開即可直接 Google 登入');
        } else {
          window.prompt('請複製以下免設定登入連結：', url);
        }
      } else if (act === 'toggle-login-config') {
        store.showConfigPanel = !store.showConfigPanel;
        render();
      } else if (act === 'enter-demo') {
        const role = el.getAttribute('data-role') || 'admin';
        store.data = startDemoMode(role, false);
        store.activeTab = 'inventory';
        render();
        showToast(role === 'admin' ? '已進入示範模式（Admin 管理員）' : '已進入示範模式（唯讀）');
      } else if (act === 'select-loc') {
        store.selectedLocationId = el.getAttribute('data-loc');
        render();
      } else if (act === 'select-cat') {
        store.selectedCategory = el.getAttribute('data-cat');
        render();
      } else if (act === 'toggle-quick-filter') {
        const f = el.getAttribute('data-filter');
        store.quickFilter = store.quickFilter === f ? 'ALL' : f;
        render();
      } else if (act === 'clear-search') {
        store.searchQuery = '';
        render();
      } else if (act === 'step-qty') {
        queueStockStep(el.getAttribute('data-id'), Number(el.getAttribute('data-delta')));
      } else if (act === 'toggle-pin-shop') {
        const id = el.getAttribute('data-id');
        const it = store.data.items.find((i) => i.id === id);
        if (it) {
          await runMutation(
            'toggleShoppingList',
            { itemId: id, inShoppingList: !it.inShoppingList },
            !it.inShoppingList ? `已將「${it.name}」加入購物清單` : `已從購物清單移除「${it.name}」`
          );
        }
      } else if (act === 'open-add-item') {
        store.modal = {
          type: 'item',
          defaultLocationId:
            store.selectedLocationId !== 'ALL'
              ? store.selectedLocationId
              : store.data.locations[0]?.id,
        };
        render();
      } else if (act === 'open-edit-item') {
        const it = store.data.items.find((i) => i.id === el.getAttribute('data-id'));
        if (it) {
          store.modal = { type: 'item', item: { ...it } };
          render();
        }
      } else if (act === 'archive-from-modal') {
        const id = el.getAttribute('data-id');
        closeModal();
        await runMutation('archiveItem', { itemId: id }, '已移入回收筒（可於設定頁隨時還原）');
      } else if (act === 'open-batch') {
        store.modal = {
          type: 'batch',
          locationId: store.selectedLocationId,
          draft: {},
          note: '',
        };
        render();
      } else if (act === 'batch-step') {
        const id = el.getAttribute('data-id');
        const delta = Number(el.getAttribute('data-delta'));
        const orig = store.data.items.find((i) => i.id === id);
        const cur = store.modal.draft[id] !== undefined ? store.modal.draft[id] : Number(orig?.quantity || 0);
        store.modal.draft[id] = Math.max(0, cur + delta);
        render();
      } else if (act === 'commit-batch') {
        const adjustments = Object.entries(store.modal.draft)
          .map(([itemId, newQuantity]) => {
            const orig = store.data.items.find((i) => i.id === itemId);
            if (!orig || Number(newQuantity) === Number(orig.quantity)) return null;
            return { itemId, newQuantity: Number(newQuantity), note: store.modal.note || '批量補貨' };
          })
          .filter(Boolean);
        closeModal();
        if (adjustments.length) {
          await runMutation('batchAdjust', { adjustments }, `已批量更新 ${adjustments.length} 項存貨`);
        }
      } else if (act === 'open-transfer') {
        store.modal = { type: 'transfer', itemId: el.getAttribute('data-id') };
        render();
      } else if (act === 'open-templates') {
        store.modal = {
          type: 'templates',
          locationId:
            store.selectedLocationId !== 'ALL'
              ? store.selectedLocationId
              : store.data.locations[1]?.id || store.data.locations[0]?.id,
          selected: [],
        };
        render();
      } else if (act === 'tpl-toggle') {
        const key = el.getAttribute('data-key');
        const set = new Set(store.modal.selected || []);
        if (set.has(key)) set.delete(key);
        else set.add(key);
        store.modal.selected = [...set];
        render();
      } else if (act === 'tpl-commit') {
        const locId = store.modal.locationId;
        const payloadItems = (store.modal.selected || []).map((key) => {
          const [gIdx, iIdx] = key.split(':').map(Number);
          const group = HK_STARTER_TEMPLATES[gIdx];
          const tpl = group.items[iIdx];
          return { ...tpl, category: group.category, locationId: locId };
        });
        closeModal();
        if (payloadItems.length) {
          await runMutation(
            'batchAddItems',
            { items: payloadItems },
            `已從香港家庭範本批次新增 ${payloadItems.length} 項物品`
          );
        }
      } else if (act === 'open-scanner') {
        store.modal = { type: 'scanner', returnToItem: false };
        render();
        startBarcodeScanner();
      } else if (act === 'toggle-torch') {
        await toggleCameraTorch();
      } else if (act === 'scan-into-item') {
        const form = document.getElementById('item-form');
        const fd = form ? Object.fromEntries(new FormData(form).entries()) : {};
        const currentBarcodes = Array.isArray(store.modal?.barcodes)
          ? store.modal.barcodes
          : parseBarcodes(fd.barcode);
        store.modal = {
          type: 'scanner',
          returnToItem: true,
          itemDraft: {
            ...fd,
            inShoppingList: fd.inShoppingList === 'on',
            barcodes: currentBarcodes,
          },
        };
        render();
        startBarcodeScanner();
      } else if (act === 'add-item-barcode') {
        const form = document.getElementById('item-form');
        const fd = form ? Object.fromEntries(new FormData(form).entries()) : {};
        const codeInput = document.getElementById('f-new-barcode-code');
        const labelInput = document.getElementById('f-new-barcode-label');
        const codeVal = String(codeInput?.value || '').trim();
        const labelVal = String(labelInput?.value || '').trim();
        if (!codeVal) {
          showToast('請先輸入或掃描條碼數字');
          codeInput?.focus();
          return;
        }
        const current = Array.isArray(store.modal?.barcodes)
          ? store.modal.barcodes
          : parseBarcodes(fd.barcode);
        const updated = addBarcodeEntry(current, codeVal, labelVal);
        store.modal = {
          ...store.modal,
          item: {
            ...(store.modal?.item || {}),
            ...fd,
            inShoppingList: fd.inShoppingList === 'on',
            barcode: serializeBarcodes(updated),
          },
          barcodes: updated,
          draftBarcodeCode: '',
          draftBarcodeLabel: '',
        };
        render();
      } else if (act === 'remove-item-barcode') {
        const form = document.getElementById('item-form');
        const fd = form ? Object.fromEntries(new FormData(form).entries()) : {};
        const targetCode = el.getAttribute('data-code');
        const current = Array.isArray(store.modal?.barcodes)
          ? store.modal.barcodes
          : parseBarcodes(fd.barcode);
        const updated = current.filter((e) => e.code !== targetCode);
        store.modal = {
          ...store.modal,
          item: {
            ...(store.modal?.item || {}),
            ...fd,
            inShoppingList: fd.inShoppingList === 'on',
            barcode: serializeBarcodes(updated),
          },
          barcodes: updated,
        };
        render();
      } else if (act === 'scan-quick-step') {
        const id = el.getAttribute('data-id');
        const delta = Number(el.getAttribute('data-delta'));
        queueStockStep(id, delta);
      } else if (act === 'create-item-from-scan') {
        const code = el.getAttribute('data-code') || '';
        const list = addBarcodeEntry([], code, '');
        store.modal = {
          type: 'item',
          prefillBarcode: code,
          barcodes: list,
          defaultLocationId:
            store.selectedLocationId !== 'ALL'
              ? store.selectedLocationId
              : store.data.locations[0]?.id,
        };
        render();
      } else if (act === 'buy-one-shopping') {
        const id = el.getAttribute('data-id');
        const it = store.data.items.find((i) => i.id === id);
        if (!it) return;
        const list = computeShoppingList(store.data.items, store.data.settings?.lowStockDefault ?? 1);
        const match = list.find((x) => x.id === id);
        const delta = Number(store.buyQtyDraft[id] ?? match?.suggestedBuy ?? 1);
        await runMutation(
          'batchAdjust',
          { adjustments: [{ itemId: id, delta, inShoppingList: false, note: '購物清單入庫' }] },
          `「${it.name}」已補貨 +${delta}${it.unit || ''}`
        );
      } else if (act === 'buy-all-shopping') {
        const list = computeShoppingList(store.data.items, store.data.settings?.lowStockDefault ?? 1);
        const adjustments = list.map((it) => ({
          itemId: it.id,
          delta: Number(store.buyQtyDraft[it.id] ?? it.suggestedBuy),
          inShoppingList: false,
          note: '購物清單批次入庫',
        }));
        if (adjustments.length) {
          await runMutation('batchAdjust', { adjustments }, `已將 ${adjustments.length} 項物資全部補貨入庫！`);
        }
      } else if (act === 'rename-loc') {
        const id = el.getAttribute('data-id');
        const oldName = el.getAttribute('data-name');
        const nextName = window.prompt('輸入新的地點名稱：', oldName);
        if (nextName && nextName.trim() && nextName.trim() !== oldName) {
          await runMutation('updateLocation', { location: { id, name: nextName.trim() } }, `已改名為「${nextName.trim()}」`);
        }
      } else if (act === 'delete-loc') {
        const id = el.getAttribute('data-id');
        const name = el.getAttribute('data-name');
        if (window.confirm(`確定刪除空地點「${name}」嗎？`)) {
          await runMutation('deleteLocation', { location: { id } }, `已刪除地點「${name}」`);
        }
      } else if (act === 'restore-item') {
        await runMutation('restoreItem', { itemId: el.getAttribute('data-id') }, '已從回收筒還原物品');
      } else if (act === 'purge-item') {
        const name = el.getAttribute('data-name');
        if (window.confirm(`確定永久刪除「${name}」嗎？此操作無法復原。`)) {
          await runMutation('purgeItem', { itemId: el.getAttribute('data-id') }, `已永久刪除「${name}」`);
        }
      } else if (act === 'export-xlsx') {
        downloadXlsxBackup(store.data);
        showToast('已下載 5 工作表 Excel (.xlsx) 備份');
      } else if (act === 'export-json') {
        downloadJsonBackup(store.data);
        showToast('已下載 JSON 完整備份');
      } else if (act === 'refresh') {
        try {
          store.syncing = true;
          render();
          await flushOfflineQueue();
          store.data = await callApi('bootstrap');
          showToast('已同步最新資料');
        } catch (err) {
          showToast(`無法連線同步：${err.message}`);
        } finally {
          store.syncing = false;
          render();
        }
      } else if (act === 'run-migrate') {
        await runMutation('migrate', {}, '已完成 Google Sheet v2.0 欄位檢查與無痛升級');
      } else if (act === 'reset-demo') {
        store.data = startDemoMode(store.data.user.role, true);
        render();
        showToast('已重設示範資料');
      } else if (act === 'logout') {
        clearSession();
        store.data = null;
        store.modal = null;
        render();
      }
    });
  });

  // Select / Input inside modals & shopping
  appEl.querySelector('[data-action="batch-filter-loc"]')?.addEventListener('change', (e) => {
    store.modal.locationId = e.target.value;
    render();
  });
  appEl.querySelector('[data-action="batch-note-input"]')?.addEventListener('input', (e) => {
    store.modal.note = e.target.value;
  });
  appEl.querySelector('[data-action="tpl-loc-change"]')?.addEventListener('change', (e) => {
    store.modal.locationId = e.target.value;
  });
  appEl.querySelectorAll('[data-action="shop-qty-change"]').forEach((inp) => {
    inp.addEventListener('change', (e) => {
      const id = inp.getAttribute('data-id');
      store.buyQtyDraft[id] = Math.max(1, Number(e.target.value || 1));
      render();
    });
  });

  // Forms
  document.getElementById('login-config-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    saveRuntimeConfig({
      gasApiUrl: fd.get('gasApiUrl'),
      googleClientId: fd.get('googleClientId'),
    });
    store.showConfigPanel = false;
    store.loginError = '';
    render();
    showToast('已儲存連線設定');
  });

  document.getElementById('item-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    // Include any barcode currently typed in the quick-add input even if user forgot to click "+ 加入"
    let entries = Array.isArray(store.modal?.barcodes)
      ? store.modal.barcodes
      : parseBarcodes(fd.get('barcode'));
    const pendingCode = String(document.getElementById('f-new-barcode-code')?.value || '').trim();
    const pendingLabel = String(document.getElementById('f-new-barcode-label')?.value || '').trim();
    if (pendingCode) {
      entries = addBarcodeEntry(entries, pendingCode, pendingLabel);
    }

    const payload = {
      id: fd.get('id') || undefined,
      name: String(fd.get('name') || '').trim(),
      locationId: String(fd.get('locationId') || ''),
      category: String(fd.get('category') || '調味醬料'),
      quantity: Number(fd.get('quantity') || 0),
      unit: String(fd.get('unit') || '').trim(),
      minStock: Number(fd.get('minStock') || 1),
      earliestExpiryDate: String(fd.get('earliestExpiryDate') || ''),
      barcode: serializeBarcodes(entries),
      remarks: String(fd.get('remarks') || '').trim(),
      inShoppingList: fd.get('inShoppingList') === 'on',
    };
    closeModal();
    await runMutation('upsertItem', { item: payload }, payload.id ? `已更新「${payload.name}」` : `已新增「${payload.name}」`);
  });

  document.getElementById('barcode-photo-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const statusEl = document.getElementById('barcode-status');
    if (statusEl) statusEl.textContent = '正在分析相片中的條碼…';
    try {
      const code = await decodeBarcodeFromFile(file);
      if (code) {
        playScanFeedback();
        handleBarcodeResult(code);
      } else {
        if (statusEl) {
          statusEl.textContent = '相片中未偵測到清晰條碼，請移近少少重新對焦影相或手動輸入。';
        }
        showToast('未能從相片辨識條碼，請再試一次');
      }
    } catch {
      if (statusEl) statusEl.textContent = '讀取相片失敗，請重試或手動輸入條碼。';
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('bind-barcode-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const code = String(fd.get('code') || '').trim();
    const itemId = String(fd.get('itemId') || '');
    const label = String(fd.get('label') || '').trim();
    const incrementStock = fd.get('incrementStock') === 'on';

    const target = store.data?.items.find((i) => i.id === itemId);
    if (!target) return;

    const updatedBarcodes = addBarcodeEntry(target.barcode, code, label);
    const nextQty = incrementStock ? Number(target.quantity || 0) + 1 : Number(target.quantity || 0);
    const updatedPayload = {
      ...target,
      quantity: nextQty,
      barcode: serializeBarcodes(updatedBarcodes),
    };
    closeModal();
    await runMutation(
      'upsertItem',
      { item: updatedPayload },
      incrementStock
        ? `已綁定新牌子條碼至「${target.name}」並入庫 +1（目前共 ${updatedBarcodes.length} 個條碼）`
        : `已綁定新牌子條碼至「${target.name}」（目前共 ${updatedBarcodes.length} 個條碼）`
    );
  });

  document.getElementById('transfer-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const transfer = {
      itemId: String(fd.get('itemId')),
      targetLocationId: String(fd.get('targetLocationId')),
      quantity: Number(fd.get('quantity')),
    };
    closeModal();
    await runMutation('transferItem', { transfer }, '已完成跨地點調撥');
  });

  document.getElementById('manual-barcode-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    handleBarcodeResult(fd.get('barcode'));
  });

  document.getElementById('add-location-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name') || '').trim();
    if (!name) return;
    e.target.reset();
    await runMutation('createLocation', { location: { name } }, `已建立地點「${name}」`);
  });

  document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await runMutation(
      'updateSettings',
      {
        settings: {
          appName: String(fd.get('appName') || '').trim(),
          announcement: String(fd.get('announcement') || '').trim(),
          lowStockDefault: Number(fd.get('lowStockDefault') || 1),
          expiryWarnDays: Number(fd.get('expiryWarnDays') || 30),
        },
      },
      '已儲存系統設定'
    );
  });

  document.getElementById('settings-conn-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    saveRuntimeConfig({
      gasApiUrl: fd.get('gasApiUrl'),
      googleClientId: fd.get('googleClientId'),
    });
    showToast('已更新 GAS API 與 Client ID 設定（登出後即可用新設定登入）');
  });

  document.getElementById('import-json-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      store.data = importLocalBackupIntoDemo(raw);
      store.activeTab = 'inventory';
      render();
      showToast(`已成功載入備份（${store.data.items.length} 件物品、${store.data.auditLogs.length} 條紀錄）`);
    } catch (err) {
      showToast(`匯入失敗：${err.message}`);
    }
  });
}

function render() {
  if (!store.data) {
    appEl.innerHTML = renderLoginScreen();
    bindEvents();
    mountGoogleSignInButton();
  } else {
    appEl.innerHTML = renderMainShell();
    bindEvents();
  }
  renderToastsOnly();
}

/* ======================== BOOTSTRAP & PWA LIFECYCLE ======================== */

async function bootstrap() {
  // Auto-apply one-click setup link (#setup=...) if opened on a new device / 2nd user
  const importedFromLink = applyConfigFromUrlHash();

  // Register PWA Service Worker
  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Follow OS light/dark changes automatically when mode === 'system'
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', () => {
      if (store.theme.mode === 'system') {
        store.theme = applyThemeToDocument(store.theme);
        render();
      }
    });
  }

  // Online / Offline listeners (Improvement #6)
  window.addEventListener('online', async () => {
    store.online = true;
    render();
    try {
      const flushed = await flushOfflineQueue();
      if (flushed) {
        store.data = flushed;
        showToast('網絡已恢復，離線變更已自動同步至 Google Sheet！');
        render();
      }
    } catch (err) {
      showToast(`恢復連線同步失敗：${err.message}`);
    }
  });
  window.addEventListener('offline', () => {
    store.online = false;
    render();
    showToast('已進入離線模式：仍可查閱所有存貨與購物清單');
  });

  const mode = getStoredMode();
  if (mode === 'demo') {
    store.data = startDemoMode('admin', false);
    render();
    return;
  }

  if (mode === 'live' && getStoredSessionToken()) {
    // Load offline cached snapshot instantly (0ms startup!)
    const cached = loadCachedState();
    if (cached) {
      store.data = cached;
      render();
    }
    if (navigator.onLine) {
      try {
        store.syncing = true;
        render();
        await flushOfflineQueue();
        store.data = await callApi('bootstrap');
      } catch (err) {
        if (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN') {
          clearSession();
          store.data = null;
          store.loginError = err.message;
        } else if (!cached) {
          store.loginError = err.message;
        }
      } finally {
        store.syncing = false;
        render();
      }
    }
    return;
  }

  render();
  if (importedFromLink) {
    showToast('已自動套用連線設定，以後無需再填，直接按 Google 登入即可！');
  }
}

bootstrap();
