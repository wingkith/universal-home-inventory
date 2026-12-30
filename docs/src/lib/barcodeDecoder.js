/**
 * barcodeDecoder.js — Cross-platform hybrid barcode decoding engine for iOS Safari,
 * Android Chrome, iPadOS, and Desktop browsers.
 *
 * Layer 1: Native BarcodeDetector API (when supported by browser)
 * Layer 2: Built-in zero-dependency pure-JS EAN-13 / UPC-A / EAN-8 scanline decoder
 *          (works 100% offline on iOS Safari & every browser with Canvas 2D!)
 * Layer 3: Optional @zxing/library fallback (for Code-128 / QR / angled barcodes when online)
 */

// Normalized 4-bar run-length patterns for EAN/UPC digits (sum of 4 runs = 7 modules)
const L_PATTERNS = [
  [3, 2, 1, 1], // 0
  [2, 2, 2, 1], // 1
  [2, 1, 2, 2], // 2
  [1, 4, 1, 1], // 3
  [1, 1, 3, 2], // 4
  [1, 2, 3, 1], // 5
  [1, 1, 1, 4], // 6
  [1, 3, 1, 2], // 7
  [1, 2, 1, 3], // 8
  [3, 1, 1, 2], // 9
];

// G-codes are the reverse of L-codes
const G_PATTERNS = L_PATTERNS.map((p) => [...p].reverse());

// EAN-13 first-digit parity encoding for left 6 digits (0 = L, 1 = G)
const EAN13_PARITY = {
  '000000': '0',
  '001011': '1',
  '001101': '2',
  '001110': '3',
  '010011': '4',
  '011001': '5',
  '011100': '6',
  '010101': '7',
  '010110': '8',
  '011010': '9',
};

