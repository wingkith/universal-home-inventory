/**
 * api.js — Unified GAS JSON API client, offline cache, debounced optimistic queue,
 * and local demo/sandbox state engine.
 */

import { createSafeDemoData, normalizeImportedBackup } from './domain.js';

const STORAGE_KEYS = {
  config: 'uhi_v2_runtime_config',
  sessionToken: 'uhi_v2_session_token',
  cachedState: 'uhi_v2_cached_state',
  pendingQueue: 'uhi_v2_pending_adjustments',
  demoState: 'uhi_v2_demo_state',
  mode: 'uhi_v2_mode', // 'live' | 'demo'
};

function cleanPlaceholder(val) {
  if (!val || String(val).startsWith('__')) return '';
  return String(val).trim();
}

export function getRuntimeConfig() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.config) || '{}');
  } catch {
    saved = {};
  }
  const winCfg = (typeof window !== 'undefined' && window.UHI_CONFIG) || {};
  return {
    gasApiUrl: cleanPlaceholder(saved.gasApiUrl) || cleanPlaceholder(winCfg.gasApiUrl),
    googleClientId:
      cleanPlaceholder(saved.googleClientId) || cleanPlaceholder(winCfg.googleClientId),
  };
}

export function saveRuntimeConfig(cfg) {
  localStorage.setItem(
    STORAGE_KEYS.config,
    JSON.stringify({
      gasApiUrl: (cfg.gasApiUrl || '').trim(),
      googleClientId: (cfg.googleClientId || '').trim(),
    })
  );
}

export function encodeSetupPayload(cfg) {
  const json = JSON.stringify({
    u: (cfg.gasApiUrl || '').trim(),
    c: (cfg.googleClientId || '').trim(),
  });
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeSetupPayload(encoded) {
  try {
    let b64 = String(encoded || '').replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    const gasApiUrl = String(parsed.u || parsed.gasApiUrl || '').trim();
    const googleClientId = String(parsed.c || parsed.googleClientId || '').trim();
    if (!gasApiUrl || !googleClientId) return null;
    return { gasApiUrl, googleClientId };
  } catch {
    return null;
  }
}

export function applyConfigFromUrlHash() {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash || '';
  const match = hash.match(/^#setup=([A-Za-z0-9_-]+)$/);
  if (!match) return false;
  const decoded = decodeSetupPayload(match[1]);
  if (!decoded) return false;
  saveRuntimeConfig(decoded);
  if (window.history?.replaceState) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return true;
}

export function buildMagicSetupUrl(cfg = getRuntimeConfig()) {
  if (!cfg.gasApiUrl || !cfg.googleClientId || typeof window === 'undefined') return '';
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#setup=${encodeSetupPayload(cfg)}`;
}

export function getStoredMode() {
  return localStorage.getItem(STORAGE_KEYS.mode) || '';
}

export function getStoredSessionToken() {
  return localStorage.getItem(STORAGE_KEYS.sessionToken) || '';
}

export function clearSession() {
  localStorage.removeItem(STORAGE_KEYS.sessionToken);
  localStorage.removeItem(STORAGE_KEYS.mode);
}

export function loadCachedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.cachedState);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveCachedState(data) {
  try {
    localStorage.setItem(STORAGE_KEYS.cachedState, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPendingQueue() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.pendingQueue) || '[]');
  } catch {
    return [];
  }
}

export function savePendingQueue(queue) {
  localStorage.setItem(STORAGE_KEYS.pendingQueue, JSON.stringify(queue));
}

/**
 * Low-level POST to GAS Web App using text/plain to bypass CORS OPTIONS preflight.
 */
async function postGas(payload) {
  const { gasApiUrl } = getRuntimeConfig();
  if (!gasApiUrl) {
    throw new Error('尚未設定 Google Apps Script API 網址，請先於設定填寫。');
  }

  const res = await fetch(gasApiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  });

  if (!res.ok) {
    throw new Error(`伺服器回應異常（HTTP ${res.status}）`);
  }

  const json = await res.json();
  if (!json.ok) {
    const err = new Error(json.message || '操作失敗');
    err.code = json.code || 'API_ERROR';
    throw err;
  }
  return json;
}

/**
 * Exchange Google Identity Services ID token for an HMAC-signed GAS session token.
 */
export async function loginWithGoogleIdToken(idToken) {
  const res = await postGas({ action: 'auth', idToken });
  localStorage.setItem(STORAGE_KEYS.sessionToken, res.sessionToken);
  localStorage.setItem(STORAGE_KEYS.mode, 'live');
  saveCachedState(res.data);
  return res.data;
}

/**
 * Start or switch local Demo / Sandbox mode (safe anonymized data, persisted locally).
 */
