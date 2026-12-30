/**
 * domain.js — Pure domain logic for Universal Home Inventory System v2.0.
 * Zero browser-only globals so every function is directly unit-testable in Node 22.
 */

export const CATEGORIES = [
  '調味醬料',
  '糧油乾貨',
  '飲品零食',
  '清潔日用',
  '個人護理',
  '醫藥急救',
  '其他',
];

export const COMMON_UNITS = ['枝', '樽', '罐', '包', '盒', '袋', '卷', '支', '件'];

/**
 * Improvement #9: Hong Kong household quick-add templates to rapidly populate empty cabinets
 * (such as 廳高身櫃：左 / 廳高身櫃：右).
 */
export const HK_STARTER_TEMPLATES = [
  {
    group: '調味醬料（廚房櫃）',
    category: '調味醬料',
    items: [
      { name: '生抽／豉油', unit: '枝', quantity: 2, minStock: 1 },
      { name: '老抽', unit: '枝', quantity: 1, minStock: 1 },
      { name: '煮食油', unit: '枝', quantity: 2, minStock: 1 },
      { name: '蠔油', unit: '樽', quantity: 2, minStock: 1 },
      { name: '麻油', unit: '樽', quantity: 1, minStock: 1 },
      { name: '雞粉', unit: '罐', quantity: 1, minStock: 1 },
      { name: '粟粉', unit: '盒', quantity: 1, minStock: 1 },
      { name: '米酒', unit: '枝', quantity: 1, minStock: 1 },
    ],
  },
  {
    group: '紙巾清潔（廳高身櫃）',
    category: '清潔日用',
    items: [
      { name: '卷裝廁紙', unit: '條', quantity: 2, minStock: 1 },
      { name: '盒裝面紙', unit: '盒', quantity: 5, minStock: 2 },
      { name: '廚房紙', unit: '卷', quantity: 4, minStock: 2 },
      { name: '洗潔精', unit: '枝', quantity: 2, minStock: 1 },
      { name: '洗衣液／洗衣珠', unit: '盒', quantity: 2, minStock: 1 },
      { name: '垃圾袋', unit: '卷', quantity: 3, minStock: 1 },
      { name: '消毒濕紙巾', unit: '包', quantity: 3, minStock: 1 },
      { name: '漂白水／地板清潔劑', unit: '枝', quantity: 1, minStock: 1 },
    ],
  },
  {
    group: '糧油乾貨（廳櫃備用）',
    category: '糧油乾貨',
    items: [
      { name: '香米', unit: '包', quantity: 2, minStock: 1 },
      { name: '公仔麵／出前一丁', unit: '包', quantity: 5, minStock: 2 },
      { name: '通心粉／意粉', unit: '包', quantity: 2, minStock: 1 },
      { name: '午餐肉罐頭', unit: '罐', quantity: 3, minStock: 1 },
      { name: '豆豉鯪魚罐頭', unit: '罐', quantity: 2, minStock: 1 },
      { name: '燕麥片', unit: '罐', quantity: 1, minStock: 1 },
    ],
  },
  {
    group: '飲品與個人護理',
    category: '個人護理',
    items: [
      { name: '洗頭水', unit: '枝', quantity: 2, minStock: 1 },
      { name: '沐浴露', unit: '枝', quantity: 2, minStock: 1 },
      { name: '牙膏', unit: '支', quantity: 3, minStock: 1 },
      { name: '洗手液補充裝', unit: '袋', quantity: 2, minStock: 1 },
      { name: '紙包飲品', unit: '排', quantity: 2, minStock: 1 },
      { name: '咖啡／茶包', unit: '盒', quantity: 2, minStock: 1 },
    ],
  },
];

export function getStockStatus(item, defaultMinStock = 1) {
  const qty = Number(item.quantity || 0);
  const minStock =
    item.minStock !== undefined && item.minStock !== null && item.minStock !== ''
      ? Number(item.minStock)
      : defaultMinStock;

  if (qty <= 0) return 'out';
  if (qty <= minStock) return 'low';
  return 'ok';
}

/**
 * Multi-barcode helpers (100% backward-compatible with single-barcode strings in Google Sheets).
 * Format stored in sheet cell: one entry per line as `CODE` or `CODE|BrandLabel`.
 */
