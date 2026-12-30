/**
 * SheetRepo.gs — Backward-compatible Google Sheets repository for Universal Home Inventory v2.0.
 * Preserves all 5 existing sheets & columns (User, Locations, Inventory, Settings, AuditLog)
 * and appends v2.0 columns non-destructively to the right.
 */

const USER_HEADERS = ['Name', 'Email', 'Role', 'Active'];
const LOCATION_HEADERS = ['LocationID', 'LocationName', 'CreatedAt', 'Icon', 'SortOrder', 'Archived'];
const INVENTORY_HEADERS = [
  'ItemID',
  'LocationID',
  'ItemName',
  'Quantity',
  'Remarks',
  'UpdatedAt',
  'Unit',
  'Category',
  'MinStock',
  'EarliestExpiryDate',
  'InShoppingList',
  'Barcode',
  'PhotoUrl',
  'Archived',
  'ArchivedAt',
  'UpdatedBy',
];
const SETTINGS_HEADERS = ['Key', 'Value'];

function getSpreadsheet_() {
  const propId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (propId) {
    return SpreadsheetApp.openById(propId);
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw createApiError_(
      'CONFIG_ERROR',
      '找不到綁定的 Google Sheet。請將此腳本綁定到原試算表，或在 ScriptProperties 設定 SPREADSHEET_ID。'
    );
  }
  return active;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  const acquired = lock.tryLock(15000);
  if (!acquired) {
    throw createApiError_('LOCK_TIMEOUT', '系統正忙於處理另一位使用者的更新，請 2 秒後重試。');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sheet;
}

/**
 * Non-destructively ensure all required header columns exist by appending missing ones to the right.
 */
function ensureHeaders_(sheet, requiredHeaders) {
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) {
    sheet.getRange(1, 1, 1, requiredHeaders.length).setValues([requiredHeaders]);
    return requiredHeaders.slice();
  }

  const currentHeaders = sheet
    .getRange(1, 1, 1, lastCol)
    .getValues()[0]
    .map(function (h) {
      return String(h || '').trim();
    });

  const missing = requiredHeaders.filter(function (h) {
    return currentHeaders.indexOf(h) === -1;
  });

  if (missing.length > 0) {
    sheet.getRange(1, currentHeaders.length + 1, 1, missing.length).setValues([missing]);
    return currentHeaders.concat(missing);
  }
  return currentHeaders;
}

/**
 * Read a sheet into an array of objects keyed by header names, preserving 1-based `_rowIndex`.
 */
function readSheetObjects_(sheet) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol === 0) return [];

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(function (h) {
    return String(h || '').trim();
  });

  const result = [];
  for (var r = 1; r < values.length; r++) {
    const rowArr = values[r];
    const hasContent = rowArr.some(function (cell) {
      return cell !== '' && cell !== null && cell !== undefined;
    });
    if (!hasContent) continue;
    const obj = { _rowIndex: r + 1 };
    for (var c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = rowArr[c];
    }
    result.push(obj);
  }
  return result;
}

function writeRowByHeaders_(sheet, rowIndex, headers, obj) {
  const row = headers.map(function (h) {
    return obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
  });
  sheet.getRange(rowIndex, 1, 1, headers.length).setValues([row]);
}

function toBool_(val, defaultVal) {
  if (val === '' || val === undefined || val === null) return !!defaultVal;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return !!defaultVal;
}

function toIsoString_(val) {
  if (!val) return '';
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toDateOnlyString_(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, 'Asia/Hong_Kong', 'yyyy-MM-dd');
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s;
}

function bumpDataVersion_(ss) {
  const sheet = getOrCreateSheet_(ss, 'Settings', SETTINGS_HEADERS);
  const headers = ensureHeaders_(sheet, SETTINGS_HEADERS);
  const rows = readSheetObjects_(sheet);
  let nextVer = 1;
  let verRow = null;

  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Key) === 'DataVersion') {
      nextVer = (Number(rows[i].Value) || 0) + 1;
      verRow = rows[i];
      break;
    }
  }
  if (verRow) {
    writeRowByHeaders_(sheet, verRow._rowIndex, headers, { Key: 'DataVersion', Value: nextVer });
  } else {
    sheet.appendRow(['DataVersion', nextVer]);
  }
  return nextVer;
}

/**
 * Safe non-destructive v1.3 -> v2.0 schema upgrade.
 * - Appends new columns on the right without touching existing columns/IDs.
 * - Normalizes typo "廰高身櫃" -> "廳高身櫃" while keeping LocationID identical.
 * - Populates clean defaults for newly added v2.0 fields.
 */