export function startDemoMode(role = 'admin', reset = false) {
  localStorage.setItem(STORAGE_KEYS.mode, 'demo');
  if (!reset) {
    try {
      const existing = JSON.parse(localStorage.getItem(STORAGE_KEYS.demoState) || 'null');
      if (existing) {
        existing.user =
          role === 'admin'
            ? { name: '示範管理員 A', email: 'member-a@example.com', role: 'admin', picture: '' }
            : { name: '示範唯讀帳號', email: 'viewer@example.com', role: 'readonly', picture: '' };
        localStorage.setItem(STORAGE_KEYS.demoState, JSON.stringify(existing));
        return existing;
      }
    } catch {
      // Fall through to recreate demo state
    }
  }
  const fresh = createSafeDemoData(role);
  localStorage.setItem(STORAGE_KEYS.demoState, JSON.stringify(fresh));
  return fresh;
}

function getDemoState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.demoState);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  const fresh = createSafeDemoData('admin');
  localStorage.setItem(STORAGE_KEYS.demoState, JSON.stringify(fresh));
  return fresh;
}

function saveDemoState(state) {
  state.dataVersion = (state.dataVersion || 1) + 1;
  state.settings.dataVersion = state.dataVersion;
  state.serverTime = new Date().toISOString();
  localStorage.setItem(STORAGE_KEYS.demoState, JSON.stringify(state));
  return state;
}

function assertDemoAdmin(state) {
  if (state.user?.role !== 'admin') {
    throw new Error('你現正使用唯讀（readonly）帳號，無法修改資料。');
  }
}

/**
 * Local simulator mirroring GAS backend mutations 1:1 for Demo & local-backup preview mode.
 */