export function parseBarcodes(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      const code = String(item?.code ?? item ?? '').trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push({ code, label: String(item?.label || '').trim() });
    }
    return out;
  }

  const str = String(raw).trim();
  if (!str) return [];

  // Support JSON array if ever stored as JSON
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parseBarcodes(parsed);
    } catch {
      // Fall through to delimiter parsing
    }
  }

  const parts = str
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out = [];
  const seen = new Set();
  for (const part of parts) {
    const sepIdx = part.indexOf('|');
    const code = (sepIdx !== -1 ? part.slice(0, sepIdx) : part).trim();
    const label = (sepIdx !== -1 ? part.slice(sepIdx + 1) : '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, label });
  }
  return out;
}

export function serializeBarcodes(entries) {
  const clean = parseBarcodes(entries);
  return clean
    .map((e) => (e.label ? `${e.code}|${e.label.replace(/[\r\n|]+/g, ' ').trim()}` : e.code))
    .join('\n');
}

export function addBarcodeEntry(existingRaw, code, label = '') {
  const cleanCode = String(code || '').trim();
  if (!cleanCode) return parseBarcodes(existingRaw);
  const cleanLabel = String(label || '').replace(/[\r\n|]+/g, ' ').trim();
  const list = parseBarcodes(existingRaw);
  const idx = list.findIndex((e) => e.code === cleanCode);
  if (idx !== -1) {
    if (cleanLabel) list[idx] = { code: cleanCode, label: cleanLabel };
  } else {
    list.push({ code: cleanCode, label: cleanLabel });
  }
  return list;
}

export function findItemByBarcode(items, scannedCode) {
  const target = String(scannedCode || '').trim();
  if (!target) return null;
  for (const item of items || []) {
    if (item.archived) continue;
    const entries = parseBarcodes(item.barcode);
    const hit = entries.find((e) => e.code === target);
    if (hit) return { item, entry: hit };
  }
  return null;
}

export function getExpiryInfo(expiryDateStr, warnDays = 30, nowDate = new Date()) {
  if (!expiryDateStr || !/^\d{4}-\d{2}-\d{2}/.test(expiryDateStr)) {
    return { status: 'none', daysLeft: null, label: '' };
  }
  const todayUtc = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const [y, m, d] = expiryDateStr.slice(0, 10).split('-').map(Number);
  const targetUtc = Date.UTC(y, m - 1, d);
  const daysLeft = Math.round((targetUtc - todayUtc) / 86400000);

  if (daysLeft < 0) {
    return { status: 'expired', daysLeft, label: `已過期 ${Math.abs(daysLeft)} 日` };
  }
  if (daysLeft === 0) {
    return { status: 'danger', daysLeft: 0, label: '今日到期' };
  }
  if (daysLeft <= 7) {
    return { status: 'danger', daysLeft, label: `${daysLeft} 日後到期` };
  }
  if (daysLeft <= warnDays) {
    return { status: 'warn', daysLeft, label: `${daysLeft} 日後到期` };
  }
  return { status: 'ok', daysLeft, label: expiryDateStr.slice(0, 10) };
}

/**
 * Improvement #1 & #2: Compute auto-populated shopping list items
 * (Out of stock -> Low stock -> Manually pinned), sorted by urgency.
 */
export function computeShoppingList(items, defaultMinStock = 1) {
  return items
    .filter((item) => !item.archived)
    .map((item) => {
      const stockStatus = getStockStatus(item, defaultMinStock);
      const needsRestock = stockStatus === 'out' || stockStatus === 'low' || !!item.inShoppingList;
      if (!needsRestock) return null;

      let priority = 3;
      let reason = '手動加入';
      if (stockStatus === 'out') {
        priority = 1;
        reason = '已缺貨 (0)';
      } else if (stockStatus === 'low') {
        priority = 2;
        reason = `低於安全存量 (≤ ${item.minStock ?? defaultMinStock})`;
      }

      const targetStock = Math.max(Number(item.minStock ?? defaultMinStock) + 1, 2);
      const suggestedBuy = Math.max(1, targetStock - Number(item.quantity || 0));

      return { ...item, stockStatus, priority, reason, suggestedBuy };
    })
    .filter(Boolean)
    .sort((a, b) => a.priority - b.priority || a.quantity - b.quantity || a.name.localeCompare(b.name, 'zh-HK'));
}

