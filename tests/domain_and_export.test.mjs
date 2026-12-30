import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

import {
  computeConsumptionAnalytics,
  computeShoppingList,
  createSafeDemoData,
  getExpiryInfo,
  getStockStatus,
  normalizeImportedBackup,
} from '../docs/src/lib/domain.js';
import { buildInventoryXlsxBytes } from '../docs/src/lib/xlsxExport.js';

test('getStockStatus classifies out, low, and ok using custom minStock', () => {
  assert.equal(getStockStatus({ quantity: 0, minStock: 1 }), 'out');
  assert.equal(getStockStatus({ quantity: 2, minStock: 2 }), 'low');
  assert.equal(getStockStatus({ quantity: 3, minStock: 2 }), 'ok');
  assert.equal(getStockStatus({ quantity: 1 }), 'low');
});

test('getExpiryInfo calculates expired, danger (<=7d), warn (<=30d), and ok', () => {
  const fixedNow = new Date('2026-12-29T00:00:00Z');
  assert.equal(getExpiryInfo('2026-12-25', 30, fixedNow).status, 'expired');
  assert.equal(getExpiryInfo('2026-12-29', 30, fixedNow).status, 'danger');
  assert.equal(getExpiryInfo('2027-01-03', 30, fixedNow).status, 'danger');
  assert.equal(getExpiryInfo('2027-01-15', 30, fixedNow).status, 'warn');
  assert.equal(getExpiryInfo('2027-06-01', 30, fixedNow).status, 'ok');
  assert.equal(getExpiryInfo('', 30, fixedNow).status, 'none');
});

test('computeShoppingList prioritizes out-of-stock, then low-stock, then pinned items', () => {
  const items = [
    { id: '1', name: '豉油', quantity: 9, minStock: 2, inShoppingList: false, archived: false },
    { id: '2', name: '腐乳', quantity: 1, minStock: 1, inShoppingList: false, archived: false },
    { id: '3', name: '茄汁', quantity: 0, minStock: 1, inShoppingList: true, archived: false },
    { id: '4', name: '麻油', quantity: 5, minStock: 1, inShoppingList: true, archived: false },
    { id: '5', name: '已封存', quantity: 0, minStock: 1, inShoppingList: true, archived: true },
  ];
  const list = computeShoppingList(items, 1);
  assert.deepEqual(
    list.map((i) => i.id),
    ['3', '2', '4']
  );
  assert.equal(list[0].stockStatus, 'out');
  assert.equal(list[1].stockStatus, 'low');
  assert.equal(list[2].reason, '手動加入');
});

test('computeConsumptionAnalytics parses legacy v1.3 Chinese logs and structured v2.0 logs', () => {
  const logs = [
    {
      action: 'UPDATE_STOCK',
      userEmail: 'a@example.com',
      userName: 'A',
      details: '更新物品 "油"：數量 9 -> 8',
    },
    {
      action: 'UPDATE_STOCK',
      userEmail: 'b@example.com',
      userName: 'B',
      itemName: '蠔油',
      delta: 2,
      details: '更新物品 "蠔油"：數量 5 -> 7',
    },
    {
      action: 'UPDATE_STOCK',
      userEmail: 'b@example.com',
      userName: 'B',
      details: '更新物品 "油"：數量 8 -> 6',
    },
  ];
  const analytics = computeConsumptionAnalytics(logs, [{ quantity: 8, archived: false }]);
  assert.equal(analytics.totalConsumed, 3);
  assert.equal(analytics.totalRestocked, 2);
  assert.equal(analytics.topConsumed[0].name, '油');
  assert.equal(analytics.topConsumed[0].count, 3);
  assert.equal(analytics.topRestocked[0].name, '蠔油');
});