function migrateSheetSchema_(actor) {
  return withLock_(function () {
    const ss = getSpreadsheet_();
    const userSheet = getOrCreateSheet_(ss, 'User', USER_HEADERS);
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const setSheet = getOrCreateSheet_(ss, 'Settings', SETTINGS_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);

    const userHeaders = ensureHeaders_(userSheet, USER_HEADERS);
    const locHeaders = ensureHeaders_(locSheet, LOCATION_HEADERS);
    const invHeaders = ensureHeaders_(invSheet, INVENTORY_HEADERS);
    const barcodeColIdx = invHeaders.indexOf('Barcode');
    if (barcodeColIdx !== -1) {
      invSheet.getRange(2, barcodeColIdx + 1, Math.max(1, invSheet.getMaxRows() - 1), 1).setNumberFormat('@');
    }
    ensureHeaders_(setSheet, SETTINGS_HEADERS);
    ensureHeaders_(logSheet, AUDIT_HEADERS);

    const changes = [];

    // 1. User defaults
    const userRows = readSheetObjects_(userSheet);
    userRows.forEach(function (u) {
      if (u.Active === '' || u.Active === undefined) {
        u.Active = true;
        writeRowByHeaders_(userSheet, u._rowIndex, userHeaders, u);
      }
    });

    // 2. Locations defaults &正寫 "廰" -> "廳"
    const locRows = readSheetObjects_(locSheet);
    locRows.forEach(function (loc, idx) {
      let dirty = false;
      const oldName = String(loc.LocationName || '');
      if (oldName.indexOf('廰') !== -1) {
        const fixedName = oldName.replace(/廰/g, '廳');
        loc.LocationName = fixedName;
        dirty = true;
        changes.push('修正地點正寫：' + oldName + ' -> ' + fixedName);
      }
      if (!loc.Icon) {
        loc.Icon = loc.LocationName.indexOf('廚房') !== -1 ? 'utensils' : 'cabinet';
        dirty = true;
      }
      if (loc.SortOrder === '' || loc.SortOrder === undefined) {
        loc.SortOrder = idx + 1;
        dirty = true;
      }
      if (loc.Archived === '' || loc.Archived === undefined) {
        loc.Archived = false;
        dirty = true;
      }
      if (dirty) {
        writeRowByHeaders_(locSheet, loc._rowIndex, locHeaders, loc);
      }
    });

    // 3. Inventory defaults
    const invRows = readSheetObjects_(invSheet);
    invRows.forEach(function (item) {
      let dirty = false;
      if (!item.Category) {
        item.Category = '調味醬料';
        dirty = true;
      }
      if (item.MinStock === '' || item.MinStock === undefined) {
        item.MinStock = 1;
        dirty = true;
      }
      if (item.InShoppingList === '' || item.InShoppingList === undefined) {
        item.InShoppingList = Number(item.Quantity || 0) <= 0;
        dirty = true;
      }
      if (item.Archived === '' || item.Archived === undefined) {
        item.Archived = false;
        dirty = true;
      }
      if (dirty) {
        writeRowByHeaders_(invSheet, item._rowIndex, invHeaders, item);
      }
    });

    // 4. Settings defaults
    const setRows = readSheetObjects_(setSheet);
    const existingKeys = {};
    setRows.forEach(function (r) {
      existingKeys[String(r.Key)] = r;
    });
    const defaultSettings = {
      LowStockDefault: '1',
      ExpiryWarnDays: '30',
      DataVersion: '1',
    };
    Object.keys(defaultSettings).forEach(function (k) {
      if (!existingKeys[k]) {
        setSheet.appendRow([k, defaultSettings[k]]);
        changes.push('新增系統設定：' + k + '=' + defaultSettings[k]);
      }
    });
    if (existingKeys.AppName && String(existingKeys.AppName.Value).indexOf('v1.3') !== -1) {
      existingKeys.AppName.Value = '家居物品存量系統 v2.0';
      writeRowByHeaders_(setSheet, existingKeys.AppName._rowIndex, SETTINGS_HEADERS, existingKeys.AppName);
      changes.push('更新系統名稱至 v2.0');
    }

    if (changes.length > 0) {
      appendAuditLogs_(logSheet, [
        {
          userEmail: actor ? actor.email : 'system',
          userName: actor ? actor.name : 'System',
          action: 'MIGRATE_SCHEMA',
          targetLocation: 'SYSTEM',
          details: '執行 v2.0 欄位無痛升級：' + changes.join('；'),
        },
      ]);
      bumpDataVersion_(ss);
    }

    CacheService.getScriptCache().remove(USER_CACHE_KEY);
    return { upgraded: true, changes: changes };
  });
}