function executeDemoAction(action, payload) {
  const state = getDemoState();
  const now = new Date().toISOString();
  const locMap = Object.fromEntries(state.locations.map((l) => [l.id, l.name]));

  const pushLog = (entry) => {
    state.auditLogs.unshift({
      logId: `LOG_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      timestamp: now,
      userEmail: state.user.email,
      userName: state.user.name,
      targetLocation: entry.locationId || entry.locationName || '',
      ...entry,
    });
  };

  if (action === 'bootstrap') return state;

  assertDemoAdmin(state);

  if (action === 'batchAdjust') {
    for (const adj of payload.adjustments || []) {
      const item = state.items.find((i) => i.id === adj.itemId);
      if (!item) continue;
      const beforeQty = Number(item.quantity || 0);
      const afterQty =
        adj.newQuantity !== undefined
          ? Math.max(0, Number(adj.newQuantity))
          : Math.max(0, beforeQty + Number(adj.delta || 0));
      const delta = afterQty - beforeQty;
      item.quantity = afterQty;
      item.updatedAt = now;
      item.updatedBy = state.user.email;
      if (adj.inShoppingList !== undefined) {
        item.inShoppingList = !!adj.inShoppingList;
      } else if (afterQty === 0) {
        item.inShoppingList = true;
      } else if (delta > 0 && afterQty > (item.minStock ?? 1)) {
        item.inShoppingList = false;
      }
      if (delta !== 0) {
        const noteSuffix = adj.note ? `（${adj.note}）` : '';
        pushLog({
          action: adj.action || 'UPDATE_STOCK',
          locationId: item.locationId,
          locationName: locMap[item.locationId] || '',
          itemId: item.id,
          itemName: item.name,
          beforeQty,
          afterQty,
          delta,
          details: `更新物品 "${item.name}"：數量 ${beforeQty} -> ${afterQty}${noteSuffix}`,
        });
      }
    }
    return saveDemoState(state);
  }

  if (action === 'upsertItem') {
    const p = payload.item;
    const existing = p.id ? state.items.find((i) => i.id === p.id) : null;
    if (existing) {
      const beforeQty = existing.quantity;
      Object.assign(existing, {
        locationId: p.locationId,
        name: p.name.trim(),
        quantity: Math.max(0, Number(p.quantity || 0)),
        unit: p.unit || '',
        category: p.category || '調味醬料',
        minStock: Math.max(0, Number(p.minStock ?? 1)),
        earliestExpiryDate: p.earliestExpiryDate || '',
        remarks: p.remarks || '',
        barcode: p.barcode || '',
        photoUrl: p.photoUrl || '',
        inShoppingList: p.inShoppingList ?? Number(p.quantity || 0) === 0,
        updatedAt: now,
        updatedBy: state.user.email,
      });
      pushLog({
        action: beforeQty !== existing.quantity ? 'UPDATE_STOCK' : 'EDIT_ITEM',
        locationId: existing.locationId,
        locationName: locMap[existing.locationId] || '',
        itemId: existing.id,
        itemName: existing.name,
        beforeQty,
        afterQty: existing.quantity,
        delta: existing.quantity - beforeQty,
        details:
          beforeQty !== existing.quantity
            ? `編輯物品 "${existing.name}"：數量 ${beforeQty} -> ${existing.quantity}`
            : `更新物品資料 "${existing.name}"`,
      });
    } else {
      const qty = Math.max(0, Number(p.quantity || 0));
      const newItem = {
        id: `ITEM_${Date.now()}_${Math.floor(Math.random() * 100)}`,
        locationId: p.locationId,
        name: p.name.trim(),
        quantity: qty,
        unit: p.unit || '',
        category: p.category || '調味醬料',
        minStock: Math.max(0, Number(p.minStock ?? 1)),
        earliestExpiryDate: p.earliestExpiryDate || '',
        remarks: p.remarks || '',
        barcode: p.barcode || '',
        photoUrl: p.photoUrl || '',
        inShoppingList: p.inShoppingList ?? qty === 0,
        archived: false,
        archivedAt: '',
        updatedAt: now,
        updatedBy: state.user.email,
      };
      state.items.push(newItem);
      pushLog({
        action: 'ADD_ITEM',
        locationId: newItem.locationId,
        locationName: locMap[newItem.locationId] || '',
        itemId: newItem.id,
        itemName: newItem.name,
        beforeQty: 0,
        afterQty: qty,
        delta: qty,
        details: `新增物品 "${newItem.name}" 數量：${qty}`,
      });
    }
    return saveDemoState(state);
  }

  if (action === 'batchAddItems') {
    for (const p of payload.items || []) {
      const qty = Math.max(0, Number(p.quantity || 1));
      const newItem = {
        id: `ITEM_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        locationId: p.locationId,
        name: p.name.trim(),
        quantity: qty,
        unit: p.unit || '',
        category: p.category || '日用品',
        minStock: Number(p.minStock ?? 1),
        earliestExpiryDate: '',
        remarks: p.remarks || '',
        barcode: '',
        photoUrl: '',
        inShoppingList: qty === 0,
        archived: false,
        archivedAt: '',
        updatedAt: now,
        updatedBy: state.user.email,
      };
      state.items.push(newItem);
      pushLog({
        action: 'ADD_ITEM',
        locationId: newItem.locationId,
        locationName: locMap[newItem.locationId] || '',
        itemId: newItem.id,
        itemName: newItem.name,
        beforeQty: 0,
        afterQty: qty,
        delta: qty,
        details: `範本批次新增 "${newItem.name}" 數量：${qty}`,
      });
    }
    return saveDemoState(state);
  }

  if (action === 'transferItem') {
    const { itemId, targetLocationId, quantity } = payload.transfer;
    const src = state.items.find((i) => i.id === itemId && !i.archived);
    if (!src) throw new Error('找不到要調撥的物品。');
    if (quantity <= 0 || quantity > src.quantity) throw new Error('調撥數量無效。');
    const srcLocName = locMap[src.locationId] || '';
    const dstLocName = locMap[targetLocationId] || '';
    const srcBefore = src.quantity;
    const dstMatch = state.items.find(
      (i) => i.locationId === targetLocationId && i.name === src.name && !i.archived
    );

    if (quantity === src.quantity && !dstMatch) {
      src.locationId = targetLocationId;
      src.updatedAt = now;
    } else {
      src.quantity -= quantity;
      if (src.quantity === 0) src.inShoppingList = true;
      src.updatedAt = now;
      if (dstMatch) {
        dstMatch.quantity += quantity;
        if (dstMatch.quantity > dstMatch.minStock) dstMatch.inShoppingList = false;
        dstMatch.updatedAt = now;
      } else {
        state.items.push({
          ...src,
          id: `ITEM_${Date.now()}_${Math.floor(Math.random() * 100)}`,
          locationId: targetLocationId,
          quantity,
          inShoppingList: false,
          updatedAt: now,
        });
      }
    }

    pushLog({
      action: 'TRANSFER',
      locationId: targetLocationId,
      locationName: dstLocName,
      itemId: src.id,
      itemName: src.name,
      beforeQty: srcBefore,
      afterQty: srcBefore - quantity,
      delta: quantity,
      details: `調撥 "${src.name}" × ${quantity}：由「${srcLocName}」移至「${dstLocName}」`,
    });
    return saveDemoState(state);
  }

  if (action === 'archiveItem' || action === 'restoreItem' || action === 'purgeItem') {
    const idx = state.items.findIndex((i) => i.id === payload.itemId);
    if (idx === -1) throw new Error('找不到指定物品。');
    const target = state.items[idx];
    if (action === 'purgeItem') {
      state.items.splice(idx, 1);
      pushLog({
        action: 'DELETE_ITEM',
        locationId: target.locationId,
        locationName: locMap[target.locationId] || '',
        itemId: target.id,
        itemName: target.name,
        details: `永久刪除回收筒物品 "${target.name}"`,
      });
    } else {
      const archived = action === 'archiveItem';
      target.archived = archived;
      target.archivedAt = archived ? now : '';
      target.updatedAt = now;
      pushLog({
        action: archived ? 'ARCHIVE_ITEM' : 'RESTORE_ITEM',
        locationId: target.locationId,
        locationName: locMap[target.locationId] || '',
        itemId: target.id,
        itemName: target.name,
        details: archived
          ? `將物品 "${target.name}" 移入回收筒`
          : `從回收筒還原物品 "${target.name}"`,
      });
    }
    return saveDemoState(state);
  }

  if (action === 'toggleShoppingList') {
    const target = state.items.find((i) => i.id === payload.itemId);
    if (target) {
      target.inShoppingList = !!payload.inShoppingList;
      target.updatedAt = now;
    }
    return saveDemoState(state);
  }

  if (action === 'createLocation') {
    const name = payload.location.name.trim();
    const newLoc = {
      id: `LOC_${Date.now()}`,
      name,
      createdAt: now,
      icon: payload.location.icon || 'cabinet',
      sortOrder: state.locations.length + 1,
      archived: false,
    };
    state.locations.push(newLoc);
    pushLog({
      action: 'CREATE_LOCATION',
      locationId: newLoc.id,
      locationName: name,
      details: `成功建立新地點 "${name}"`,
    });
    return saveDemoState(state);
  }

  if (action === 'updateLocation') {
    const target = state.locations.find((l) => l.id === payload.location.id);
    if (!target) throw new Error('找不到指定地點。');
    const oldName = target.name;
    target.name = payload.location.name.trim();
    pushLog({
      action: 'RENAME_LOCATION',
      locationId: target.id,
      locationName: target.name,
      details: `更新地點 "${oldName}" -> "${target.name}"`,
    });
    return saveDemoState(state);
  }

  if (action === 'deleteLocation') {
    const locId = payload.location.id;
    const targetIdx = state.locations.findIndex((l) => l.id === locId);
    if (targetIdx === -1) throw new Error('找不到指定地點。');
    const activeCount = state.items.filter((i) => i.locationId === locId && !i.archived).length;
    if (activeCount > 0) {
      throw new Error(
        `地點「${state.locations[targetIdx].name}」仍有 ${activeCount} 項物品，為防誤刪請先移走或移入回收筒。`
      );
    }
    const removed = state.locations.splice(targetIdx, 1)[0];
    pushLog({
      action: 'DELETE_LOCATION',
      locationId: removed.id,
      locationName: removed.name,
      details: `安全刪除空地點 "${removed.name}"`,
    });
    return saveDemoState(state);
  }

  if (action === 'updateSettings') {
    Object.assign(state.settings, payload.settings);
    return saveDemoState(state);
  }

  return state;
}

