# 家居物品存量系統 v2.0（Universal Home Inventory System）

跨地點、多角色家居物資存量管理 PWA，採用 **GitHub Pages（零依賴現代前端 PWA）＋ Google Apps Script（JSON API）＋ Google Sheet（私人資料庫）** 架構：

- **完全免費、零雲端配額壓力**：資料原封不動存放於你自己的私人 Google Sheet，**公開 Repo 內不含任何個人電郵、存貨或家庭紀錄**。
- **徹底解決 GAS 多帳號衝突**：透過 Google Identity Services（GIS）明確揀選帳號登入，後端以 Google 官方簽章驗證 ＋ HMAC-SHA256 短期憑證 ＋ `User` 工作表白名單分級（`Admin` / `readonly`）。
- **手機秒開 & 離線可用**：可安裝至 iPhone / Android 主畫面（PWA），地庫超市無訊號仍可瀏覽存貨與購物清單，恢復連線自動同步。

## v2.0 十大核心升級功能

1. **0 存量自動入購物清單**：存量歸 0 不再需要手動刪除原物品，自動歸入「待補貨／購物清單」，買完一鍵「已買入庫」。
2. **自訂單位（Unit）＋ 安全存量門檻（MinStock）**：支援每項物品個別設定單位（枝／樽／罐／包等）與低存量提醒值。
3. **極速單手 +/-（Optimistic UI）＋ 批量補貨模式 ＋ 5 秒撤銷（Undo）**：連續點按 0ms 即時跳數，800ms 自動合併單次寫入 Google Sheet；支援超市回程批量補貨。
4. **最快食用期限（Expiry Date）提醒**：自動標示 30 日內即將到期（黃色）與 7 日內／已過期（紅色），落實先進先出（FIFO）。
5. **分類標籤 ＋ 跨地點一鍵調撥（Transfer）**：支援分類篩選及原子化跨櫃調撥（自動合併同名物品並留存 `TRANSFER` 紀錄）。
6. **PWA 離線快取 ＋ 離線寫入佇列**：Service Worker 快取介面，離線加減暫存本機，連回網絡自動同步。
7. **結構化操作紀錄 ＋ 家庭消耗排行**：兼容舊版 v1.3 紀錄，提供按人／動作／關鍵字篩選與消耗／補貨排行統計。
8. **資料庫層級安全保護 ＋ 軟刪除回收筒**：`LockService` 防多人同時寫入撞車、有存貨地點禁止誤刪、刪除物品先入回收筒隨時還原。
9. **香港家庭儲物範本 ＋ 手機條碼掃描**：內建紙巾清潔、糧油乾貨、調味醬料、個護飲品範本批次建檔，並支援手機鏡頭條碼掃描。
10. **一鍵匯出 5 工作表 Excel (`.xlsx`) ／ JSON 備份 ＋ GitHub Actions 自動部署**。

## 專案結構

```text
universal-home-inventory/
├── docs/                       # 零依賴現代 ES Modules + Vanilla CSS PWA（直接由 GitHub Pages 發佈）
├── gas/                        # Google Apps Script 後端 API（Code.gs / Auth.gs / SheetRepo.gs / AuditService.gs）
├── tests/                      # Node 22 原生自動化單元測試（含 5 表 .xlsx 驗證與 GAS V8 語法檢查）
└── DEPLOYMENT.md               # 3 步快速升級與上線教學
```

## 本地預覽與測試

```bash
# 執行全部單元測試（需要 Node.js 22+ 與 Python 3）
node --test tests/*.test.mjs

# 啟動本地預覽伺服器（可直接使用內建示範模式或匯入本機備份測試）
python3 -m http.server 4173 --directory docs
```

完整正式上線步驟請參閱 [DEPLOYMENT.md](DEPLOYMENT.md)。