export function isValidEanChecksum(code) {
  if (!/^\d{8}$|^\d{12}$|^\d{13}$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  // Standard GS1 Mod-10 weighting from rightmost payload digit: 3, 1, 3, 1, ...
  for (let i = digits.length - 1, pos = 0; i >= 0; i--, pos++) {
    sum += digits[i] * (pos % 2 === 0 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  return check === expected;
}

function matchDigit(runs4, allowG) {
  const total = runs4[0] + runs4[1] + runs4[2] + runs4[3];
  if (total <= 0) return null;
  const unit = total / 7;
  const norm = [runs4[0] / unit, runs4[1] / unit, runs4[2] / unit, runs4[3] / unit];

  let bestDigit = -1;
  let bestParity = '0';
  let bestErr = Infinity;

  for (let d = 0; d < 10; d++) {
    const lp = L_PATTERNS[d];
    const errL =
      Math.abs(norm[0] - lp[0]) +
      Math.abs(norm[1] - lp[1]) +
      Math.abs(norm[2] - lp[2]) +
      Math.abs(norm[3] - lp[3]);
    if (errL < bestErr) {
      bestErr = errL;
      bestDigit = d;
      bestParity = '0';
    }
    if (allowG) {
      const gp = G_PATTERNS[d];
      const errG =
        Math.abs(norm[0] - gp[0]) +
        Math.abs(norm[1] - gp[1]) +
        Math.abs(norm[2] - gp[2]) +
        Math.abs(norm[3] - gp[3]);
      if (errG < bestErr) {
        bestErr = errG;
        bestDigit = d;
        bestParity = '1';
      }
    }
  }

  // Reject noisy patterns with high module-width distortion
  if (bestErr > 1.45) return null;
  return { digit: bestDigit, parity: bestParity, err: bestErr };
}

function isStartOrEndGuard(r0, r1, r2) {
  const unit = (r0 + r1 + r2) / 3;
  if (unit <= 0) return false;
  return (
    Math.abs(r0 / unit - 1) < 0.65 &&
    Math.abs(r1 / unit - 1) < 0.65 &&
    Math.abs(r2 / unit - 1) < 0.65
  );
}

function isCenterGuard(runs, idx) {
  const sum = runs[idx] + runs[idx + 1] + runs[idx + 2] + runs[idx + 3] + runs[idx + 4];
  const unit = sum / 5;
  if (unit <= 0) return false;
  for (let k = 0; k < 5; k++) {
    if (Math.abs(runs[idx + k] / unit - 1) > 0.72) return false;
  }
  return true;
}

/**
 * Convert a 1D grayscale row into alternating [color, runLength] segments using
 * local adaptive thresholding (robust against uneven lighting on curved bottles).
 */
function binarizeRowToRuns(grayRow, windowHalf = 24, bias = 6) {
  const len = grayRow.length;
  // Prefix sum for O(1) local mean
  const prefix = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + grayRow[i];

  const runs = [];
  const colors = [];
  let curColor = -1;
  let curLen = 0;

  for (let i = 0; i < len; i++) {
    const lo = Math.max(0, i - windowHalf);
    const hi = Math.min(len, i + windowHalf + 1);
    const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
    const isDark = grayRow[i] < localMean - bias ? 1 : 0;

    if (isDark === curColor) {
      curLen++;
    } else {
      if (curColor !== -1) {
        colors.push(curColor);
        runs.push(curLen);
      }
      curColor = isDark;
      curLen = 1;
    }
  }
  if (curColor !== -1) {
    colors.push(curColor);
    runs.push(curLen);
  }
  return { runs, colors };
}

function decodeEan13FromRuns(runs, colors) {
  // EAN-13 has 59 alternating bars/spaces starting with a dark bar (color === 1)
  if (runs.length < 59) return null;

  for (let i = 0; i <= runs.length - 59; i++) {
    if (colors[i] !== 1) continue;
    // Quiet zone check on left if available
    if (i > 0 && runs[i - 1] < runs[i] * 1.8) continue;
    if (!isStartOrEndGuard(runs[i], runs[i + 1], runs[i + 2])) continue;
    if (!isCenterGuard(runs, i + 27)) continue;
    if (!isStartOrEndGuard(runs[i + 56], runs[i + 57], runs[i + 58])) continue;

    let parityBits = '';
    let digits = '';
    let ok = true;

    // Left 6 digits (start at i+3, each digit = 4 runs: space, bar, space, bar)
    for (let d = 0; d < 6; d++) {
      const off = i + 3 + d * 4;
      const m = matchDigit([runs[off], runs[off + 1], runs[off + 2], runs[off + 3]], true);
      if (!m) {
        ok = false;
        break;
      }
      digits += String(m.digit);
      parityBits += m.parity;
    }
    if (!ok) continue;

    const firstDigit = EAN13_PARITY[parityBits];
    if (firstDigit === undefined) continue;

    // Right 6 digits (start at i+32, each digit = 4 runs: bar, space, bar, space -> R-codes match L_PATTERNS!)
    for (let d = 0; d < 6; d++) {
      const off = i + 32 + d * 4;
      const m = matchDigit([runs[off], runs[off + 1], runs[off + 2], runs[off + 3]], false);
      if (!m) {
        ok = false;
        break;
      }
      digits += String(m.digit);
    }
    if (!ok) continue;

    const fullCode = firstDigit + digits;
    if (isValidEanChecksum(fullCode)) {
      return fullCode;
    }
  }
  return null;
}

function decodeEan8FromRuns(runs, colors) {
  // EAN-8 has 43 alternating bars/spaces starting with a dark bar
  if (runs.length < 43) return null;

  for (let i = 0; i <= runs.length - 43; i++) {
    if (colors[i] !== 1) continue;
    if (i > 0 && runs[i - 1] < runs[i] * 1.8) continue;
    if (!isStartOrEndGuard(runs[i], runs[i + 1], runs[i + 2])) continue;
    if (!isCenterGuard(runs, i + 19)) continue;
    if (!isStartOrEndGuard(runs[i + 40], runs[i + 41], runs[i + 42])) continue;

    let digits = '';
    let ok = true;

    for (let d = 0; d < 4; d++) {
      const off = i + 3 + d * 4;
      const m = matchDigit([runs[off], runs[off + 1], runs[off + 2], runs[off + 3]], false);
      if (!m) {
        ok = false;
        break;
      }
      digits += String(m.digit);
    }
    if (!ok) continue;

    for (let d = 0; d < 4; d++) {
      const off = i + 24 + d * 4;
      const m = matchDigit([runs[off], runs[off + 1], runs[off + 2], runs[off + 3]], false);
      if (!m) {
        ok = false;
        break;
      }
      digits += String(m.digit);
    }
    if (!ok) continue;

    if (isValidEanChecksum(digits)) {
      return digits;
    }
  }
  return null;
}

function tryDecodeRow(grayRow) {
  const biases = [4, 10, 0];
  const halfWin = Math.max(16, Math.round(grayRow.length * 0.04));

  for (const bias of biases) {
    const { runs, colors } = binarizeRowToRuns(grayRow, halfWin, bias);
    const e13 = decodeEan13FromRuns(runs, colors);
    if (e13) return e13;
    const e8 = decodeEan8FromRuns(runs, colors);
    if (e8) return e8;

    // Also try reversed scanline (handles upside-down bottles!)
    const revRuns = [...runs].reverse();
    const revColors = [...colors].reverse();
    const e13Rev = decodeEan13FromRuns(revRuns, revColors);
    if (e13Rev) return e13Rev;
    const e8Rev = decodeEan8FromRuns(revRuns, revColors);
    if (e8Rev) return e8Rev;
  }
  return null;
}

/**
 * Decode an EAN-13 / UPC-A / EAN-8 barcode directly from RGBA ImageData.
 * Samples multiple horizontal scanlines across the central region (and averages
 * 3 adjacent rows per scanline to suppress camera sensor noise).
 */
export function decodeEanFromImageData(imageData) {
  const { data, width, height } = imageData;
  if (!width || !height) return null;

  const rowFractions = [
    0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75,
  ];
  const grayRow = new Uint8Array(width);
  const votes = new Map();

  for (const frac of rowFractions) {
    const cy = Math.max(1, Math.min(height - 2, Math.floor(height * frac)));
    for (let x = 0; x < width; x++) {
      // Average 3 vertical pixels for clean noise reduction on vertical bars
      let acc = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const idx = ((cy + dy) * width + x) * 4;
        acc += data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
      }
      grayRow[x] = Math.round(acc / 3);
    }

    const hit = tryDecodeRow(grayRow);
    if (hit) {
      const count = (votes.get(hit) || 0) + 1;
      votes.set(hit, count);
      // Confirm once 2 scanlines agree (or immediately on tight single-line synthetic images)
      if (count >= 2) return hit;
    }
  }

  // Fallback: return single high-confidence checksum-verified hit if only 1 row caught it
  for (const [code] of votes.entries()) {
    return code;
  }
  return null;
}

/**
 * Lazily load @zxing/library UMD from jsDelivr when online to also support
 * Code-128, QR codes, and rotated labels on iOS Safari / Firefox.
 */
let zxingLoadPromise = null;
export function loadZxingLibrary() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.ZXing?.BrowserMultiFormatReader) return Promise.resolve(window.ZXing);
  if (zxingLoadPromise) return zxingLoadPromise;

  zxingLoadPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';
    script.async = true;
    script.onload = () => resolve(window.ZXing || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return zxingLoadPromise;
}

/**
 * Decode a barcode from an HTMLVideoElement or HTMLImageElement / HTMLCanvasElement
 * using all available layers (Native BarcodeDetector -> Offline EAN -> ZXing).
 */
export async function detectBarcodeFromCanvas(canvas, nativeDetector, zxingReader) {
  // Layer 1: Native hardware BarcodeDetector
  if (nativeDetector) {
    try {
      const codes = await nativeDetector.detect(canvas);
      if (codes?.length > 0 && codes[0].rawValue) {
        return String(codes[0].rawValue).trim();
      }
    } catch {
      // Fall through to JS decoders
    }
  }

  // Layer 2: Built-in offline pure-JS EAN-13 / UPC-A / EAN-8 decoder
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const ean = decodeEanFromImageData(imgData);
    if (ean) return ean;
  }

  // Layer 3: ZXing multi-format decoder (Code-128 / QR / rotated barcodes)
  if (zxingReader && window.ZXing) {
    try {
      const luminance = new window.ZXing.HTMLCanvasElementLuminanceSource(canvas);
      const binary = new window.ZXing.BinaryBitmap(new window.ZXing.HybridBinarizer(luminance));
      const result = zxingReader.decode(binary);
      if (result?.getText?.()) {
        return String(result.getText()).trim();
      }
    } catch {
      // ZXing throws NotFoundException on frames without a readable barcode — expected
    }
  }

  return null;
}

/**
 * Decode a barcode from a user-selected or newly-captured photo file (iOS autofocus lifesaver!).
 */
export async function decodeBarcodeFromFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });

    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let nativeDetector = null;
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        nativeDetector = new window.BarcodeDetector({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'],
        });
      } catch {
        nativeDetector = null;
      }
    }

    const ZXing = await loadZxingLibrary();
    const zxingReader = ZXing ? new ZXing.MultiFormatReader() : null;

    // Try normal orientation first, then 90-degree rotated (handles vertical bottles!)
    const hit1 = await detectBarcodeFromCanvas(canvas, nativeDetector, zxingReader);
    if (hit1) return hit1;

    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = canvas.height;
    rotCanvas.height = canvas.width;
    const rctx = rotCanvas.getContext('2d', { willReadFrequently: true });
    rctx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
    rctx.rotate(Math.PI / 2);
    rctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    return await detectBarcodeFromCanvas(rotCanvas, nativeDetector, zxingReader);
  } finally {
    URL.revokeObjectURL(url);
  }
}