test('normalizeImportedBackup fixes 廰 -> 廳 typo and preserves all records', () => {
  const localSeedPath = path.resolve(process.cwd(), 'data/seed_data.json');
  const raw = fs.existsSync(localSeedPath)
    ? JSON.parse(fs.readFileSync(localSeedPath, 'utf8'))
    : {
        users: [{ Name: 'Test', Email: 't@example.com', Role: 'Admin' }],
        locations: [
          { LocationID: 'LOC_1', LocationName: '廚房櫃', CreatedAt: '2026-06-28T00:00:00Z' },
          { LocationID: 'LOC_2', LocationName: '廰高身櫃：左', CreatedAt: '2026-06-28T00:00:00Z' },
        ],
        inventory: [
          { ItemID: 'I1', LocationID: 'LOC_1', ItemName: '豉油', Quantity: 9, Remarks: '' },
        ],
        settings: [{ Key: 'AppName', Value: '家居物品存量系統 v1.3' }],
        auditLogs: [
          {
            LogID: 'L1',
            Timestamp: '2026-07-11T05:26:55Z',
            UserEmail: 't@example.com',
            Action: 'UPDATE_STOCK',
            TargetLocation: 'LOC_1',
            Details: '更新物品 "豉油"：數量 9 -> 8',
          },
        ],
      };

  const normalized = normalizeImportedBackup(raw);
  assert.ok(normalized.locations.every((l) => !l.name.includes('廰')));
  assert.ok(normalized.locations.some((l) => l.name.includes('廳高身櫃：左')));
  assert.ok(normalized.settings.appName.includes('v2.0'));

  if (fs.existsSync(localSeedPath)) {
    assert.equal(normalized.users.length, 4);
    assert.equal(normalized.locations.length, 3);
    assert.equal(normalized.items.length, 20);
    assert.equal(
      normalized.items.reduce((s, i) => s + i.quantity, 0),
      81
    );
    assert.equal(normalized.auditLogs.length, 63);
  }
});

test('buildInventoryXlsxBytes generates a valid 5-sheet OOXML .xlsx ZIP archive', () => {
  const demo = createSafeDemoData('admin');
  const bytes = buildInventoryXlsxBytes(demo);
  // Check ZIP PK magic header
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);

  // Verify ZIP integrity & all 5 worksheets via Python zipfile + ElementTree
  const tmpPath = '/tmp/uhi_test_export.xlsx';
  fs.writeFileSync(tmpPath, bytes);
  const out = execFileSync('python3', [
    '-c',
    `
import zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile("${tmpPath}") as z:
    assert z.testzip() is None
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    names = [el.attrib["name"] for el in wb.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet")]
    assert names == ["User", "Locations", "Inventory", "Settings", "AuditLog"], names
    for i in range(1, 6):
        ET.fromstring(z.read(f"xl/worksheets/sheet{i}.xml"))
print("XLSX_VALID_5_SHEETS")
`,
  ])
    .toString()
    .trim();
  assert.equal(out, 'XLSX_VALID_5_SHEETS');
  fs.unlinkSync(tmpPath);
});

test('all GAS .gs backend scripts parse cleanly in V8', () => {
  for (const file of ['gas/Auth.gs', 'gas/AuditService.gs', 'gas/SheetRepo.gs', 'gas/Code.gs']) {
    const src = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
    assert.doesNotThrow(() => new vm.Script(src, { filename: file }));
  }
});

test('theme preferences normalize modes and validate all 5 colour schemes', async () => {
  const { COLOR_SCHEMES, normalizeThemePrefs, resolveEffectiveMode } = await import(
    '../docs/src/lib/theme.js'
  );
  assert.equal(COLOR_SCHEMES.length, 5);
  assert.deepEqual(normalizeThemePrefs({ mode: 'dark', scheme: 'ocean' }), {
    mode: 'dark',
    scheme: 'ocean',
  });
  assert.deepEqual(normalizeThemePrefs({ mode: 'invalid', scheme: 'unknown' }), {
    mode: 'system',
    scheme: 'sage',
  });
  assert.equal(resolveEffectiveMode('system', true), 'dark');
  assert.equal(resolveEffectiveMode('system', false), 'light');
  assert.equal(resolveEffectiveMode('light', true), 'light');
  assert.equal(resolveEffectiveMode('dark', false), 'dark');
});

test('magic setup link payload encodes and decodes GAS URL + Client ID cleanly', async () => {
  const { encodeSetupPayload, decodeSetupPayload } = await import('../docs/src/lib/api.js');
  const encoded = encodeSetupPayload({
    gasApiUrl: 'https://script.google.com/macros/s/DEMO/exec',
    googleClientId: '12345.apps.googleusercontent.com',
  });
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeSetupPayload(encoded), {
    gasApiUrl: 'https://script.google.com/macros/s/DEMO/exec',
    googleClientId: '12345.apps.googleusercontent.com',
  });
  assert.equal(decodeSetupPayload('not-valid-base64!!!'), null);
});