/**
 * Improvement #7: Consumption & activity analytics from both legacy v1.3 and structured v2.0 logs.
 */
export function computeConsumptionAnalytics(auditLogs = [], items = []) {
  const consumedByItem = new Map();
  const restockedByItem = new Map();
  const actionsByUser = new Map();
  let totalConsumed = 0;
  let totalRestocked = 0;

  for (const log of auditLogs) {
    const actor = log.userName || log.userEmail || '未知';
    actionsByUser.set(actor, (actionsByUser.get(actor) || 0) + 1);

    let delta = typeof log.delta === 'number' ? log.delta : null;
    let itemName = log.itemName || '';

    if (!itemName && log.details) {
      const m = String(log.details).match(/"([^"]+)"/);
      if (m) itemName = m[1];
    }
    if (delta === null && log.action === 'UPDATE_STOCK' && log.details) {
      const m = String(log.details).match(/(\d+)\s*->\s*(\d+)/);
      if (m) delta = Number(m[2]) - Number(m[1]);
    }

    if (itemName && delta !== null && delta !== 0 && log.action === 'UPDATE_STOCK') {
      if (delta < 0) {
        const used = Math.abs(delta);
        totalConsumed += used;
        consumedByItem.set(itemName, (consumedByItem.get(itemName) || 0) + used);
      } else {
        totalRestocked += delta;
        restockedByItem.set(itemName, (restockedByItem.get(itemName) || 0) + delta);
      }
    }
  }

  const topConsumed = [...consumedByItem.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const topRestocked = [...restockedByItem.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const userActivity = [...actionsByUser.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const activeItems = items.filter((i) => !i.archived);
  const totalUnits = activeItems.reduce((sum, i) => sum + Number(i.quantity || 0), 0);

  return {
    totalLogs: auditLogs.length,
    activeItemCount: activeItems.length,
    totalUnits,
    totalConsumed,
    totalRestocked,
    topConsumed,
    topRestocked,
    userActivity,
  };
}

/**
 * Normalize an imported backup JSON (supporting both raw exported v1.3 seed_data.json
 * and v2.0 exported backups) into v2.0 internal state format.
 */
export function normalizeImportedBackup(raw) {
  const fixLocationName = (n) => String(n || '').replace(/廰/g, '廳');

  const users = (raw.users || []).map((u) => ({
    name: u.name || u.Name || '',
    email: String(u.email || u.Email || '').trim().toLowerCase(),
    role: String(u.role || u.Role || 'readonly').toLowerCase() === 'admin' ? 'admin' : 'readonly',
    active: u.active !== undefined ? !!u.active : true,
  }));

  const locations = (raw.locations || []).map((l, idx) => {
    const name = fixLocationName(l.name || l.LocationName);
    return {
      id: String(l.id || l.LocationID),
      name,
      createdAt: l.createdAt || l.CreatedAt || new Date().toISOString(),
      icon: l.icon || l.Icon || (name.includes('廚房') ? 'utensils' : 'cabinet'),
      sortOrder: l.sortOrder ?? l.SortOrder ?? idx + 1,
      archived: !!l.archived,
    };
  });

  const locMap = Object.fromEntries(locations.map((l) => [l.id, l.name]));
  const userMap = Object.fromEntries(users.map((u) => [u.email, u.name]));

  const items = (raw.items || raw.inventory || []).map((i) => {
    const qty = Number(i.quantity ?? i.Quantity ?? 0);
    return {
      id: String(i.id || i.ItemID),
      locationId: String(i.locationId || i.LocationID),
      name: String(i.name || i.ItemName),
      quantity: qty,
      remarks: String(i.remarks ?? i.Remarks ?? ''),
      updatedAt: String(i.updatedAt || i.UpdatedAt || new Date().toISOString()),
      unit: String(i.unit ?? i.Unit ?? ''),
      category: String(i.category || i.Category || '調味醬料'),
      minStock: Number(i.minStock ?? i.MinStock ?? 1),
      earliestExpiryDate: String(i.earliestExpiryDate || i.EarliestExpiryDate || ''),
      inShoppingList: i.inShoppingList !== undefined ? !!i.inShoppingList : qty <= 0,
      barcode: String(i.barcode || i.Barcode || ''),
      photoUrl: String(i.photoUrl || i.PhotoUrl || ''),
      archived: !!i.archived,
      archivedAt: String(i.archivedAt || ''),
      updatedBy: String(i.updatedBy || ''),
    };
  });

  let settings = {
    appName: '家居物品存量系統 v2.0',
    appDescription: '跨地點、多角色家居物資存量安全調配平台',
    announcement: '',
    lowStockDefault: 1,
    expiryWarnDays: 30,
    dataVersion: 1,
  };
  if (Array.isArray(raw.settings)) {
    for (const s of raw.settings) {
      if (s.Key === 'AppName') settings.appName = String(s.Value).replace('v1.3', 'v2.0');
      if (s.Key === 'AppDescription') settings.appDescription = String(s.Value);
      if (s.Key === 'Announcement') settings.announcement = String(s.Value);
      if (s.Key === 'LowStockDefault') settings.lowStockDefault = Number(s.Value || 1);
      if (s.Key === 'ExpiryWarnDays') settings.expiryWarnDays = Number(s.Value || 30);
    }
  } else if (raw.settings && typeof raw.settings === 'object') {
    settings = { ...settings, ...raw.settings };
  }

  const auditLogs = (raw.auditLogs || [])
    .map((r) => {
      const action = String(r.action || r.Action || '');
      const details = String(r.details || r.Details || '');
      const targetLoc = String(r.targetLocation || r.TargetLocation || '');
      const locId = r.locationId || (locMap[targetLoc] ? targetLoc : '');
      const locName = r.locationName || locMap[locId] || fixLocationName(targetLoc);
      const email = String(r.userEmail || r.UserEmail || '').toLowerCase();
      let itemName = r.itemName || '';
      if (!itemName) {
        const m = details.match(/"([^"]+)"/);
        if (m) itemName = m[1];
      }
      let beforeQty = r.beforeQty ?? null;
      let afterQty = r.afterQty ?? null;
      let delta = r.delta ?? null;
      if (delta === null && action === 'UPDATE_STOCK') {
        const m = details.match(/(\d+)\s*->\s*(\d+)/);
        if (m) {
          beforeQty = Number(m[1]);
          afterQty = Number(m[2]);
          delta = afterQty - beforeQty;
        }
      }
      return {
        logId: String(r.logId || r.LogID || ''),
        timestamp: String(r.timestamp || r.Timestamp || ''),
        userEmail: email,
        userName: r.userName || userMap[email] || email,
        action,
        targetLocation: targetLoc,
        locationId: locId,
        locationName: locName,
        itemId: String(r.itemId || r.ItemID || ''),
        itemName,
        beforeQty,
        afterQty,
        delta,
        details,
      };
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  return { users, locations, items, settings, auditLogs };
}

/**
 * Public-safe anonymized demo dataset (ZERO private family emails or real household data).
 * Lets anyone preview the UI safely before connecting their private Google Sheet.
 */
export function createSafeDemoData(role = 'admin') {
  const now = new Date();
  const addDays = (d) => {
    const dt = new Date(now.getTime() + d * 86400000);
    return dt.toISOString().slice(0, 10);
  };

  const user =
    role === 'admin'
      ? { name: '示範管理員 A', email: 'member-a@example.com', role: 'admin', picture: '' }
      : { name: '示範唯讀帳號', email: 'viewer@example.com', role: 'readonly', picture: '' };

  return {
    user,
    users: [
      { name: '示範管理員 A', email: 'member-a@example.com', role: 'admin', active: true },
      { name: '示範管理員 B', email: 'member-b@example.com', role: 'admin', active: true },
      { name: '示範唯讀帳號 A', email: 'viewer-a@example.com', role: 'readonly', active: true },
      { name: '示範唯讀帳號 B', email: 'viewer-b@example.com', role: 'readonly', active: true },
    ],
    locations: [
      { id: 'LOC_DEMO_1', name: '廚房櫃', createdAt: '2026-06-28T12:19:13Z', icon: 'utensils', sortOrder: 1, archived: false },
      { id: 'LOC_DEMO_2', name: '廳高身櫃：左', createdAt: '2026-06-28T12:22:02Z', icon: 'cabinet', sortOrder: 2, archived: false },
      { id: 'LOC_DEMO_3', name: '廳高身櫃：右', createdAt: '2026-06-28T12:22:25Z', icon: 'cabinet', sortOrder: 3, archived: false },
    ],
    items: [
      { id: 'DEMO_1', locationId: 'LOC_DEMO_1', name: '生抽（示範）', quantity: 4, unit: '枝', category: '調味醬料', minStock: 2, earliestExpiryDate: addDays(120), remarks: '低鹽頭抽', inShoppingList: false, barcode: '4890008100308|李錦記頭抽\n4890001002347|淘大金標生抽', photoUrl: '', archived: false, archivedAt: '', updatedAt: now.toISOString(), updatedBy: 'member-a@example.com' },
      { id: 'DEMO_2', locationId: 'LOC_DEMO_1', name: '煮食油（示範）', quantity: 2, unit: '枝', category: '糧油乾貨', minStock: 2, earliestExpiryDate: addDays(22), remarks: '花生油 900ml', inShoppingList: false, barcode: '', photoUrl: '', archived: false, archivedAt: '', updatedAt: now.toISOString(), updatedBy: 'member-b@example.com' },
      { id: 'DEMO_3', locationId: 'LOC_DEMO_1', name: '蠔油（示範）', quantity: 1, unit: '樽', category: '調味醬料', minStock: 1, earliestExpiryDate: addDays(5), remarks: '快將到期，優先使用', inShoppingList: false, barcode: '', photoUrl: '', archived: false, archivedAt: '', updatedAt: now.toISOString(), updatedBy: 'member-a@example.com' },
      { id: 'DEMO_4', locationId: 'LOC_DEMO_1', name: '茄汁（示範）', quantity: 0, unit: '樽', category: '調味醬料', minStock: 1, earliestExpiryDate: '', remarks: '已用完，自動入購物清單', inShoppingList: true, barcode: '', photoUrl: '', archived: false, archivedAt: '', updatedAt: now.toISOString(), updatedBy: 'member-b@example.com' },
      { id: 'DEMO_5', locationId: 'LOC_DEMO_2', name: '卷裝廁紙（示範）', quantity: 2, unit: '條', category: '清潔日用', minStock: 1, earliestExpiryDate: '', remarks: '三層加厚', inShoppingList: false, barcode: '', photoUrl: '', archived: false, archivedAt: '', updatedAt: now.toISOString(), updatedBy: 'member-a@example.com' },
    ],
    settings: {
      appName: '家居物品存量系統 v2.0',
      appDescription: '跨地點、多角色家居物資存量安全調配平台',
      announcement: '展示預覽模式：所有變動只儲存於本機瀏覽器。連接你的 Google Sheet 後即啟用雙人同步！',
      lowStockDefault: 1,
      expiryWarnDays: 30,
      dataVersion: 1,
    },
    auditLogs: [
      { logId: 'LOG_D1', timestamp: new Date(now - 3600 * 1000 * 2).toISOString(), userEmail: 'member-b@example.com', userName: '示範管理員 B', action: 'UPDATE_STOCK', targetLocation: 'LOC_DEMO_1', locationId: 'LOC_DEMO_1', locationName: '廚房櫃', itemId: 'DEMO_4', itemName: '茄汁（示範）', beforeQty: 1, afterQty: 0, delta: -1, details: '更新物品 "茄汁（示範）"：數量 1 -> 0' },
      { logId: 'LOG_D2', timestamp: new Date(now - 3600 * 1000 * 26).toISOString(), userEmail: 'member-a@example.com', userName: '示範管理員 A', action: 'UPDATE_STOCK', targetLocation: 'LOC_DEMO_1', locationId: 'LOC_DEMO_1', locationName: '廚房櫃', itemId: 'DEMO_1', itemName: '生抽（示範）', beforeQty: 2, afterQty: 4, delta: 2, details: '更新物品 "生抽（示範）"：數量 2 -> 4（超市補貨）' },
      { logId: 'LOG_D3', timestamp: new Date(now - 3600 * 1000 * 72).toISOString(), userEmail: 'member-b@example.com', userName: '示範管理員 B', action: 'UPDATE_STOCK', targetLocation: 'LOC_DEMO_1', locationId: 'LOC_DEMO_1', locationName: '廚房櫃', itemId: 'DEMO_2', itemName: '煮食油（示範）', beforeQty: 3, afterQty: 2, delta: -1, details: '更新物品 "煮食油（示範）"：數量 3 -> 2' },
    ],
    dataVersion: 1,
    serverTime: now.toISOString(),
  };
}