/**
 * Load full application state for the authenticated user.
 */
function getBootstrapData_(user) {
  const ss = getSpreadsheet_();
  const userSheet = getOrCreateSheet_(ss, 'User', USER_HEADERS);
  const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
  const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
  const setSheet = getOrCreateSheet_(ss, 'Settings', SETTINGS_HEADERS);
  const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);

  const userRows = readSheetObjects_(userSheet);
  const userMap = {};
  const users = userRows
    .filter(function (u) {
      return String(u.Email || '').trim() !== '';
    })
    .map(function (u) {
      const email = String(u.Email || '').trim().toLowerCase();
      const name = String(u.Name || '').trim() || email.split('@')[0];
      userMap[email] = name;
      return {
        name: name,
        email: email,
        role: normalizeRole_(u.Role),
        active: toBool_(u.Active, true),
      };
    });

  const locRows = readSheetObjects_(locSheet);
  const locationMap = {};
  const locations = locRows
    .filter(function (l) {
      return String(l.LocationID || '').trim() !== '';
    })
    .map(function (l, idx) {
      const id = String(l.LocationID).trim();
      const name = String(l.LocationName || '').trim();
      locationMap[id] = name;
      return {
        id: id,
        name: name,
        createdAt: toIsoString_(l.CreatedAt),
        icon: String(l.Icon || (name.indexOf('廚房') !== -1 ? 'utensils' : 'cabinet')),
        sortOrder: l.SortOrder !== '' && l.SortOrder !== undefined ? Number(l.SortOrder) : idx + 1,
        archived: toBool_(l.Archived, false),
      };
    })
    .sort(function (a, b) {
      return a.sortOrder - b.sortOrder;
    });

  const invRows = readSheetObjects_(invSheet);
  const items = invRows
    .filter(function (i) {
      return String(i.ItemID || '').trim() !== '';
    })
    .map(function (i) {
      return {
        id: String(i.ItemID).trim(),
        locationId: String(i.LocationID || '').trim(),
        name: String(i.ItemName || '').trim(),
        quantity: Number(i.Quantity || 0),
        remarks: String(i.Remarks || ''),
        updatedAt: toIsoString_(i.UpdatedAt),
        unit: String(i.Unit || ''),
        category: String(i.Category || '調味醬料'),
        minStock: i.MinStock !== '' && i.MinStock !== undefined ? Number(i.MinStock) : 1,
        earliestExpiryDate: toDateOnlyString_(i.EarliestExpiryDate),
        inShoppingList: toBool_(i.InShoppingList, Number(i.Quantity || 0) <= 0),
        barcode: String(i.Barcode || ''),
        photoUrl: String(i.PhotoUrl || ''),
        archived: toBool_(i.Archived, false),
        archivedAt: toIsoString_(i.ArchivedAt),
        updatedBy: String(i.UpdatedBy || ''),
      };
    });

  const setRows = readSheetObjects_(setSheet);
  const settings = {
    appName: '家居物品存量系統 v2.0',
    appDescription: '跨地點、多角色家居物資存量安全調配平台',
    announcement: '',
    lowStockDefault: 1,
    expiryWarnDays: 30,
    dataVersion: 1,
  };
  setRows.forEach(function (s) {
    const k = String(s.Key || '').trim();
    const v = s.Value;
    if (k === 'AppName') settings.appName = String(v || '');
    if (k === 'AppDescription') settings.appDescription = String(v || '');
    if (k === 'Announcement') settings.announcement = String(v || '');
    if (k === 'LowStockDefault') settings.lowStockDefault = Number(v || 1);
    if (k === 'ExpiryWarnDays') settings.expiryWarnDays = Number(v || 30);
    if (k === 'DataVersion') settings.dataVersion = Number(v || 1);
  });

  const logRows = readSheetObjects_(logSheet);
  const auditLogs = logRows
    .map(function (r) {
      return normalizeAuditRow_(r, locationMap, userMap);
    })
    .sort(function (a, b) {
      return b.timestamp.localeCompare(a.timestamp);
    });

  return {
    user: user,
    users: users,
    locations: locations,
    items: items,
    settings: settings,
    auditLogs: auditLogs,
    dataVersion: settings.dataVersion,
    serverTime: new Date().toISOString(),
  };
}