test('multi-barcode helpers parse, serialize, deduplicate, and match brands cleanly', async () => {
  const { parseBarcodes, serializeBarcodes, addBarcodeEntry, findItemByBarcode } = await import(
    '../docs/src/lib/domain.js'
  );

  // Backward compatible with legacy single barcode
  assert.deepEqual(parseBarcodes('4890008100308'), [{ code: '4890008100308', label: '' }]);

  // Multi-brand add, dedupe, and label update
  let list = addBarcodeEntry('4890008100308|李錦記頭抽', '4890001002347', '淘大金標');
  list = addBarcodeEntry(list, '4890008100308', '李錦記特級鮮味生抽');
  assert.equal(list.length, 2);
  assert.equal(list[0].label, '李錦記特級鮮味生抽');

  const serialized = serializeBarcodes(list);
  assert.equal(serialized, '4890008100308|李錦記特級鮮味生抽\n4890001002347|淘大金標');
  assert.deepEqual(parseBarcodes(serialized), list);

  const items = [
    { id: 'A', name: '豉油', barcode: serialized, archived: false },
    { id: 'B', name: '油', barcode: '4891234567893|獅球嘜', archived: false },
  ];
  const hit = findItemByBarcode(items, '4890001002347');
  assert.equal(hit?.item.id, 'A');
  assert.equal(hit?.entry.label, '淘大金標');
  assert.equal(findItemByBarcode(items, '9999999999999'), null);
});

test('offline EAN-13 (normal, upside-down, uneven shading) and EAN-8 ImageData decoding works accurately', async () => {
  const { decodeEanFromImageData, isValidEanChecksum } = await import(
    '../docs/src/lib/barcodeDecoder.js'
  );

  // Standard GS1 encoding tables to synthesize real retail barcode bitmaps
  const L = [
    '0001101', '0011001', '0010011', '0111101', '0100011',
    '0110001', '0101111', '0111011', '0110111', '0001011',
  ];
  const G = [
    '0100111', '0110011', '0011011', '0100001', '0011101',
    '0111001', '0000101', '0010001', '0001001', '0010111',
  ];
  const R = [
    '1110010', '1100110', '1101100', '1000010', '1011100',
    '1001110', '1010000', '1000100', '1001000', '1110100',
  ];
  const PARITY = [
    'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
    'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL',
  ];

  function encodeEan13Bits(code13) {
    assert.ok(isValidEanChecksum(code13));
    const p = PARITY[Number(code13[0])];
    let bits = '000000000000101'; // quiet zone + start guard
    for (let i = 0; i < 6; i++) {
      const d = Number(code13[i + 1]);
      bits += p[i] === 'L' ? L[d] : G[d];
    }
    bits += '01010'; // center guard
    for (let i = 0; i < 6; i++) {
      bits += R[Number(code13[i + 7])];
    }
    bits += '101000000000000'; // end guard + quiet zone
    return bits;
  }

  function encodeEan8Bits(code8) {
    assert.ok(isValidEanChecksum(code8));
    let bits = '0000000000101';
    for (let i = 0; i < 4; i++) bits += L[Number(code8[i])];
    bits += '01010';
    for (let i = 4; i < 8; i++) bits += R[Number(code8[i])];
    bits += '1010000000000';
    return bits;
  }

  function renderBitsToRgba(bits, modulePx = 4, height = 80, shaded = false) {
    const width = bits.length * modulePx;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = bits[Math.floor(x / modulePx)] === '1';
        // Simulate curved-bottle uneven lighting gradient when shaded=true
        const shade = shaded ? Math.round((x / width) * 70) : 0;
        const lum = bit ? 22 + shade : 245 - Math.round(shade * 0.7);
        const idx = (y * width + x) * 4;
        data[idx] = lum;
        data[idx + 1] = lum;
        data[idx + 2] = lum;
        data[idx + 3] = 255;
      }
    }
    return { data, width, height };
  }

  // Test 1: Hong Kong EAN-13 (489 prefix) normal
  const hkCode = '4890008100309';
  assert.equal(decodeEanFromImageData(renderBitsToRgba(encodeEan13Bits(hkCode), 4, 80, false)), hkCode);

  // Test 2: Hong Kong EAN-13 with uneven lighting / shadow across curved bottle
  assert.equal(decodeEanFromImageData(renderBitsToRgba(encodeEan13Bits(hkCode), 5, 100, true)), hkCode);

  // Test 3: Upside-down bottle (reversed scanline)
  const jpCode = '4901515111150';
  const reversedBits = encodeEan13Bits(jpCode).split('').reverse().join('');
  assert.equal(decodeEanFromImageData(renderBitsToRgba(reversedBits, 4, 80, false)), jpCode);

  // Test 4: EAN-8
  const ean8 = '48912341';
  assert.equal(decodeEanFromImageData(renderBitsToRgba(encodeEan8Bits(ean8), 4, 80, true)), ean8);
});



