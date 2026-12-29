/**
 * xlsxExport.js — Pure zero-dependency 5-sheet Excel (.xlsx / OOXML) & JSON backup generator.
 * Exports User, Locations, Inventory, Settings, and AuditLog tabs compatible with Excel,
 * Apple Numbers, and Google Sheets, working 100% offline in the browser or Node.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildWorksheetXml(headers, rows) {
  const allRows = [headers, ...rows];
  const rowXml = allRows
    .map((row, rIdx) => {
      const rNum = rIdx + 1;
      const cells = row
        .map((val, cIdx) => {
          const ref = `${colLetter(cIdx)}${rNum}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}" t="n"><v>${val}</v></c>`;
          }
          if (typeof val === 'boolean') {
            return `<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cells}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXml}</sheetData>
</worksheet>`;
}

/**
 * Pack files into an uncompressed (STORE) ZIP Uint8Array — valid OOXML .xlsx container.
 */
function buildZip(files) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const dataBytes = typeof file.content === 'string' ? enc.encode(file.content) : file.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + size;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

/**
 * Generate a 5-sheet .xlsx Uint8Array matching the Google Sheet schema.
 */
export function buildInventoryXlsxBytes(state) {
  const sheets = [
    {
      name: 'User',
      headers: ['Name', 'Email', 'Role', 'Active'],
      rows: (state.users || []).map((u) => [u.name, u.email, u.role, u.active !== false]),
    },
    {
      name: 'Locations',
      headers: ['LocationID', 'LocationName', 'CreatedAt', 'Icon', 'SortOrder', 'Archived'],
      rows: (state.locations || []).map((l) => [
        l.id,
        l.name,
        l.createdAt || '',
        l.icon || '',
        Number(l.sortOrder || 0),
        !!l.archived,
      ]),
    },
    {
      name: 'Inventory',
      headers: [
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
      ],
      rows: (state.items || []).map((i) => [
        i.id,
        i.locationId,
        i.name,
        Number(i.quantity || 0),
        i.remarks || '',
        i.updatedAt || '',
        i.unit || '',
        i.category || '',
        Number(i.minStock ?? 1),
        i.earliestExpiryDate || '',
        !!i.inShoppingList,
        i.barcode || '',
        i.photoUrl || '',
        !!i.archived,
        i.archivedAt || '',
        i.updatedBy || '',
      ]),
    },
    {
      name: 'Settings',
      headers: ['Key', 'Value'],
      rows: [
        ['AppName', state.settings?.appName || ''],
        ['AppDescription', state.settings?.appDescription || ''],
        ['Announcement', state.settings?.announcement || ''],
        ['LowStockDefault', String(state.settings?.lowStockDefault ?? 1)],
        ['ExpiryWarnDays', String(state.settings?.expiryWarnDays ?? 30)],
        ['DataVersion', String(state.settings?.dataVersion ?? 1)],
      ],
    },
    {
      name: 'AuditLog',
      headers: [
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
      ],
      rows: (state.auditLogs || []).map((l) => [
        l.logId || '',
        l.timestamp || '',
        l.userEmail || '',
        l.action || '',
        l.targetLocation || l.locationId || '',
        l.details || '',
        l.locationId || '',
        l.itemId || '',
        l.itemName || '',
        l.beforeQty ?? '',
        l.afterQty ?? '',
        l.delta ?? '',
        l.userName || '',
      ]),
    },
  ];

  const contentTypesOverrides = sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const workbookSheetsXml = sheets
    .map(
      (s, i) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    )
    .join('');

  const workbookRelsXml = sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('');

  const files = [
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${contentTypesOverrides}
</Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheetsXml}</sheets>
</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${workbookRelsXml}
</Relationships>`,
    },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildWorksheetXml(s.headers, s.rows),
    })),
  ];

  return buildZip(files);
}

export function triggerFileDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function downloadXlsxBackup(state) {
  const bytes = buildInventoryXlsxBytes(state);
  const dateTag = new Date().toISOString().slice(0, 10);
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerFileDownload(blob, `home-inventory-backup-${dateTag}.xlsx`);
}

export function downloadJsonBackup(state) {
  const dateTag = new Date().toISOString().slice(0, 10);
  const payload = {
    exportedAt: new Date().toISOString(),
    version: '2.0',
    users: state.users,
    locations: state.locations,
    items: state.items,
    settings: state.settings,
    auditLogs: state.auditLogs,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  triggerFileDownload(blob, `home-inventory-backup-${dateTag}.json`);
}