/**
 * Atomically adjust stock for 1 or more items (used by Optimistic +/- queue, Batch Restock, and Undo).
 */
function batchAdjustStock_(user, adjustments) {
  assertAdmin_(user);
  if (!Array.isArray(adjustments) || adjustments.length === 0) {
    throw createApiError_('BAD_REQUEST', '請提供至少一項存量調整內容。');
  }

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(invSheet, INVENTORY_HEADERS);

    const locMap = {};
    readSheetObjects_(locSheet).forEach(function (l) {
      locMap[String(l.LocationID)] = String(l.LocationName);
    });

    const rows = readSheetObjects_(invSheet);
    const rowById = {};
    rows.forEach(function (r) {
      rowById[String(r.ItemID)] = r;
    });

    const now = new Date().toISOString();
    const logEntries = [];

    adjustments.forEach(function (adj) {
      const row = rowById[String(adj.itemId)];
      if (!row) return;

      const beforeQty = Number(row.Quantity || 0);
      let afterQty = beforeQty;
      if (adj.newQuantity !== undefined && adj.newQuantity !== null) {
        afterQty = Math.max(0, Number(adj.newQuantity));
      } else if (adj.delta !== undefined && adj.delta !== null) {
        afterQty = Math.max(0, beforeQty + Number(adj.delta));
      }

      const delta = afterQty - beforeQty;
      const minStock = row.MinStock !== '' && row.MinStock !== undefined ? Number(row.MinStock) : 1;

      row.Quantity = afterQty;
      row.UpdatedAt = now;
      row.UpdatedBy = user.email;

      if (adj.inShoppingList !== undefined) {
        row.InShoppingList = !!adj.inShoppingList;
      } else if (afterQty === 0) {
        // Improvement #1: Auto-add to shopping list when hitting 0 instead of requiring deletion
        row.InShoppingList = true;
      } else if (delta > 0 && afterQty > minStock) {
        // Restocked above safety threshold -> clear from shopping list
        row.InShoppingList = false;
      }

      writeRowByHeaders_(invSheet, row._rowIndex, headers, row);

      if (delta !== 0) {
        const locId = String(row.LocationID || '');
        const locName = locMap[locId] || locId;
        const noteSuffix = adj.note ? '（' + adj.note + '）' : '';
        logEntries.push({
          timestamp: now,
          userEmail: user.email,
          userName: user.name,
          action: adj.action || 'UPDATE_STOCK',
          targetLocation: locId,
          locationId: locId,
          locationName: locName,
          itemId: String(row.ItemID),
          itemName: String(row.ItemName),
          beforeQty: beforeQty,
          afterQty: afterQty,
          delta: delta,
          details:
            '更新物品 "' +
            row.ItemName +
            '"：數量 ' +
            beforeQty +
            ' -> ' +
            afterQty +
            noteSuffix,
        });
      }
    });

    if (logEntries.length > 0) {
      appendAuditLogs_(logSheet, logEntries);
    }
    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

/**
 * Create or update a single inventory item.
 */
function upsertItem_(user, payload) {
  assertAdmin_(user);
  if (!payload || !String(payload.name || '').trim()) {
    throw createApiError_('BAD_REQUEST', '物品名稱不可為空。');
  }
  if (!String(payload.locationId || '').trim()) {
    throw createApiError_('BAD_REQUEST', '請選擇存放地點。');
  }

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(invSheet, INVENTORY_HEADERS);

    const locMap = {};
    readSheetObjects_(locSheet).forEach(function (l) {
      locMap[String(l.LocationID)] = String(l.LocationName);
    });

    const rows = readSheetObjects_(invSheet);
    const now = new Date().toISOString();
    const existing = payload.id
      ? rows.find(function (r) {
          return String(r.ItemID) === String(payload.id);
        })
      : null;

    const qty = Math.max(0, Number(payload.quantity || 0));
    const minStock = Math.max(0, Number(payload.minStock !== undefined ? payload.minStock : 1));
    const locId = String(payload.locationId).trim();
    const locName = locMap[locId] || locId;

    if (existing) {
      const beforeQty = Number(existing.Quantity || 0);
      existing.LocationID = locId;
      existing.ItemName = String(payload.name).trim();
      existing.Quantity = qty;
      existing.Remarks = String(payload.remarks || '');
      existing.UpdatedAt = now;
      existing.Unit = String(payload.unit || '');
      existing.Category = String(payload.category || '調味醬料');
      existing.MinStock = minStock;
      existing.EarliestExpiryDate = String(payload.earliestExpiryDate || '');
      existing.InShoppingList =
        payload.inShoppingList !== undefined ? !!payload.inShoppingList : qty === 0;
      existing.Barcode = String(payload.barcode || '');
      existing.PhotoUrl = String(payload.photoUrl || '');
      existing.UpdatedBy = user.email;

      writeRowByHeaders_(invSheet, existing._rowIndex, headers, existing);

      appendAuditLogs_(logSheet, [
        {
          timestamp: now,
          userEmail: user.email,
          userName: user.name,
          action: beforeQty !== qty ? 'UPDATE_STOCK' : 'EDIT_ITEM',
          targetLocation: locId,
          locationId: locId,
          locationName: locName,
          itemId: String(existing.ItemID),
          itemName: existing.ItemName,
          beforeQty: beforeQty,
          afterQty: qty,
          delta: qty - beforeQty,
          details:
            beforeQty !== qty
              ? '編輯物品 "' + existing.ItemName + '"：數量 ' + beforeQty + ' -> ' + qty
              : '更新物品資料 "' + existing.ItemName + '"',
        },
      ]);
    } else {
      const newId = 'ITEM_' + Date.now() + '_' + Math.floor(Math.random() * 100);
      const record = {
        ItemID: newId,
        LocationID: locId,
        ItemName: String(payload.name).trim(),
        Quantity: qty,
        Remarks: String(payload.remarks || ''),
        UpdatedAt: now,
        Unit: String(payload.unit || ''),
        Category: String(payload.category || '調味醬料'),
        MinStock: minStock,
        EarliestExpiryDate: String(payload.earliestExpiryDate || ''),
        InShoppingList:
          payload.inShoppingList !== undefined ? !!payload.inShoppingList : qty === 0,
        Barcode: String(payload.barcode || ''),
        PhotoUrl: String(payload.photoUrl || ''),
        Archived: false,
        ArchivedAt: '',
        UpdatedBy: user.email,
      };
      const rowValues = headers.map(function (h) {
        return record[h] !== undefined ? record[h] : '';
      });
      invSheet.appendRow(rowValues);

      appendAuditLogs_(logSheet, [
        {
          timestamp: now,
          userEmail: user.email,
          userName: user.name,
          action: 'ADD_ITEM',
          targetLocation: locId,
          locationId: locId,
          locationName: locName,
          itemId: newId,
          itemName: record.ItemName,
          beforeQty: 0,
          afterQty: qty,
          delta: qty,
          details: '新增物品 "' + record.ItemName + '" 數量：' + qty,
        },
      ]);
    }

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

/**
 * Batch add multiple items (e.g., from Hong Kong household starter templates).
 */
function batchAddItems_(user, itemsPayload) {
  assertAdmin_(user);
  if (!Array.isArray(itemsPayload) || itemsPayload.length === 0) {
    throw createApiError_('BAD_REQUEST', '請選擇至少一項範本物品。');
  }

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(invSheet, INVENTORY_HEADERS);

    const locMap = {};
    readSheetObjects_(locSheet).forEach(function (l) {
      locMap[String(l.LocationID)] = String(l.LocationName);
    });

    const now = new Date().toISOString();
    const rowsToAppend = [];
    const logEntries = [];

    itemsPayload.forEach(function (p, idx) {
      const name = String(p.name || '').trim();
      const locId = String(p.locationId || '').trim();
      if (!name || !locId) return;
      const qty = Math.max(0, Number(p.quantity || 1));
      const newId = 'ITEM_' + (Date.now() + idx) + '_' + Math.floor(Math.random() * 100);
      const record = {
        ItemID: newId,
        LocationID: locId,
        ItemName: name,
        Quantity: qty,
        Remarks: String(p.remarks || ''),
        UpdatedAt: now,
        Unit: String(p.unit || ''),
        Category: String(p.category || '日用品'),
        MinStock: Math.max(0, Number(p.minStock !== undefined ? p.minStock : 1)),
        EarliestExpiryDate: String(p.earliestExpiryDate || ''),
        InShoppingList: qty === 0,
        Barcode: String(p.barcode || ''),
        PhotoUrl: '',
        Archived: false,
        ArchivedAt: '',
        UpdatedBy: user.email,
      };
      rowsToAppend.push(
        headers.map(function (h) {
          return record[h] !== undefined ? record[h] : '';
        })
      );
      logEntries.push({
        timestamp: now,
        userEmail: user.email,
        userName: user.name,
        action: 'ADD_ITEM',
        targetLocation: locId,
        locationId: locId,
        locationName: locMap[locId] || locId,
        itemId: newId,
        itemName: name,
        beforeQty: 0,
        afterQty: qty,
        delta: qty,
        details: '範本批次新增 "' + name + '" 數量：' + qty,
      });
    });

    if (rowsToAppend.length > 0) {
      const startRow = invSheet.getLastRow() + 1;
      invSheet.getRange(startRow, 1, rowsToAppend.length, headers.length).setValues(rowsToAppend);
      appendAuditLogs_(logSheet, logEntries);
      bumpDataVersion_(ss);
    }
    return getBootstrapData_(user);
  });
}

