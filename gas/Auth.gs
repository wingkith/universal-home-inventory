/**
 * Auth.gs — Google Identity Services (GIS) ID Token verification,
 * HMAC-SHA256 stateless session tokens, and Google Sheet allowlist RBAC.
 */

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const USER_CACHE_KEY = 'UHI_USERS_ALLOWLIST_V2';
const USER_CACHE_TTL_SEC = 60;

/**
 * Retrieve or auto-generate the HMAC-SHA256 secret stored in ScriptProperties.
 */
function getSessionSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('SESSION_SECRET');
  if (!secret) {
    const raw = Utilities.getUuid() + '-' + Utilities.getUuid() + '-' + Date.now();
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw);
    secret = digest.map(function (b) {
      return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
    }).join('');
    props.setProperty('SESSION_SECRET', secret);
  }
  return secret;
}

/**
 * Read expected Google OAuth 2.0 Web Client ID from ScriptProperties.
 */
function getExpectedClientId_() {
  return (PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID') || '').trim();
}

/**
 * Normalize role string to 'admin' or 'readonly'.
 */
function normalizeRole_(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === 'admin' || normalized === 'owner' || normalized === 'editor') {
    return 'admin';
  }
  return 'readonly';
}

/**
 * Load allowlisted users from the `User` sheet with short-lived caching.
 */
function getAllowlistedUsers_(bypassCache) {
  const cache = CacheService.getScriptCache();
  if (!bypassCache) {
    const cached = cache.get(USER_CACHE_KEY);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {
        // Ignore corrupt cache and re-read sheet
      }
    }
  }

  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName('User');
  if (!sheet) {
    throw createApiError_('CONFIG_ERROR', '找不到 User 工作表，請確認試算表結構。');
  }

  const rows = readSheetObjects_(sheet);
  const users = rows
    .filter(function (r) {
      return String(r.Email || '').trim() !== '';
    })
    .map(function (r) {
      const activeRaw = r.Active;
      const isActive =
        activeRaw === undefined ||
        activeRaw === '' ||
        activeRaw === true ||
        String(activeRaw).toLowerCase() !== 'false';
      return {
        name: String(r.Name || '').trim() || String(r.Email).split('@')[0],
        email: String(r.Email || '').trim().toLowerCase(),
        role: normalizeRole_(r.Role),
        active: isActive,
      };
    });

  cache.put(USER_CACHE_KEY, JSON.stringify(users), USER_CACHE_TTL_SEC);
  return users;
}

/**
 * Look up an active allowlisted user by email.
 */
function findAllowlistedUser_(email, bypassCache) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;
  const users = getAllowlistedUsers_(bypassCache);
  for (var i = 0; i < users.length; i++) {
    if (users[i].email === target && users[i].active) {
      return users[i];
    }
  }
  return null;
}

/**
 * Verify a Google Identity Services ID token via Google's tokeninfo endpoint.
 */
function verifyGoogleIdToken_(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw createApiError_('UNAUTHORIZED', '缺少 Google 登入憑證。');
  }

  const expectedClientId = getExpectedClientId_();
  if (!expectedClientId) {
    throw createApiError_(
      'CONFIG_ERROR',
      '後端尚未設定 GOOGLE_CLIENT_ID。請在 Google Sheet 選單「家居存量系統 v2」執行設定。'
    );
  }

  const url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken);
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    throw createApiError_('UNAUTHORIZED', 'Google 登入憑證無效或已過期，請重新登入。');
  }

  const info = JSON.parse(res.getContentText());
  if (info.aud !== expectedClientId) {
    throw createApiError_('UNAUTHORIZED', 'Google 登入來源（Client ID）與系統設定不符。');
  }
  if (String(info.email_verified) !== 'true') {
    throw createApiError_('UNAUTHORIZED', '此 Google 帳號電郵尚未通過驗證。');
  }
  if (Number(info.exp) * 1000 <= Date.now()) {
    throw createApiError_('UNAUTHORIZED', 'Google 登入憑證已過期，請重新登入。');
  }

  const allowlisted = findAllowlistedUser_(info.email, true);
  if (!allowlisted) {
    throw createApiError_(
      'FORBIDDEN',
      '此帳號（' + info.email + '）不在授權使用者名單內，無法存取系統。'
    );
  }

  return {
    email: allowlisted.email,
    name: allowlisted.name,
    role: allowlisted.role,
    picture: info.picture || '',
  };
}

/**
 * Base64URL encode bytes or string.
 */
function base64UrlEncode_(input) {
  const encoded =
    typeof input === 'string'
      ? Utilities.base64EncodeWebSafe(input, Utilities.Charset.UTF_8)
      : Utilities.base64EncodeWebSafe(input);
  return encoded.replace(/=+$/, '');
}

/**
 * Base64URL decode to UTF-8 string.
 */
function base64UrlDecodeString_(b64) {
  let padded = b64.replace(/-/g, '+').replace(/_/g, '/');
  while (padded.length % 4 !== 0) padded += '=';
  const bytes = Utilities.base64Decode(padded);
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

/**
 * Constant-time string comparison to mitigate timing attacks.
 */
function safeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Sign an HMAC-SHA256 session token for an authenticated allowlisted user.
 */
function issueSessionToken_(user) {
  const now = Date.now();
  const payload = {
    email: user.email,
    name: user.name,
    role: user.role,
    picture: user.picture || '',
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const payloadB64 = base64UrlEncode_(JSON.stringify(payload));
  const sigBytes = Utilities.computeHmacSha256Signature(payloadB64, getSessionSecret_());
  const sigB64 = base64UrlEncode_(sigBytes);
  return payloadB64 + '.' + sigB64;
}

/**
 * Verify a session token and re-check live allowlist & role from the User sheet.
 */
function verifySessionToken_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) {
    throw createApiError_('UNAUTHORIZED', '登入狀態已失效，請重新以 Google 帳號登入。');
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    throw createApiError_('UNAUTHORIZED', '無效的登入憑證格式。');
  }

  const payloadB64 = parts[0];
  const sigB64 = parts[1];
  const expectedSigBytes = Utilities.computeHmacSha256Signature(payloadB64, getSessionSecret_());
  const expectedSigB64 = base64UrlEncode_(expectedSigBytes);

  if (!safeEqual_(sigB64, expectedSigB64)) {
    throw createApiError_('UNAUTHORIZED', '登入憑證簽章驗證失敗，請重新登入。');
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlDecodeString_(payloadB64));
  } catch (e) {
    throw createApiError_('UNAUTHORIZED', '登入憑證解析失敗，請重新登入。');
  }

  if (!payload.exp || Number(payload.exp) <= Date.now()) {
    throw createApiError_('UNAUTHORIZED', '登入已逾時（超過 7 天），請重新登入。');
  }

  // Re-verify against live User allowlist so role changes / revocations apply immediately
  const liveUser = findAllowlistedUser_(payload.email, false);
  if (!liveUser) {
    throw createApiError_('FORBIDDEN', '此帳號已被停用或移出授權名單。');
  }

  return {
    email: liveUser.email,
    name: liveUser.name,
    role: liveUser.role,
    picture: payload.picture || '',
  };
}

/**
 * Enforce Admin role on all write/mutation endpoints.
 */
function assertAdmin_(user) {
  if (!user || user.role !== 'admin') {
    throw createApiError_('FORBIDDEN', '你現正使用唯讀（readonly）帳號，無法新增、修改或刪除資料。');
  }
}
