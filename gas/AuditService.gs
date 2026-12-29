/**
 * AuditService.gs — Structured audit logging compatible with v1.3 columns A–F
 * and extended columns G–M for filtering & consumption analytics.
 */

const AUDIT_HEADERS = [
  'LogID',
  'Timestamp',
  'UserEmail',
  'Action',
  'TargetLocation',
  'Details',
  'LocationID',
  'ItemID',
  'ItemName',
  'BeforeQty',
  'AfterQty',
  'Delta',
  'UserName',
];

function generateLogId_() {
  return 'LOG_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
}

/**
 * Append one or more structured audit log entries in a single batch write.
 */
function appendAuditLogs_(sheet, entries) {
  if (!entries || !entries.length) return;
  const headers = ensureHeaders_(sheet, AUDIT_HEADERS);
  const rows = entries.map(function (entry) {
    const record = {
      LogID: entry.logId || generateLogId_(),
      Timestamp: entry.timestamp || new Date().toISOString(),
      UserEmail: entry.userEmail || '',
      Action: entry.action || 'UNKNOWN',
      TargetLocation: entry.targetLocation || entry.locationName || entry.locationId || '',
      Details: entry.details || '',
      LocationID: entry.locationId || '',
      ItemID: entry.itemId || '',
      ItemName: entry.itemName || '',
      BeforeQty: entry.beforeQty !== undefined && entry.beforeQty !== null ? entry.beforeQty : '',
      AfterQty: entry.afterQty !== undefined && entry.afterQty !== null ? entry.afterQty : '',
      Delta: entry.delta !== undefined && entry.delta !== null ? entry.delta : '',
      UserName: entry.userName || '',
    };
    return headers.map(function (h) {
      return record[h] !== undefined ? record[h] : '';
    });
  });

  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, rows.length, headers.length).setValues(rows);
}

/**
 * Parse legacy v1.3 Chinese details strings into structured fields so historical
 * 63+ logs seamlessly participate in v2.0 filters and consumption charts.
 */
function normalizeAuditRow_(row, locationMap, userMap) {
  const action = String(row.Action || '').trim();
  const details = String(row.Details || '');
  const targetRaw = String(row.TargetLocation || '');

  let locationId = String(row.LocationID || '').trim();
  let locationName = '';
  if (locationId && locationMap[locationId]) {
    locationName = locationMap[locationId];
  } else if (targetRaw && locationMap[targetRaw]) {
    locationId = targetRaw;
    locationName = locationMap[targetRaw];
  } else {
    locationName = targetRaw;
  }

  let itemName = String(row.ItemName || '').trim();
  let beforeQty = row.BeforeQty !== '' && row.BeforeQty !== undefined ? Number(row.BeforeQty) : null;
  let afterQty = row.AfterQty !== '' && row.AfterQty !== undefined ? Number(row.AfterQty) : null;
  let delta = row.Delta !== '' && row.Delta !== undefined ? Number(row.Delta) : null;

  // Fallback parser for v1.3 log entries
  if (!itemName) {
    const nameMatch = details.match(/"([^"]+)"/);
    if (nameMatch) itemName = nameMatch[1];
  }
  if (beforeQty === null && afterQty === null && action === 'UPDATE_STOCK') {
    const qtyMatch = details.match(/(\d+)\s*->\s*(\d+)/);
    if (qtyMatch) {
      beforeQty = Number(qtyMatch[1]);
      afterQty = Number(qtyMatch[2]);
      delta = afterQty - beforeQty;
    }
  }
  if (afterQty === null && action === 'ADD_ITEM') {
    const addMatch = details.match(/數量[：:]\s*(\d+)/);
    if (addMatch) {
      beforeQty = 0;
      afterQty = Number(addMatch[1]);
      delta = afterQty;
    }
  }

  const email = String(row.UserEmail || '').trim().toLowerCase();
  const userName = String(row.UserName || '').trim() || (userMap[email] || email);

  return {
    logId: String(row.LogID || ''),
    timestamp: String(row.Timestamp || ''),
    userEmail: email,
    userName: userName,
    action: action,
    targetLocation: targetRaw,
    locationId: locationId,
    locationName: locationName,
    itemId: String(row.ItemID || ''),
    itemName: itemName,
    beforeQty: beforeQty,
    afterQty: afterQty,
    delta: delta,
    details: details,
  };
}