/**
 * Atomic cross-location transfer (e.g. move 1 bottle of 油 from 廳高身櫃：左 to 廚房櫃).
 */
function transferItem_(user, payload) {
  assertAdmin_(user);
  const itemId = String(payload.itemId || '').trim();
  const targetLocId = String(payload.targetLocationId || '').trim();
  const transferQty = Number(payload.quantity || 0);

  if (!itemId || !targetLocId || transferQty <= 0) {
    throw createApiError_('BAD_REQUEST', '調撥參數無效，請確認目標地點與數量。');
  }

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(invSheet, INVENTORY_HEADERS);

    const locMap = {};
    readSheetObjects_(locSheet).forEach(function (l) {
      locMap[String(l.LocationID)] = String(l.LocationName);
    });
    if (!locMap[targetLocId]) {
      throw createApiError_('NOT_FOUND', '找不到目標存放地點。');
    }

    const rows = readSheetObjects_(invSheet);
    const src = rows.find(function (r) {
      return String(r.ItemID) === itemId && !toBool_(r.Archived, false);
    });
    if (!src) {
      throw createApiError_('NOT_FOUND', '找不到要調撥的物品。');
    }
    if (String(src.LocationID) === targetLocId) {
      throw createApiError_('BAD_REQUEST', '目標地點與原地點相同。');
    }

    const srcBefore = Number(src.Quantity || 0);
    if (transferQty > srcBefore) {
      throw createApiError_('BAD_REQUEST', '調撥數量大於現有存量（現有 ' + srcBefore + '）。');
    }

    const now = new Date().toISOString();
    const srcLocId = String(src.LocationID);
    const srcLocName = locMap[srcLocId] || srcLocId;
    const dstLocName = locMap[targetLocId] || targetLocId;

    // Check if an active item with the same name already exists in target location
    const dstMatch = rows.find(function (r) {
      return (
        String(r.LocationID) === targetLocId &&
        String(r.ItemName).trim() === String(src.ItemName).trim() &&
        !toBool_(r.Archived, false)
      );
    });

    if (transferQty === srcBefore && !dstMatch) {
      // Whole item moved cleanly to target location
      src.LocationID = targetLocId;
      src.UpdatedAt = now;
      src.UpdatedBy = user.email;
      writeRowByHeaders_(invSheet, src._rowIndex, headers, src);
    } else {
      // Decrement source
      const srcAfter = srcBefore - transferQty;
      src.Quantity = srcAfter;
      src.UpdatedAt = now;
      src.UpdatedBy = user.email;
      if (srcAfter === 0) src.InShoppingList = true;
      writeRowByHeaders_(invSheet, src._rowIndex, headers, src);

      if (dstMatch) {
        dstMatch.Quantity = Number(dstMatch.Quantity || 0) + transferQty;
        dstMatch.UpdatedAt = now;
        dstMatch.UpdatedBy = user.email;
        if (dstMatch.Quantity > Number(dstMatch.MinStock || 1)) {
          dstMatch.InShoppingList = false;
        }
        writeRowByHeaders_(invSheet, dstMatch._rowIndex, headers, dstMatch);
      } else {
        const newId = 'ITEM_' + Date.now() + '_' + Math.floor(Math.random() * 100);
        const clone = {
          ItemID: newId,
          LocationID: targetLocId,
          ItemName: src.ItemName,
          Quantity: transferQty,
          Remarks: src.Remarks || '',
          UpdatedAt: now,
          Unit: src.Unit || '',
          Category: src.Category || '調味醬料',
          MinStock: src.MinStock !== '' && src.MinStock !== undefined ? src.MinStock : 1,
          EarliestExpiryDate: src.EarliestExpiryDate || '',
          InShoppingList: false,
          Barcode: src.Barcode || '',
          PhotoUrl: src.PhotoUrl || '',
          Archived: false,
          ArchivedAt: '',
          UpdatedBy: user.email,
        };
        invSheet.appendRow(
          headers.map(function (h) {
            return clone[h] !== undefined ? clone[h] : '';
          })
        );
      }
    }

    appendAuditLogs_(logSheet, [
      {
        timestamp: now,
        userEmail: user.email,
        userName: user.name,
        action: 'TRANSFER',
        targetLocation: targetLocId,
        locationId: targetLocId,
        locationName: dstLocName,
        itemId: itemId,
        itemName: String(src.ItemName),
        beforeQty: srcBefore,
        afterQty: srcBefore - transferQty,
        delta: transferQty,
        details:
          '調撥 "' +
          src.ItemName +
          '" × ' +
          transferQty +
          '：由「' +
          srcLocName +
          '」移至「' +
          dstLocName +
          '」',
      },
    ]);

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

/**
 * Soft-delete (archive), restore, or permanently purge an item.
 */
function setItemArchiveState_(user, itemId, archived, permanentPurge) {
  assertAdmin_(user);
  return withLock_(function () {
    const ss = getSpreadsheet_();
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(invSheet, INVENTORY_HEADERS);

    const locMap = {};
    readSheetObjects_(locSheet).forEach(function (l) {
      locMap[String(l.LocationID)] = String(l.LocationName);
    });

    const rows = readSheetObjects_(invSheet);
    const target = rows.find(function (r) {
      return String(r.ItemID) === String(itemId);
    });
    if (!target) {
      throw createApiError_('NOT_FOUND', '找不到指定物品。');
    }

    const now = new Date().toISOString();
    const locId = String(target.LocationID || '');
    const locName = locMap[locId] || locId;

    if (permanentPurge) {
      invSheet.deleteRow(target._rowIndex);
      appendAuditLogs_(logSheet, [
        {
          timestamp: now,
          userEmail: user.email,
          userName: user.name,
          action: 'DELETE_ITEM',
          targetLocation: locId,
          locationId: locId,
          locationName: locName,
          itemId: String(target.ItemID),
          itemName: String(target.ItemName),
          details: '永久刪除回收筒物品 "' + target.ItemName + '"',
        },
      ]);
    } else {
      target.Archived = !!archived;
      target.ArchivedAt = archived ? now : '';
      target.UpdatedAt = now;
      target.UpdatedBy = user.email;
      writeRowByHeaders_(invSheet, target._rowIndex, headers, target);

      appendAuditLogs_(logSheet, [
        {
          timestamp: now,
          userEmail: user.email,
          userName: user.name,
          action: archived ? 'ARCHIVE_ITEM' : 'RESTORE_ITEM',
          targetLocation: locId,
          locationId: locId,
          locationName: locName,
          itemId: String(target.ItemID),
          itemName: String(target.ItemName),
          details: archived
            ? '將物品 "' + target.ItemName + '" 移入回收筒'
            : '從回收筒還原物品 "' + target.ItemName + '"',
        },
      ]);
    }

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

function toggleShoppingList_(user, itemId, inShoppingList) {
  assertAdmin_(user);
  return withLock_(function () {
    const ss = getSpreadsheet_();
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const headers = ensureHeaders_(invSheet, INVENTORY_HEADERS);
    const rows = readSheetObjects_(invSheet);
    const target = rows.find(function (r) {
      return String(r.ItemID) === String(itemId);
    });
    if (!target) throw createApiError_('NOT_FOUND', '找不到指定物品。');

    target.InShoppingList = !!inShoppingList;
    target.UpdatedAt = new Date().toISOString();
    target.UpdatedBy = user.email;
    writeRowByHeaders_(invSheet, target._rowIndex, headers, target);

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

function createLocation_(user, payload) {
  assertAdmin_(user);
  const name = String(payload.name || '').trim();
  if (!name) throw createApiError_('BAD_REQUEST', '地點名稱不可為空。');

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(locSheet, LOCATION_HEADERS);
    const rows = readSheetObjects_(locSheet);

    const now = new Date().toISOString();
    const newId = 'LOC_' + Date.now();
    const record = {
      LocationID: newId,
      LocationName: name,
      CreatedAt: now,
      Icon: String(payload.icon || 'cabinet'),
      SortOrder: rows.length + 1,
      Archived: false,
    };
    locSheet.appendRow(
      headers.map(function (h) {
        return record[h] !== undefined ? record[h] : '';
      })
    );

    appendAuditLogs_(logSheet, [
      {
        timestamp: now,
        userEmail: user.email,
        userName: user.name,
        action: 'CREATE_LOCATION',
        targetLocation: name,
        locationId: newId,
        locationName: name,
        details: '成功建立新地點 "' + name + '"',
      },
    ]);

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

function updateLocation_(user, payload) {
  assertAdmin_(user);
  const locId = String(payload.id || '').trim();
  const name = String(payload.name || '').trim();
  if (!locId || !name) throw createApiError_('BAD_REQUEST', '請輸入有效的地點名稱。');

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);
    const headers = ensureHeaders_(locSheet, LOCATION_HEADERS);
    const rows = readSheetObjects_(locSheet);
    const target = rows.find(function (r) {
      return String(r.LocationID) === locId;
    });
    if (!target) throw createApiError_('NOT_FOUND', '找不到指定地點。');

    const oldName = String(target.LocationName);
    target.LocationName = name;
    if (payload.icon) target.Icon = String(payload.icon);
    if (payload.sortOrder !== undefined) target.SortOrder = Number(payload.sortOrder);
    writeRowByHeaders_(locSheet, target._rowIndex, headers, target);

    appendAuditLogs_(logSheet, [
      {
        timestamp: new Date().toISOString(),
        userEmail: user.email,
        userName: user.name,
        action: 'RENAME_LOCATION',
        targetLocation: name,
        locationId: locId,
        locationName: name,
        details: '更新地點 "' + oldName + '" -> "' + name + '"',
      },
    ]);

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

/**
 * Safe location deletion: refuses deletion if active items remain inside.
 */
function deleteLocation_(user, payload) {
  assertAdmin_(user);
  const locId = String(payload.id || '').trim();
  if (!locId) throw createApiError_('BAD_REQUEST', '缺少地點 ID。');

  return withLock_(function () {
    const ss = getSpreadsheet_();
    const locSheet = getOrCreateSheet_(ss, 'Locations', LOCATION_HEADERS);
    const invSheet = getOrCreateSheet_(ss, 'Inventory', INVENTORY_HEADERS);
    const logSheet = getOrCreateSheet_(ss, 'AuditLog', AUDIT_HEADERS);

    const locRows = readSheetObjects_(locSheet);
    const target = locRows.find(function (r) {
      return String(r.LocationID) === locId;
    });
    if (!target) throw createApiError_('NOT_FOUND', '找不到指定地點。');

    const activeItems = readSheetObjects_(invSheet).filter(function (i) {
      return String(i.LocationID) === locId && !toBool_(i.Archived, false);
    });
    if (activeItems.length > 0) {
      throw createApiError_(
        'CONFLICT',
        '地點「' +
          target.LocationName +
          '」仍有 ' +
          activeItems.length +
          ' 項物品，為防誤刪請先將物品調撥至其他地點或移入回收筒。'
      );
    }

    locSheet.deleteRow(target._rowIndex);
    appendAuditLogs_(logSheet, [
      {
        timestamp: new Date().toISOString(),
        userEmail: user.email,
        userName: user.name,
        action: 'DELETE_LOCATION',
        targetLocation: String(target.LocationName),
        locationId: locId,
        locationName: String(target.LocationName),
        details: '安全刪除空地點 "' + target.LocationName + '"',
      },
    ]);

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}

function updateSettings_(user, updates) {
  assertAdmin_(user);
  return withLock_(function () {
    const ss = getSpreadsheet_();
    const setSheet = getOrCreateSheet_(ss, 'Settings', SETTINGS_HEADERS);
    const headers = ensureHeaders_(setSheet, SETTINGS_HEADERS);
    const rows = readSheetObjects_(setSheet);
    const rowByKey = {};
    rows.forEach(function (r) {
      rowByKey[String(r.Key)] = r;
    });

    const keyMap = {
      appName: 'AppName',
      appDescription: 'AppDescription',
      announcement: 'Announcement',
      lowStockDefault: 'LowStockDefault',
      expiryWarnDays: 'ExpiryWarnDays',
    };

    Object.keys(keyMap).forEach(function (camel) {
      if (updates[camel] === undefined) return;
      const sheetKey = keyMap[camel];
      const value = String(updates[camel]);
      if (rowByKey[sheetKey]) {
        writeRowByHeaders_(setSheet, rowByKey[sheetKey]._rowIndex, headers, {
          Key: sheetKey,
          Value: value,
        });
      } else {
        setSheet.appendRow([sheetKey, value]);
      }
    });

    bumpDataVersion_(ss);
    return getBootstrapData_(user);
  });
}