/**
 * Import a local JSON backup (such as data/seed_data.json) into local sandbox preview mode
 * without ever uploading private files to GitHub.
 */
export function importLocalBackupIntoDemo(rawJson) {
  const normalized = normalizeImportedBackup(rawJson);
  const current = getDemoState();
  const merged = {
    ...current,
    users: normalized.users.length ? normalized.users : current.users,
    locations: normalized.locations,
    items: normalized.items,
    settings: normalized.settings,
    auditLogs: normalized.auditLogs,
  };
  return saveDemoState(merged);
}

/**
 * Main API call dispatcher (routes automatically to Live GAS or Local Demo).
 */
export async function callApi(action, payload = {}) {
  const mode = getStoredMode();
  if (mode === 'demo') {
    return executeDemoAction(action, payload);
  }

  const sessionToken = getStoredSessionToken();
  const res = await postGas({ action, sessionToken, ...payload });
  saveCachedState(res.data);
  return res.data;
}

/**
 * Flush any offline queued stock adjustments once back online.
 */
export async function flushOfflineQueue() {
  if (getStoredMode() !== 'live' || !navigator.onLine) return null;
  const queue = loadPendingQueue();
  if (!queue.length) return null;

  // Coalesce multiple adjustments per itemId into net deltas
  const byItem = new Map();
  for (const adj of queue) {
    const prev = byItem.get(adj.itemId);
    if (!prev) {
      byItem.set(adj.itemId, { ...adj });
    } else if (adj.newQuantity !== undefined) {
      byItem.set(adj.itemId, { ...adj });
    } else {
      prev.delta = (prev.delta || 0) + (adj.delta || 0);
    }
  }
  const merged = [...byItem.values()].filter(
    (a) => a.newQuantity !== undefined || (a.delta && a.delta !== 0)
  );
  if (!merged.length) {
    savePendingQueue([]);
    return null;
  }

  const freshData = await callApi('batchAdjust', { adjustments: merged });
  savePendingQueue([]);
  return freshData;
}
