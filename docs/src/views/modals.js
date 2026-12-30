/**
 * modals.js — Interactive modals/drawers for Item Upsert, Batch Restock,
 * Cross-Location Transfer, HK Starter Templates, and Barcode Scanner.
 */

import {
  CATEGORIES,
  COMMON_UNITS,
  HK_STARTER_TEMPLATES,
  parseBarcodes,
  serializeBarcodes,
} from '../lib/domain.js';
import { icon } from '../lib/icons.js';

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderItemModal(modal, state) {
  const isEdit = !!modal.item?.id;
  const item = modal.item || {
    locationId: modal.defaultLocationId || state.locations[0]?.id || '',
    name: '',
    quantity: 1,
    unit: '枝',
    category: '調味醬料',
    minStock: state.settings?.lowStockDefault ?? 1,
    earliestExpiryDate: '',
    remarks: '',
    barcode: modal.prefillBarcode || '',
    inShoppingList: false,
  };

  const barcodeEntries =
    Array.isArray(modal.barcodes) ? modal.barcodes : parseBarcodes(item.barcode);
  const serializedBarcodes = serializeBarcodes(barcodeEntries);

  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="item-modal-title">
        <div class="modal-header">
          <h2 id="item-modal-title">${isEdit ? '編輯物品資料' : '新增家居物品'}</h2>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>
        <form id="item-form" class="modal-body">
          <input type="hidden" name="id" value="${esc(item.id || '')}" />
          <input type="hidden" name="barcode" id="f-item-barcode-serialized" value="${esc(serializedBarcodes)}" />

          <div class="field-group">
            <label class="field-label" for="f-item-name">物品名稱 *</label>
            <input id="f-item-name" class="field-input" name="name" required placeholder="例如：豉油、卷裝廁紙、洗潔精" value="${esc(item.name)}" />
          </div>

          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="f-item-loc">存放地點 *</label>
              <select id="f-item-loc" class="field-select" name="locationId" required>
                ${state.locations
                  .filter((l) => !l.archived)
                  .map(
                    (l) =>
                      `<option value="${esc(l.id)}" ${l.id === item.locationId ? 'selected' : ''}>${esc(l.name)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label" for="f-item-cat">分類標籤</label>
              <select id="f-item-cat" class="field-select" name="category">
                ${CATEGORIES.map(
                  (c) => `<option value="${esc(c)}" ${c === item.category ? 'selected' : ''}>${esc(c)}</option>`
                ).join('')}
              </select>
            </div>
          </div>

          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="f-item-qty">現有數量 *</label>
              <input id="f-item-qty" class="field-input tabular" type="number" min="0" step="1" name="quantity" required value="${esc(item.quantity)}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="f-item-unit">單位（選填）</label>
              <input id="f-item-unit" class="field-input" name="unit" list="unit-datalist" placeholder="枝／樽／罐／包" value="${esc(item.unit)}" />
              <datalist id="unit-datalist">
                ${COMMON_UNITS.map((u) => `<option value="${u}"></option>`).join('')}
              </datalist>
            </div>
          </div>

          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="f-item-min">安全存量警示值（≤ 提醒補貨）</label>
              <input id="f-item-min" class="field-input tabular" type="number" min="0" step="1" name="minStock" value="${esc(item.minStock)}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="f-item-exp">最快食用／到期日（選填）</label>
              <input id="f-item-exp" class="field-input" type="date" name="earliestExpiryDate" value="${esc(item.earliestExpiryDate)}" />
            </div>
          </div>

          <div class="field-group">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <label class="field-label" for="f-new-barcode-code">
                已綁定商品條碼（支援多個牌子・目前 ${barcodeEntries.length} 個）
              </label>
              <button type="button" class="btn btn-soft btn-sm" data-action="scan-into-item">
                ${icon('scan', 14)} 鏡頭掃碼加入
              </button>
            </div>

            ${
              barcodeEntries.length > 0
                ? `<div class="barcode-chip-list">
                    ${barcodeEntries
                      .map(
                        (entry) => `
                        <div class="barcode-chip">
                          <span class="barcode-chip-code tabular">${esc(entry.code)}</span>
                          ${entry.label ? `<span class="tag">${esc(entry.label)}</span>` : ''}
                          <button type="button" class="barcode-chip-del" data-action="remove-item-barcode" data-code="${esc(entry.code)}" aria-label="移除條碼">
                            ${icon('x', 13)}
                          </button>
                        </div>
                      `
                      )
                      .join('')}
                  </div>`
                : `<div class="notice-box" style="padding:8px 11px;">尚未綁定條碼。你可以為同一項物品加入多個不同牌子的條碼（例如李錦記、淘大）。</div>`
            }

            <div class="barcode-add-row">
              <input id="f-new-barcode-code" class="field-input tabular" placeholder="條碼數字（如 489...）" value="${esc(modal.draftBarcodeCode || '')}" />
              <input id="f-new-barcode-label" class="field-input" placeholder="牌子／容量（選填）" value="${esc(modal.draftBarcodeLabel || '')}" />
              <button type="button" class="btn btn-sm" data-action="add-item-barcode">${icon('plus', 14)} 加入</button>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="f-item-remarks">備註（例如容量、牌子、大細枝）</label>
            <textarea id="f-item-remarks" class="field-textarea" name="remarks" placeholder="例如：全部都係細枝、低鹽裝">${esc(item.remarks)}</textarea>
          </div>

          <label style="display:flex;align-items:center;gap:8px;font-size:0.875rem;cursor:pointer;">
            <input type="checkbox" name="inShoppingList" ${item.inShoppingList ? 'checked' : ''} />
            同時加入「待補貨／購物清單」
          </label>
        </form>
        <div class="modal-footer">
          ${
            isEdit
              ? `<button type="button" class="btn btn-danger-soft" style="margin-right:auto;" data-action="archive-from-modal" data-id="${esc(item.id)}">${icon('trash', 15)} 移入回收筒</button>`
              : ''
          }
          <button type="button" class="btn" data-close-modal="1">取消</button>
          <button type="submit" form="item-form" class="btn btn-primary">${isEdit ? '儲存變更' : '新增物品'}</button>
        </div>
      </div>
    </div>
  `;
}

export function renderBatchRestockModal(modal, state) {
  const locId = modal.locationId || 'ALL';
  const draft = modal.draft || {};
  const activeItems = state.items.filter(
    (i) => !i.archived && (locId === 'ALL' || i.locationId === locId)
  );
  const changedCount = Object.entries(draft).filter(([id, val]) => {
    const orig = state.items.find((i) => i.id === id);
    return orig && Number(val) !== Number(orig.quantity);
  }).length;

  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="batch-modal-title">
        <div class="modal-header">
          <div>
            <h2 id="batch-modal-title">批量補貨／快速點貨</h2>
            <p class="panel-subtitle">一次過調整多件物品，確認後合併單次寫入 Google Sheet</p>
          </div>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>
        <div class="modal-body">
          <div class="field-group">
            <label class="field-label" for="batch-loc-select">篩選存放地點</label>
            <select id="batch-loc-select" class="field-select" data-action="batch-filter-loc">
              <option value="ALL" ${locId === 'ALL' ? 'selected' : ''}>全部地點（${state.items.filter((i) => !i.archived).length} 項）</option>
              ${state.locations
                .filter((l) => !l.archived)
                .map((l) => {
                  const cnt = state.items.filter((i) => !i.archived && i.locationId === l.id).length;
                  return `<option value="${esc(l.id)}" ${locId === l.id ? 'selected' : ''}>${esc(l.name)}（${cnt} 項）</option>`;
                })
                .join('')}
            </select>
          </div>

          <div class="field-group">
            <label class="field-label" for="batch-note-input">批次備註（選填）</label>
            <input id="batch-note-input" class="field-input" placeholder="例如：惠康週末補貨、月底點貨" value="${esc(modal.note || '')}" data-action="batch-note-input" />
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            ${
              activeItems.length === 0
                ? `<div class="notice-box">此地點暫未有物品。</div>`
                : activeItems
                    .map((item) => {
                      const nextQty = draft[item.id] !== undefined ? Number(draft[item.id]) : Number(item.quantity);
                      const delta = nextQty - Number(item.quantity);
                      return `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border-hairline);border-radius:var(--radius-md);background:${delta !== 0 ? 'var(--brand-soft)' : 'var(--bg-canvas)'};">
                          <div style="min-width:0;">
                            <div style="font-weight:600;font-size:0.92rem;">${esc(item.name)}</div>
                            <div style="font-size:0.75rem;color:var(--text-secondary);">
                              原存量：${item.quantity}${esc(item.unit)}
                              ${delta !== 0 ? `<strong style="margin-left:6px;color:${delta > 0 ? 'var(--ok-text)' : 'var(--danger-text)'};">${delta > 0 ? '+' : ''}${delta}</strong>` : ''}
                            </div>
                          </div>
                          <div class="stepper">
                            <button type="button" class="step-btn" data-action="batch-step" data-id="${esc(item.id)}" data-delta="-1" ${nextQty <= 0 ? 'disabled' : ''}>−</button>
                            <span class="step-qty tabular">${nextQty}</span>
                            <button type="button" class="step-btn" data-action="batch-step" data-id="${esc(item.id)}" data-delta="1">+</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-close-modal="1">取消</button>
          <button type="button" class="btn btn-primary" data-action="commit-batch" ${changedCount === 0 ? 'disabled' : ''}>
            ${icon('check', 16)} 一鍵提交（${changedCount} 項變更）
          </button>
        </div>
      </div>
    </div>
  `;
}

export function renderTransferModal(modal, state) {
  const item = state.items.find((i) => i.id === modal.itemId);
  if (!item) return '';
  const srcLoc = state.locations.find((l) => l.id === item.locationId);
  const targets = state.locations.filter((l) => !l.archived && l.id !== item.locationId);

  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="transfer-modal-title">
        <div class="modal-header">
          <h2 id="transfer-modal-title">跨地點調撥物品</h2>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>
        <form id="transfer-form" class="modal-body">
          <input type="hidden" name="itemId" value="${esc(item.id)}" />
          <div class="notice-box">
            <strong>${esc(item.name)}</strong> 目前存放於「${esc(srcLoc?.name || '')}」，現有存量 <strong>${item.quantity}${esc(item.unit)}</strong>。
          </div>

          ${
            targets.length === 0
              ? `<div class="notice-box error">暫時沒有其他存放地點可調撥，請先在「設定」建立新地點。</div>`
              : `
                <div class="field-group">
                  <label class="field-label" for="f-transfer-loc">調撥至目標地點 *</label>
                  <select id="f-transfer-loc" class="field-select" name="targetLocationId" required>
                    ${targets.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label" for="f-transfer-qty">調撥數量（最多 ${item.quantity}）*</label>
                  <input id="f-transfer-qty" class="field-input tabular" type="number" min="1" max="${item.quantity}" name="quantity" required value="${Math.min(1, item.quantity)}" />
                </div>
                <p class="panel-subtitle">若目標地點已有同名物品，系統會自動合併數量並寫入一條清晰的 TRANSFER 紀錄。</p>
              `
          }
        </form>
        <div class="modal-footer">
          <button type="button" class="btn" data-close-modal="1">取消</button>
          <button type="submit" form="transfer-form" class="btn btn-primary" ${targets.length === 0 || item.quantity <= 0 ? 'disabled' : ''}>
            ${icon('transfer', 16)} 確認調撥
          </button>
        </div>
      </div>
    </div>
  `;
}

export function renderTemplateModal(modal, state) {
  const selectedKeys = new Set(modal.selected || []);
  const targetLocId = modal.locationId || state.locations[1]?.id || state.locations[0]?.id || '';

  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="tpl-modal-title">
        <div class="modal-header">
          <div>
            <h2 id="tpl-modal-title">香港家庭儲物範本（快速建檔）</h2>
            <p class="panel-subtitle">勾選常用家居物資，一鍵批次加入空白嘅櫃位（例如廳高身櫃）</p>
          </div>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>
        <div class="modal-body">
          <div class="field-group">
            <label class="field-label" for="tpl-loc-select">加入至哪個地點？</label>
            <select id="tpl-loc-select" class="field-select" data-action="tpl-loc-change">
              ${state.locations
                .filter((l) => !l.archived)
                .map(
                  (l) =>
                    `<option value="${esc(l.id)}" ${l.id === targetLocId ? 'selected' : ''}>${esc(l.name)}</option>`
                )
                .join('')}
            </select>
          </div>

          ${HK_STARTER_TEMPLATES.map(
            (group, gIdx) => `
              <div>
                <div class="field-label" style="margin-bottom:8px;">${esc(group.group)}</div>
                <div class="template-grid">
                  ${group.items
                    .map((it, iIdx) => {
                      const key = `${gIdx}:${iIdx}`;
                      const checked = selectedKeys.has(key);
                      return `
                        <button type="button" class="template-card ${checked ? 'selected' : ''}" data-action="tpl-toggle" data-key="${key}">
                          <span>${esc(it.name)}</span>
                          <span style="font-size:0.75rem;opacity:0.8;">${it.quantity}${esc(it.unit)}</span>
                        </button>
                      `;
                    })
                    .join('')}
                </div>
              </div>
            `
          ).join('')}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-close-modal="1">取消</button>
          <button type="button" class="btn btn-primary" data-action="tpl-commit" ${selectedKeys.size === 0 ? 'disabled' : ''}>
            ${icon('sparkles', 16)} 批次新增（已選 ${selectedKeys.size} 項）
          </button>
        </div>
      </div>
    </div>
  `;
}

export function renderBarcodeModal(modal) {
  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="scan-modal-title">
        <div class="modal-header">
          <div>
            <h2 id="scan-modal-title">條碼掃描（支援 iPhone / Android）</h2>
            <p class="panel-subtitle">將條碼橫放對準中央綠線，距離約 10–20cm</p>
          </div>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>
        <div class="modal-body">
          <div class="scanner-stage">
            <video id="barcode-video" class="scanner-video" autoplay playsinline muted></video>
            <div class="scanner-overlay" aria-hidden="true">
              <div class="scanner-reticle">
                <div class="scanner-laser"></div>
              </div>
            </div>
          </div>

          <div id="barcode-status" class="notice-box">
            ${esc(modal.status || '正在啟動鏡頭並載入離線＋多格式條碼引擎…')}
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="button" id="barcode-torch-btn" class="btn btn-sm" data-action="toggle-torch" style="display:none;">
              ${icon('zap', 15)} 補光燈
            </button>
            <label class="btn btn-soft btn-sm" style="cursor:pointer;flex:1;">
              ${icon('camera', 15)} 影相／相簿辨識條碼（對焦更清晰）
              <input type="file" id="barcode-photo-input" accept="image/*" capture="environment" hidden />
            </label>
          </div>

          <form id="manual-barcode-form" style="display:flex;gap:8px;">
            <input class="field-input tabular" name="barcode" placeholder="或直接輸入／貼上條碼數字" required />
            <button type="submit" class="btn btn-primary">確認條碼</button>
          </form>
        </div>
      </div>
    </div>
  `;
}

export function renderScanResultModal(modal, state, isAdmin) {
  const code = String(modal.code || '');
  const activeItems = (state.items || []).filter((i) => !i.archived);
  const locMap = Object.fromEntries((state.locations || []).map((l) => [l.id, l.name]));

  if (modal.matchedItemId) {
    const item = activeItems.find((i) => i.id === modal.matchedItemId);
    if (!item) return '';
    const locName = locMap[item.locationId] || '';
    const entries = parseBarcodes(item.barcode);
    const matchedEntry = entries.find((e) => e.code === code);

    return `
      <div class="modal-backdrop" data-close-modal="1">
        <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="scan-hit-title">
          <div class="modal-header">
            <div>
              <h2 id="scan-hit-title">掃描成功：${esc(item.name)}</h2>
              <p class="panel-subtitle tabular">條碼 ${esc(code)}${matchedEntry?.label ? ` ・ 牌子：${esc(matchedEntry.label)}` : ''}</p>
            </div>
            <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
              ${icon('x', 18)}
            </button>
          </div>
          <div class="modal-body">
            <div class="notice-box" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
              <div>
                <div style="font-weight:700;font-size:1.05rem;color:var(--text-primary);">${esc(item.name)}</div>
                <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
                  <span class="tag">${esc(locName)}</span>
                  <span class="tag">${esc(item.category || '調味醬料')}</span>
                  ${matchedEntry?.label ? `<span class="tag ok">${esc(matchedEntry.label)}</span>` : ''}
                </div>
              </div>
              <div style="text-align:right;">
                <div style="font-size:0.75rem;color:var(--text-muted);">目前存量</div>
                <div class="tabular" style="font-size:1.6rem;font-weight:700;color:var(--brand);">${item.quantity}<span style="font-size:0.85rem;margin-left:2px;">${esc(item.unit)}</span></div>
              </div>
            </div>

            ${
              isAdmin
                ? `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
                    <button type="button" class="btn btn-danger-soft" data-action="scan-quick-step" data-id="${esc(item.id)}" data-delta="-1" ${item.quantity <= 0 ? 'disabled' : ''}>
                      −1 開用
                    </button>
                    <button type="button" class="btn btn-primary" data-action="scan-quick-step" data-id="${esc(item.id)}" data-delta="1">
                      +1 入貨
                    </button>
                    <button type="button" class="btn btn-soft" data-action="scan-quick-step" data-id="${esc(item.id)}" data-delta="2">
                      +2 補貨
                    </button>
                  </div>`
                : `<div class="notice-box">你現正使用唯讀帳號，僅可查閱存量。</div>`
            }
          </div>
          <div class="modal-footer">
            ${
              isAdmin
                ? `<button type="button" class="btn" style="margin-right:auto;" data-action="open-edit-item" data-id="${esc(item.id)}">${icon('edit', 15)} 編輯物品</button>`
                : ''
            }
            <button type="button" class="btn btn-soft" data-action="open-scanner">${icon('scan', 15)} 繼續掃描</button>
            <button type="button" class="btn btn-primary" data-close-modal="1">完成</button>
          </div>
        </div>
      </div>
    `;
  }

  // Unmatched new barcode -> let user bind it as a new brand under an existing item OR create new item!
  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="scan-new-title">
        <div class="modal-header">
          <div>
            <h2 id="scan-new-title">偵測到新條碼</h2>
            <p class="panel-subtitle tabular">條碼：${esc(code)}（尚未綁定任何物品）</p>
          </div>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>

        ${
          isAdmin
            ? `
              <form id="bind-barcode-form" class="modal-body">
                <input type="hidden" name="code" value="${esc(code)}" />
                <div class="notice-box">
                  <strong>買咗新牌子？</strong>直接將呢個條碼加到現有物品下（每項物品可記錄多個牌子條碼），下次一掃即認得！
                </div>

                <div class="field-group">
                  <label class="field-label" for="bind-target-item">綁定至現有物品 *</label>
                  <select id="bind-target-item" class="field-select" name="itemId" required>
                    ${activeItems
                      .slice()
                      .sort((a, b) => a.name.localeCompare(b.name, 'zh-HK'))
                      .map(
                        (it) =>
                          `<option value="${esc(it.id)}">${esc(it.name)}（${esc(locMap[it.locationId] || '')}・現有 ${it.quantity}${esc(it.unit)}）</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="field-group">
                  <label class="field-label" for="bind-brand-label">牌子／容量備註（選填）</label>
                  <input id="bind-brand-label" class="field-input" name="label" placeholder="例如：李錦記特級鮮味生抽、刀嘜花生油" />
                </div>

                <label style="display:flex;align-items:center;gap:8px;font-size:0.875rem;cursor:pointer;">
                  <input type="checkbox" name="incrementStock" checked />
                  同時將此物品存量 <strong>+1</strong>（啱啱買返嚟即時入庫）
                </label>
              </form>
              <div class="modal-footer">
                <button type="button" class="btn" style="margin-right:auto;" data-action="create-item-from-scan" data-code="${esc(code)}">
                  ${icon('plus', 15)} 改為建立全新物品
                </button>
                <button type="button" class="btn" data-close-modal="1">取消</button>
                <button type="submit" form="bind-barcode-form" class="btn btn-primary" ${activeItems.length === 0 ? 'disabled' : ''}>
                  ${icon('check', 15)} 綁定此牌子條碼
                </button>
              </div>
            `
            : `
              <div class="modal-body">
                <div class="notice-box">系統中未有條碼 <strong class="tabular">${esc(code)}</strong> 的記錄（唯讀帳號無法綁定新條碼）。</div>
              </div>
              <div class="modal-footer">
                <button type="button" class="btn btn-primary" data-close-modal="1">關閉</button>
              </div>
            `
        }
      </div>
    </div>
  `;
}

export function renderAppearanceControls(themePrefs, modes, schemes) {
  const isDark = themePrefs.effective === 'dark';
  return `
    <div>
      <div class="field-label" style="margin-bottom:8px;">顯示模式（日間／夜間）</div>
      <div class="theme-mode-grid">
        ${modes
          .map(
            (m) => `
            <button
              type="button"
              class="theme-mode-btn ${themePrefs.mode === m.id ? 'active' : ''}"
              data-action="set-theme-mode"
              data-mode="${esc(m.id)}"
            >
              <strong>${m.id === 'light' ? icon('sun', 15) : m.id === 'dark' ? icon('moon', 15) : icon('sparkles', 15)} ${esc(m.label)}</strong>
              <span>${esc(m.desc)}</span>
            </button>
          `
          )
          .join('')}
      </div>
    </div>

    <div>
      <div class="field-label" style="margin-bottom:8px;">配色主題（Colour Scheme）</div>
      <div class="scheme-grid">
        ${schemes
          .map((s) => {
            const dot = isDark ? s.swatchDark : s.swatchLight;
            return `
              <button
                type="button"
                class="scheme-card ${themePrefs.scheme === s.id ? 'active' : ''}"
                data-action="set-color-scheme"
                data-scheme="${esc(s.id)}"
              >
                <span class="scheme-swatch" style="background:linear-gradient(135deg, ${s.swatchLight} 50%, ${s.swatchDark} 50%);box-shadow:0 0 0 2px ${themePrefs.scheme === s.id ? dot : 'transparent'};"></span>
                <span class="scheme-meta">
                  <strong>${esc(s.label)}</strong>
                  <span>${esc(s.desc)}</span>
                </span>
              </button>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

export function renderAppearanceModal(themePrefs, modes, schemes) {
  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="appearance-modal-title">
        <div class="modal-header">
          <div>
            <h2 id="appearance-modal-title">外觀與配色主題</h2>
            <p class="panel-subtitle">支援日間／夜間模式與 5 款精選配色，設定會自動儲存在本機</p>
          </div>
          <button type="button" class="btn-icon btn-ghost" data-close-modal="1" aria-label="關閉">
            ${icon('x', 18)}
          </button>
        </div>
        <div class="modal-body">
          ${renderAppearanceControls(themePrefs, modes, schemes)}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal="1">完成</button>
        </div>
      </div>
    </div>
  `;
}

