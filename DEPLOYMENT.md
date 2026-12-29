# 部署與連線指南（3 步完成上線）

本系統採用 **GitHub Pages（PWA 前端）＋ Google Apps Script（JSON API）＋ 原有 Google Sheet（資料庫）** 架構：
- **所有屋企存貨、白名單電郵與操作紀錄只存放於你嘅私人 Google Sheet**，完全不會公開到 GitHub。
- 只需完成以下 **3 個步驟（約 5 分鐘）**，即可將原有 Google Sheet 無痛升級至 v2.0 並喺手機安裝使用！

---

## 步驟 1：更新 Google Sheet 內的 Apps Script（保留 100% 原有資料）

1. 打開你原本嘅 Google Sheet（建議先點 **檔案 → 建立副本** 留一份額外保險）。
2. 點擊頂部選單 **擴充功能 → Apps Script**。
3. 將本 Repo [`gas/`](gas) 資料夾內嘅 4 個檔案分別建立／貼入 Apps Script 專案：
   - `Code.gs`
   - `Auth.gs`
   - `SheetRepo.gs`
   - `AuditService.gs`
   - （可選）於 Apps Script「專案設定」勾選「在編輯器中顯示 `appsscript.json` 資訊清單檔案」，貼上 `gas/appsscript.json` 內容（主要設定時區為 `Asia/Hong_Kong`）。
4. 按儲存（`Ctrl+S` / `Cmd+S`），返回 Google Sheet 重新整理頁面。
5. 你會見到頂部多咗一個選單：**`🏠 家居存量系統 v2`**，點擊：
   - **`1. 執行 v2.0 欄位無痛升級（含修正「廳高身櫃」）`**
   - 第一次執行會要求你授權腳本存取呢份試算表，按「進階 → 前往專案（不安全）→ 允許」即可（因為係你自己帳號寫嘅私人腳本）。
   - 系統會**自動喺原有欄位右邊新增 v2.0 欄位**，並將 `廰高身櫃：左／右` 修正為正寫 `廳高身櫃：左／右`，原本 20 件物品、4 個白名單帳號與 63 條歷史紀錄完全原封不動保留！

---

## 步驟 2：建立免費 Google OAuth Web Client ID 並部署 GAS API

> 呢一步完全免費（唔需要信用卡、唔需要開通收費帳單），作用係令手機登入時可以明確揀 Google 帳號，徹底解決 GAS 多帳號衝突，並確保後端以加密簽章驗證只有你哋白名單帳號先可以存取。

1. 前往 [Google Cloud Console → API 和服務 → 憑證](https://console.cloud.google.com/apis/credentials)（如未有專案可按頂部免費建一個，例如 `home-inventory-auth`）。
2. 如首次使用，先於 **OAuth 同意畫面（OAuth consent screen）** 選 **外部（External）**，填寫應用程式名稱（如 `家居物品存量系統`）與聯絡電郵，儲存即可（維持「測試」或「發佈」狀態均可；若維持測試狀態，將兩位使用者嘅 Gmail / 學校電郵加入「測試使用者」名單）。
3. 回到 **憑證 → ＋建立憑證 → OAuth 用戶端 ID**：
   - 應用程式類型：**網頁應用程式（Web application）**
   - **已授權的 JavaScript 來源（Authorized JavaScript origins）** 加入：
     - `https://<你的GitHub用戶名>.github.io`（例如 `https://wingkith.github.io`）
     - （如會本地測試可另加 `http://localhost:4173`）
4. 建立完成後複製產生嘅 **用戶端 ID**（格式：`xxxx.apps.googleusercontent.com`）。
5. 回到 Google Sheet，點選單 **`🏠 家居存量系統 v2 → 2. 設定 Google OAuth Client ID`**，貼上該 Client ID 儲存。
6. 回到 Apps Script 編輯器，按右上角 **部署 → 新增部署作業**：
   - 類型選擇：**網頁應用程式（Web app）**
   - 執行身分：**我（你的主 Gmail 帳號）**
   - 誰可以存取：**所有人（Anyone）** *(放心：所有資料請求都由 `Auth.gs` 強制驗證 Google 簽章 Token ＋ `User` 工作表白名單，未經授權無法讀取或修改任何資料)*
   - 按「部署」，複製產生的 **網頁應用程式網址**（`https://script.google.com/macros/s/.../exec`）。

---

## 步驟 3：連接已上線嘅 GitHub Pages 前端（兩選一）

本 Repo 已採用零建置設計，直接由 **`main` 分支的 `/docs` 資料夾**發佈至 GitHub Pages（`https://wingkith.github.io/universal-home-inventory/`）：

### 方法 A（最簡單、免改碼）：直接喺手機／電腦介面貼上一次
1. 打開 `https://wingkith.github.io/universal-home-inventory/`。
2. 點擊 **「設定 GAS API 與 Google Client ID」**，貼上步驟 2 取得嘅兩個值並儲存（只存於你部裝置嘅瀏覽器，唔會公開）。
3. 按 Google 登入按鈕，揀你嘅授權帳號即刻同步原有 20 款存貨與 63 條紀錄！

### 方法 B（一次過設好俾兩位即開即用）：直接寫入 `docs/config.js`
如果你想另一位打開網址完全唔使貼設定，可以直接喺 GitHub 網頁編輯 `docs/config.js`，填入 `gasApiUrl` 同 `googleClientId` 並 Commit（兩者本身屬前端公開辨識值，真正權限由 `Auth.gs` 驗證 Google 簽章 Token ＋ 私人 Google Sheet `User` 白名單鎖死）。

---

## 手機安裝成 App（PWA）

- **iPhone (Safari)**：打開網址 → 點底部 **分享按鈕** → **加入主畫面（Add to Home Screen）**。
- **Android (Chrome)**：打開網址 → 點右上選單 → **安裝應用程式（Install app）**。

安裝後即支援全螢幕秒開，並會自動快取最新存貨與購物清單，喺地庫超市無訊號都一樣查到屋企存貨！
