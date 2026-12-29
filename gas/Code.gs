/**
 * Code.gs — Entry point for Universal Home Inventory System v2.0 JSON API
 * and Google Sheets setup menu helpers.
 */

function createApiError_(code, message) {
  const err = new Error(message);
  err.apiCode = code;
  return err;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

/**
 * Health check endpoint only — never exposes any inventory or user data.
 */
function doGet() {
  return jsonResponse_({
    ok: true,
    status: 'ok',
    app: 'Universal Home Inventory API',
    version: '2.0.0',
    clientConfigured: !!getExpectedClientId_(),
  });
}

/**
 * Unified JSON POST router (accepts text/plain JSON body to avoid CORS preflight).
 */
function doPost(e) {
  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const req = JSON.parse(rawBody);
    const action = String(req.action || '').trim();

    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        status: 'ok',
        version: '2.0.0',
        clientConfigured: !!getExpectedClientId_(),
      });
    }

    // 1. Google Identity Services Sign-In exchange
    if (action === 'auth') {
      const user = verifyGoogleIdToken_(req.idToken);
      const sessionToken = issueSessionToken_(user);
      const data = getBootstrapData_(user);
      return jsonResponse_({
        ok: true,
        sessionToken: sessionToken,
        data: data,
      });
    }

    // 2. All other endpoints require a valid signed session token
    const user = verifySessionToken_(req.sessionToken);
    let data;

    switch (action) {
      case 'bootstrap':
        data = getBootstrapData_(user);
        break;
      case 'batchAdjust':
        data = batchAdjustStock_(user, req.adjustments);
        break;
      case 'upsertItem':
        data = upsertItem_(user, req.item);
        break;
      case 'batchAddItems':
        data = batchAddItems_(user, req.items);
        break;
      case 'transferItem':
        data = transferItem_(user, req.transfer);
        break;
      case 'archiveItem':
        data = setItemArchiveState_(user, req.itemId, true, false);
        break;
      case 'restoreItem':
        data = setItemArchiveState_(user, req.itemId, false, false);
        break;
      case 'purgeItem':
        data = setItemArchiveState_(user, req.itemId, true, true);
        break;
      case 'toggleShoppingList':
        data = toggleShoppingList_(user, req.itemId, req.inShoppingList);
        break;
      case 'createLocation':
        data = createLocation_(user, req.location);
        break;
      case 'updateLocation':
        data = updateLocation_(user, req.location);
        break;
      case 'deleteLocation':
        data = deleteLocation_(user, req.location);
        break;
      case 'updateSettings':
        data = updateSettings_(user, req.settings);
        break;
      case 'migrate':
        assertAdmin_(user);
        const result = migrateSheetSchema_(user);
        data = getBootstrapData_(user);
        return jsonResponse_({ ok: true, migration: result, data: data });
      default:
        throw createApiError_('UNKNOWN_ACTION', '不支援的操作指令：' + action);
    }

    return jsonResponse_({ ok: true, data: data });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      code: err.apiCode || 'INTERNAL_ERROR',
      message: err.message || '系統發生未知錯誤',
    });
  }
}

/**
 * Convenient menu inside Google Sheets for one-click setup and schema migration.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🏠 家居存量系統 v2')
    .addItem('1. 執行 v2.0 欄位無痛升級（含修正「廳高身櫃」）', 'runSchemaMigrationFromMenu')
    .addItem('2. 設定 Google OAuth Client ID', 'promptGoogleClientId')
    .addItem('3. 檢視目前 API 設定狀態', 'showSetupStatus')
    .addToUi();
}

function runSchemaMigrationFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const res = migrateSheetSchema_({
    email: Session.getActiveUser().getEmail() || 'sheet-owner',
    name: 'Sheet Owner',
  });
  const msg =
    res.changes.length > 0
      ? '升級完成！已套用以下變更：\n\n• ' + res.changes.join('\n• ')
      : '試算表已經是最新 v2.0 結構，無需重複升級。';
  ui.alert('家居存量系統 v2.0 升級', msg, ui.ButtonSet.OK);
}

function promptGoogleClientId() {
  const ui = SpreadsheetApp.getUi();
  const current = getExpectedClientId_();
  const resp = ui.prompt(
    '設定 Google OAuth Web Client ID',
    '請貼上你的 Google OAuth 2.0 Web Client ID（格式如 xxxx.apps.googleusercontent.com）：\n\n目前值：' +
      (current || '（未設定）'),
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() === ui.Button.OK) {
    const val = resp.getResponseText().trim();
    PropertiesService.getScriptProperties().setProperty('GOOGLE_CLIENT_ID', val);
    ui.alert('已儲存 GOOGLE_CLIENT_ID！現在可以部署網頁應用程式（Web App）。');
  }
}

function showSetupStatus() {
  const ui = SpreadsheetApp.getUi();
  const clientId = getExpectedClientId_();
  const users = getAllowlistedUsers_(true);
  const summary = [
    'Google OAuth Client ID：' + (clientId ? '已設定（' + clientId.slice(0, 18) + '...）' : '❌ 尚未設定'),
    'Session Secret：' + (getSessionSecret_() ? '✅ 已自動產生' : '未產生'),
    '白名單人數：' + users.length + ' 個帳號',
    users
      .map(function (u) {
        return '  • ' + u.name + ' <' + u.email + '> [' + u.role + ']';
      })
      .join('\n'),
  ].join('\n');
  ui.alert('家居存量系統 v2.0 狀態檢查', summary, ui.ButtonSet.OK);
}
