import { useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Crown,
  Download,
  FileSpreadsheet,
  FileText,
  ImageDown,
  KeyRound,
  Languages,
  Lock,
  Plus,
  Printer,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Stamp,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { ProModal } from './components/ProModal';
import { exportInvoicePngBlob } from './engines/invoiceCanvas';
import {
  calculateInvoiceTotals,
  calculateLineItem,
  canUseDocType,
  createSampleInvoice,
  generateSealSvg,
  getEffectiveItems,
  parseAndValidateInvoiceJson,
  serializeInvoiceJson,
  shouldRenderWatermark,
  type InvoiceDocType,
  type InvoiceDocument,
  type InvoiceLineItem,
  type InvoiceLocale,
  type InvoiceParty,
  type SealStyle,
  type TaxMode
} from './engines/invoiceEngine';
import { triggerBlobDownload } from './lib/download';
import { FREE_LIMITS, getLicenseStatus, type LicenseStatus } from './lib/license';

type EditorTab = 'doc' | 'parties' | 'items' | 'seal';

const ACCENT_SWATCHES = ['#0F766E', '#1D4ED8', '#274762', '#B45309', '#1E293B'] as const;
const SEAL_SWATCHES = ['#b42324', '#dc2626', '#1d4ed8'] as const;
const TAX_RATES = [0, 1, 3, 6, 9, 13] as const;
const MAX_IMPORT_BYTES = 512 * 1024;
const MAX_SAFE_MONEY = 999_999_999.99;
const MAX_SAFE_QTY = 1_000_000;

const DEFAULT_TITLES: Record<InvoiceDocType, { zh: string; en: string }> = {
  quote: { zh: '报价单', en: 'Freelance Quotation' },
  expense: { zh: '报销单', en: 'Expense Claim' },
  receipt: { zh: '电子收据', en: 'Official Receipt' }
};

function formatMoney(symbol: string, value: number): string {
  return `${symbol}${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatUnitPrice(symbol: string, value: number): string {
  const hasSubCents = Math.abs(Math.round(value * 100) - value * 100) > 1e-6;
  return `${symbol}${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: hasSubCents ? 4 : 2
  })}`;
}

function partyFieldsConfig(isZh: boolean): Array<{ key: keyof InvoiceParty; label: string }> {
  return [
    { key: 'name', label: isZh ? '名称 / 公司抬头' : 'Name / Company' },
    { key: 'contact', label: isZh ? '联系人' : 'Contact' },
    { key: 'phone', label: isZh ? '联系电话' : 'Phone' },
    { key: 'taxId', label: isZh ? '税号 / 统一社会信用代码' : 'Tax ID' },
    { key: 'bankInfo', label: isZh ? '收款银行与账号' : 'Bank Info' },
    { key: 'address', label: isZh ? '地址' : 'Address' }
  ];
}

export function App() {
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus>(() => getLicenseStatus());
  const [doc, setDoc] = useState<InvoiceDocument>(() => createSampleInvoice('quote', 'zh'));
  const [undoDoc, setUndoDoc] = useState<InvoiceDocument | null>(null);
  const [editorTab, setEditorTab] = useState<EditorTab>('doc');
  const [previewZoom, setPreviewZoom] = useState<number>(0.76);
  const [proModalOpen, setProModalOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<{
    kind: 'ok' | 'err' | 'warn';
    text: string;
    canUndo?: boolean;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importSeqRef = useRef(0);

  const isZh = doc.locale === 'zh';
  const isRmb = doc.currencySymbol === '¥';
  const docTypeAllowed = canUseDocType(doc.docType, licenseStatus.active);
  const showWatermark = shouldRenderWatermark(licenseStatus.active);
  const effectiveItems = useMemo(
    () => getEffectiveItems(doc.items, licenseStatus.active),
    [doc.items, licenseStatus.active]
  );

  const totals = useMemo(() => {
    try {
      return calculateInvoiceTotals(effectiveItems, doc.taxMode, doc.discountAmount);
    } catch {
      return {
        subtotalNet: 0,
        totalTax: 0,
        discountApplied: 0,
        grandTotal: 0,
        rmbUppercase: '零元整'
      };
    }
  }, [effectiveItems, doc.taxMode, doc.discountAmount]);

  const sealDataUri = useMemo(() => {
    if (!doc.seal.enabled) return '';
    const svg = generateSealSvg(doc.seal, 144);
    return svg ? `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` : '';
  }, [doc.seal]);

  function refreshLicense() {
    setLicenseStatus(getLicenseStatus());
    setBannerMsg(null);
  }

  function tryCommitDoc(nextDoc: InvoiceDocument): boolean {
    try {
      calculateInvoiceTotals(
        getEffectiveItems(nextDoc.items, licenseStatus.active),
        nextDoc.taxMode,
        nextDoc.discountAmount
      );
      setDoc(nextDoc);
      return true;
    } catch {
      setBannerMsg({
        kind: 'err',
        text: isZh ? '输入金额或数量超出安全计算上限，已保留原数值。' : 'Amount exceeds safe range.'
      });
      return false;
    }
  }

  function switchDocType(nextType: InvoiceDocType) {
    const prevTitleDefault = DEFAULT_TITLES[doc.docType][doc.locale];
    const nextTitleDefault = DEFAULT_TITLES[nextType][doc.locale];
    const nextDoc: InvoiceDocument = {
      ...doc,
      docType: nextType,
      title: doc.title === prevTitleDefault ? nextTitleDefault : doc.title
    };
    setDoc(nextDoc);
    if (!canUseDocType(nextType, licenseStatus.active)) {
      setBannerMsg({
        kind: 'warn',
        text: isZh
          ? '当前单据类型为 Pro 专属预览模式，激活后可无水印导出 PDF 与高清 PNG。'
          : 'This document type is in Pro preview mode. Activate Pro to export watermark-free.'
      });
    } else {
      setBannerMsg(null);
    }
  }

  function handleLoadDocSample() {
    setUndoDoc(doc);
    const sample = createSampleInvoice(doc.docType, doc.locale);
    setDoc(sample);
    setBannerMsg({
      kind: 'ok',
      text: isZh ? '已载入该单据类型范例，可点击撤销恢复原单据。' : 'Sample template loaded.',
      canUndo: true
    });
  }

  function handleUndoDoc() {
    if (!undoDoc) return;
    setDoc(undoDoc);
    setUndoDoc(null);
    setBannerMsg(null);
  }

  function toggleLocale() {
    const nextLocale: InvoiceLocale = isZh ? 'en' : 'zh';
    const currentDefaultTitle = DEFAULT_TITLES[doc.docType][doc.locale];
    const nextDefaultTitle = DEFAULT_TITLES[doc.docType][nextLocale];
    setDoc((prev) => ({
      ...prev,
      locale: nextLocale,
      title: prev.title === currentDefaultTitle ? nextDefaultTitle : prev.title
    }));
  }

  function updateParty(which: 'issuer' | 'client', field: keyof InvoiceParty, value: string) {
    setDoc((prev) => ({
      ...prev,
      [which]: {
        ...prev[which],
        [field]: value
      }
    }));
  }

  function updateItem(id: string, patch: Partial<InvoiceLineItem>) {
    if (patch.qty !== undefined && (!Number.isFinite(patch.qty) || patch.qty < 0 || patch.qty > MAX_SAFE_QTY)) {
      setBannerMsg({ kind: 'err', text: isZh ? '数量需在 0 至 1,000,000 之间。' : 'Quantity out of range.' });
      return;
    }
    if (
      patch.unitPrice !== undefined &&
      (!Number.isFinite(patch.unitPrice) || patch.unitPrice < 0 || patch.unitPrice > MAX_SAFE_MONEY)
    ) {
      setBannerMsg({
        kind: 'err',
        text: isZh ? '单价需在 0 至 999,999,999.99 之间。' : 'Unit price out of range.'
      });
      return;
    }
    const candidate: InvoiceDocument = {
      ...doc,
      items: doc.items.map((item) => (item.id === id ? { ...item, ...patch } : item))
    };
    if (tryCommitDoc(candidate) && bannerMsg?.kind === 'err') {
      setBannerMsg(null);
    }
  }

  function handleAddItem() {
    if (!licenseStatus.active && doc.items.length >= FREE_LIMITS.maxItems) {
      setBannerMsg({
        kind: 'warn',
        text: isZh
          ? `免费版最多支持 ${FREE_LIMITS.maxItems} 行明细，解锁 Pro 即可无限新增条目。`
          : `Free tier allows up to ${FREE_LIMITS.maxItems} line items. Unlock Pro for unlimited rows.`
      });
      setProModalOpen(true);
      return;
    }
    const nextId = `item-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    setDoc((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          id: nextId,
          name: isZh ? '新增服务项目' : 'Additional Service Item',
          spec: isZh ? '规格 / 交付说明' : 'Specification',
          unit: isZh ? '项' : 'item',
          qty: 1,
          unitPrice: 500,
          taxRate: 6
        }
      ]
    }));
  }

  function handleRemoveItem(id: string) {
    setDoc((prev) => ({
      ...prev,
      items: prev.items.length > 1 ? prev.items.filter((item) => item.id !== id) : prev.items
    }));
  }

  function handleJsonExport() {
    if (!getLicenseStatus().active) {
      setBannerMsg({
        kind: 'warn',
        text: isZh ? 'JSON 模板导入/导出为 Pro 版功能，请先激活授权。' : 'JSON import/export requires Pro.'
      });
      setProModalOpen(true);
      return;
    }
    triggerBlobDownload(
      serializeInvoiceJson(doc),
      `${doc.docNumber || 'invoicekit-doc'}.json`,
      'application/json;charset=utf-8'
    );
    setBannerMsg({
      kind: 'ok',
      text: isZh ? '单据 JSON 已导出到本地。' : 'Invoice JSON exported locally.'
    });
  }

  function handleJsonImportClick() {
    if (!getLicenseStatus().active) {
      setBannerMsg({
        kind: 'warn',
        text: isZh ? 'JSON 模板导入/导出为 Pro 版功能，请先激活授权。' : 'JSON import/export requires Pro.'
      });
      setProModalOpen(true);
      return;
    }
    fileInputRef.current?.click();
  }

  async function handleJsonFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const seq = ++importSeqRef.current;

    if (!getLicenseStatus().active) {
      setBannerMsg({
        kind: 'warn',
        text: isZh ? 'Pro 授权已失效，无法导入 JSON。' : 'Pro license required.'
      });
      setProModalOpen(true);
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setBannerMsg({
        kind: 'err',
        text: isZh ? 'JSON 文件超过 512KB 限制。' : 'JSON file exceeds 512KB.'
      });
      return;
    }

    try {
      const text = await file.text();
      if (seq !== importSeqRef.current) return;
      if (!getLicenseStatus().active) {
        setBannerMsg({
          kind: 'warn',
          text: isZh ? 'Pro 授权已移除，导入已取消。' : 'Pro license removed; import cancelled.'
        });
        return;
      }
      const parsed = parseAndValidateInvoiceJson(text);
      if (!parsed.ok) {
        setBannerMsg({ kind: 'err', text: parsed.error });
        return;
      }
      setUndoDoc(doc);
      setDoc(parsed.data);
      setBannerMsg({
        kind: 'ok',
        text: isZh ? `已成功载入单据 ${parsed.data.docNumber}` : `Loaded ${parsed.data.docNumber}`,
        canUndo: true
      });
    } catch {
      if (seq !== importSeqRef.current) return;
      setBannerMsg({
        kind: 'err',
        text: isZh ? '读取 JSON 文件失败。' : 'Failed to read JSON file.'
      });
    }
  }

  function guardProExport(): boolean {
    if (!docTypeAllowed) {
      setBannerMsg({
        kind: 'warn',
        text: isZh
          ? '报销单与电子收据导出需先解锁 Pro，报价单可免费试用。'
          : 'Expense Claim and Official Receipt export requires Pro.'
      });
      setProModalOpen(true);
      return false;
    }
    return true;
  }

  function handlePrintPdf() {
    if (!guardProExport()) return;
    window.print();
  }

  async function handleExportPng() {
    if (!guardProExport()) return;
    setExportBusy(true);
    try {
      const exportDoc: InvoiceDocument = { ...doc, items: effectiveItems };
      const blob = await exportInvoicePngBlob(exportDoc, licenseStatus.active);
      triggerBlobDownload(blob, `${doc.docNumber || 'invoicekit'}-A4.png`, 'image/png');
      setBannerMsg({
        kind: 'ok',
        text: isZh ? '高清 A4 PNG 图片已导出。' : 'High-DPI A4 PNG exported.'
      });
    } catch {
      setBannerMsg({
        kind: 'err',
        text: isZh ? 'PNG 渲染失败，请重试。' : 'Failed to render PNG.'
      });
    } finally {
      setExportBusy(false);
    }
  }

  return (
    <div className="studio-shell">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={handleJsonFileChange}
      />

      <header className="topbar no-print">
        <div className="brand">
          <div className="brand-mark">IK</div>
          <div>
            <div className="brand-title">
              {isZh ? 'InvoiceKit Studio · 单据工坊' : 'InvoiceKit Studio'}
            </div>
            <div className="brand-sub">
              {isZh
                ? '离线自由职业报价单 / 报销单 / 电子收据生成器'
                : 'Offline Quotation, Expense Claim & Receipt Studio'}
            </div>
          </div>
        </div>

        <div className="topbar-right">
          <span className="pill-safe">
            <ShieldCheck size={14} />
            <span>{isZh ? '100% 本地开具 · 数据不上传' : '100% Offline · Private'}</span>
          </span>

          <button type="button" className="btn" onClick={toggleLocale}>
            <Languages size={14} />
            <span>{isZh ? 'EN' : '中文'}</span>
          </button>

          <button type="button" className="btn" onClick={handleJsonImportClick}>
            <Upload size={14} />
            <span>{isZh ? '导入 JSON' : 'Import'}</span>
            {!licenseStatus.active && <Lock size={12} />}
          </button>

          <button type="button" className="btn" onClick={handleJsonExport}>
            <Download size={14} />
            <span>{isZh ? '导出 JSON' : 'Export'}</span>
            {!licenseStatus.active && <Lock size={12} />}
          </button>

          <button
            type="button"
            className={licenseStatus.active ? 'btn' : 'btn btn-dark'}
            onClick={() => setProModalOpen(true)}
          >
            {licenseStatus.active ? <Crown size={14} color="#D97706" /> : <KeyRound size={14} />}
            <span>
              {licenseStatus.active
                ? isZh
                  ? 'Pro 已激活'
                  : 'Pro Active'
                : isZh
                  ? '解锁 Pro'
                  : 'Unlock Pro'}
            </span>
          </button>

          <button type="button" className="btn" onClick={handleExportPng} disabled={exportBusy}>
            <ImageDown size={14} />
            <span>
              {exportBusy
                ? isZh
                  ? '导出中...'
                  : 'Exporting...'
                : isZh
                  ? '导出高清 PNG'
                  : 'Export PNG'}
            </span>
          </button>

          <button type="button" className="btn btn-primary" onClick={handlePrintPdf}>
            <Printer size={14} />
            <span>{isZh ? 'A4 打印 / 存 PDF' : 'Print / PDF'}</span>
          </button>
        </div>
      </header>

      <main className="workspace">
        <aside className="editor-panel no-print">
          <div>
            <div className="field-label">
              <span>{isZh ? '单据类型' : 'Document Mode'}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleLoadDocSample}
                title={isZh ? '载入当前单据类型范例' : 'Load sample preset'}
              >
                <Sparkles size={11} />
                <span>{isZh ? '载入范例' : 'Load Sample'}</span>
              </button>
            </div>
            <div className="doc-type-strip">
              {(
                [
                  { id: 'quote', zh: '报价单', en: 'Quotation', pro: false },
                  { id: 'expense', zh: '报销单', en: 'Expense', pro: true },
                  { id: 'receipt', zh: '电子收据', en: 'Receipt', pro: true }
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`tab-btn ${doc.docType === item.id ? 'active' : ''}`}
                  onClick={() => switchDocType(item.id)}
                >
                  <span>{isZh ? item.zh : item.en}</span>
                  {item.pro && !licenseStatus.active && <span className="pro-tag">PRO</span>}
                </button>
              ))}
            </div>
          </div>

          <div className="tab-strip">
            <button
              type="button"
              className={`tab-btn ${editorTab === 'doc' ? 'active' : ''}`}
              onClick={() => setEditorTab('doc')}
            >
              <FileText size={13} />
              <span>{isZh ? '单据' : 'Doc'}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${editorTab === 'parties' ? 'active' : ''}`}
              onClick={() => setEditorTab('parties')}
            >
              <Building2 size={13} />
              <span>{isZh ? '抬头' : 'Parties'}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${editorTab === 'items' ? 'active' : ''}`}
              onClick={() => setEditorTab('items')}
            >
              <FileSpreadsheet size={13} />
              <span>{isZh ? '明细' : 'Items'}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${editorTab === 'seal' ? 'active' : ''}`}
              onClick={() => setEditorTab('seal')}
            >
              <Stamp size={13} />
              <span>{isZh ? '印章' : 'Seal'}</span>
            </button>
          </div>

          {bannerMsg && (
            <div className={`banner banner-${bannerMsg.kind}`}>
              <span>{bannerMsg.text}</span>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                {bannerMsg.canUndo && undoDoc && (
                  <button type="button" className="btn btn-sm" onClick={handleUndoDoc}>
                    <RotateCcw size={12} />
                    <span>{isZh ? '撤销' : 'Undo'}</span>
                  </button>
                )}
                {bannerMsg.kind === 'warn' && !licenseStatus.active && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setProModalOpen(true)}
                  >
                    {isZh ? '激活' : 'Unlock'}
                  </button>
                )}
              </div>
            </div>
          )}

          {editorTab === 'doc' && (
            <div className="stack">
              <div className="field-grid-2">
                <div>
                  <label className="field-label">{isZh ? '单据主标题' : 'Document Title'}</label>
                  <input
                    className="input"
                    value={doc.title}
                    onChange={(e) => setDoc((p) => ({ ...p, title: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="field-label">{isZh ? '单据编号' : 'Doc Number'}</label>
                  <input
                    className="input"
                    value={doc.docNumber}
                    onChange={(e) => setDoc((p) => ({ ...p, docNumber: e.target.value }))}
                  />
                </div>
              </div>

              <div className="field-grid-2">
                <div>
                  <label className="field-label">{isZh ? '开具日期' : 'Issue Date'}</label>
                  <input
                    type="date"
                    className="input"
                    value={doc.issueDate}
                    onChange={(e) => setDoc((p) => ({ ...p, issueDate: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="field-label">{isZh ? '有效期至（可选）' : 'Valid Until'}</label>
                  <input
                    type="date"
                    className="input"
                    value={doc.validUntil}
                    onChange={(e) => setDoc((p) => ({ ...p, validUntil: e.target.value }))}
                  />
                </div>
              </div>

              <div className="field-grid-3">
                <div>
                  <label className="field-label">{isZh ? '计税方式' : 'Tax Mode'}</label>
                  <select
                    className="select"
                    value={doc.taxMode}
                    onChange={(e) => {
                      tryCommitDoc({ ...doc, taxMode: e.target.value as TaxMode });
                    }}
                  >
                    <option value="exclusive">{isZh ? '单价不含税' : 'Tax Exclusive'}</option>
                    <option value="inclusive">{isZh ? '单价含税' : 'Tax Inclusive'}</option>
                  </select>
                </div>
                <div>
                  <label className="field-label">{isZh ? '币种符号' : 'Currency'}</label>
                  <select
                    className="select"
                    value={doc.currencySymbol}
                    onChange={(e) => setDoc((p) => ({ ...p, currencySymbol: e.target.value }))}
                  >
                    <option value="¥">¥ RMB</option>
                    <option value="$">$ USD</option>
                    <option value="€">€ EUR</option>
                  </select>
                </div>
                <div>
                  <label className="field-label">{isZh ? '整单优惠' : 'Discount'}</label>
                  <input
                    type="number"
                    min={0}
                    max={MAX_SAFE_MONEY}
                    step="0.01"
                    className="input"
                    value={doc.discountAmount}
                    onChange={(e) => {
                      const val = Number.parseFloat(e.target.value);
                      if (e.target.value === '') {
                        tryCommitDoc({ ...doc, discountAmount: 0 });
                        return;
                      }
                      if (Number.isFinite(val) && val >= 0 && val <= MAX_SAFE_MONEY) {
                        tryCommitDoc({ ...doc, discountAmount: val });
                      }
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="field-label">{isZh ? '主题强调色' : 'Accent Color'}</label>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {ACCENT_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      onClick={() => setDoc((p) => ({ ...p, accentColor: hex }))}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: hex,
                        border:
                          doc.accentColor.toLowerCase() === hex.toLowerCase()
                            ? '3px solid #0F172A'
                            : '1px solid #CBD5E1',
                        cursor: 'pointer'
                      }}
                    />
                  ))}
                  <input
                    type="color"
                    value={doc.accentColor}
                    onChange={(e) => setDoc((p) => ({ ...p, accentColor: e.target.value }))}
                    style={{ width: 34, height: 28, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                </div>
              </div>

              <div>
                <label className="field-label">{isZh ? '付款条款' : 'Payment Terms'}</label>
                <input
                  className="input"
                  value={doc.paymentTerms}
                  onChange={(e) => setDoc((p) => ({ ...p, paymentTerms: e.target.value }))}
                />
              </div>

              <div>
                <label className="field-label">{isZh ? '备注说明' : 'Notes'}</label>
                <textarea
                  className="textarea"
                  value={doc.notes}
                  onChange={(e) => setDoc((p) => ({ ...p, notes: e.target.value }))}
                />
              </div>
            </div>
          )}

          {editorTab === 'parties' && (
            <div className="stack">
              <div className="entry-card">
                <div style={{ fontWeight: 800, fontSize: 13 }}>
                  {isZh
                    ? doc.docType === 'expense'
                      ? '报销人 / 经办人信息'
                      : '开具方 / 收款方抬头'
                    : 'Issuer / Payee Info'}
                </div>
                <div className="field-grid-2">
                  {partyFieldsConfig(isZh).map((field) => (
                    <div key={`issuer-${field.key}`}>
                      <label className="field-label">{field.label}</label>
                      <input
                        className="input"
                        value={doc.issuer[field.key]}
                        onChange={(e) => updateParty('issuer', field.key, e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="entry-card">
                <div style={{ fontWeight: 800, fontSize: 13 }}>
                  {isZh
                    ? doc.docType === 'expense'
                      ? '归属审批企业抬头'
                      : '客户 / 付款方抬头'
                    : 'Client / Payer Info'}
                </div>
                <div className="field-grid-2">
                  {partyFieldsConfig(isZh).map((field) => (
                    <div key={`client-${field.key}`}>
                      <label className="field-label">{field.label}</label>
                      <input
                        className="input"
                        value={doc.client[field.key]}
                        onChange={(e) => updateParty('client', field.key, e.target.value)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {editorTab === 'items' && (
            <div className="stack">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12.5, color: '#475569' }}>
                  {isZh
                    ? `共 ${doc.items.length} 行（生效 ${effectiveItems.length} 行）`
                    : `${doc.items.length} item(s) (${effectiveItems.length} active)`}
                </span>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleAddItem}>
                  <Plus size={13} />
                  <span>{isZh ? '添加明细行' : 'Add Line'}</span>
                </button>
              </div>

              {doc.items.map((item, idx) => {
                let line = { netAmount: 0, taxAmount: 0, grossAmount: 0 };
                try {
                  line = calculateLineItem(item, doc.taxMode);
                } catch {
                  // Fallback already guarded by input validation
                }
                const truncated = !licenseStatus.active && idx >= FREE_LIMITS.maxItems;
                return (
                  <div
                    key={item.id}
                    className="entry-card"
                    style={truncated ? { opacity: 0.6 } : undefined}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: 12.5 }}>
                        #{idx + 1} · {formatMoney(doc.currencySymbol, line.grossAmount)}
                        {truncated && (
                          <span className="pro-tag" style={{ marginLeft: 6 }}>
                            {isZh ? '需 Pro 生效' : 'Pro'}
                          </span>
                        )}
                      </strong>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleRemoveItem(item.id)}
                        disabled={doc.items.length <= 1}
                        aria-label="Remove item"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>

                    <div className="field-grid-2">
                      <div>
                        <label className="field-label">{isZh ? '项目名称' : 'Item Name'}</label>
                        <input
                          className="input"
                          value={item.name}
                          onChange={(e) => updateItem(item.id, { name: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">{isZh ? '规格 / 描述' : 'Spec'}</label>
                        <input
                          className="input"
                          value={item.spec}
                          onChange={(e) => updateItem(item.id, { spec: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="field-grid-3">
                      <div>
                        <label className="field-label">{isZh ? '单位' : 'Unit'}</label>
                        <input
                          className="input"
                          value={item.unit}
                          onChange={(e) => updateItem(item.id, { unit: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">{isZh ? '数量' : 'Qty'}</label>
                        <input
                          type="number"
                          min={0}
                          max={MAX_SAFE_QTY}
                          step="0.01"
                          className="input"
                          value={item.qty}
                          onChange={(e) => {
                            if (e.target.value === '') {
                              updateItem(item.id, { qty: 0 });
                              return;
                            }
                            const val = Number.parseFloat(e.target.value);
                            if (Number.isFinite(val)) updateItem(item.id, { qty: val });
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">{isZh ? '单价' : 'Unit Price'}</label>
                        <input
                          type="number"
                          min={0}
                          max={MAX_SAFE_MONEY}
                          step="0.01"
                          className="input"
                          value={item.unitPrice}
                          onChange={(e) => {
                            if (e.target.value === '') {
                              updateItem(item.id, { unitPrice: 0 });
                              return;
                            }
                            const val = Number.parseFloat(e.target.value);
                            if (Number.isFinite(val)) updateItem(item.id, { unitPrice: val });
                          }}
                        />
                      </div>
                    </div>

                    <div className="field-grid-2">
                      <div>
                        <label className="field-label">{isZh ? '税率 (%)' : 'Tax Rate (%)'}</label>
                        <select
                          className="select"
                          value={item.taxRate}
                          onChange={(e) =>
                            updateItem(item.id, { taxRate: Number.parseFloat(e.target.value) })
                          }
                        >
                          {TAX_RATES.map((rate) => (
                            <option key={rate} value={rate}>
                              {rate}%
                            </option>
                          ))}
                        </select>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'flex-end', fontSize: 12, color: '#64748B' }}>
                        {isZh
                          ? `净额 ${formatMoney(doc.currencySymbol, line.netAmount)} · 税额 ${formatMoney(doc.currencySymbol, line.taxAmount)}`
                          : `Net ${formatMoney(doc.currencySymbol, line.netAmount)} · Tax ${formatMoney(doc.currencySymbol, line.taxAmount)}`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {editorTab === 'seal' && (
            <div className="stack">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={doc.seal.enabled}
                  onChange={(e) =>
                    setDoc((p) => ({ ...p, seal: { ...p.seal, enabled: e.target.checked } }))
                  }
                />
                <span>{isZh ? '在单据右下角加盖电子印章' : 'Show Electronic Seal'}</span>
              </label>

              <div>
                <label className="field-label">{isZh ? '印章样式' : 'Seal Shape'}</label>
                <div className="doc-type-strip">
                  {(
                    [
                      { id: 'round', zh: '圆形公章', en: 'Round' },
                      { id: 'oval', zh: '椭圆财务章', en: 'Oval' },
                      { id: 'square', zh: '方形专用章', en: 'Square' }
                    ] as const
                  ).map((styleOpt) => (
                    <button
                      key={styleOpt.id}
                      type="button"
                      className={`tab-btn ${doc.seal.style === styleOpt.id ? 'active' : ''}`}
                      onClick={() =>
                        setDoc((p) => ({
                          ...p,
                          seal: { ...p.seal, style: styleOpt.id as SealStyle }
                        }))
                      }
                    >
                      {isZh ? styleOpt.zh : styleOpt.en}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="field-label">{isZh ? '印章环形抬头名称' : 'Company Ring Text'}</label>
                <input
                  className="input"
                  value={doc.seal.companyText}
                  onChange={(e) =>
                    setDoc((p) => ({ ...p, seal: { ...p.seal, companyText: e.target.value } }))
                  }
                />
              </div>

              <div className="field-grid-2">
                <div>
                  <label className="field-label">{isZh ? '印章横排副文' : 'Sub Text'}</label>
                  <input
                    className="input"
                    value={doc.seal.subText}
                    onChange={(e) =>
                      setDoc((p) => ({ ...p, seal: { ...p.seal, subText: e.target.value } }))
                    }
                  />
                </div>
                <div>
                  <label className="field-label">{isZh ? '防伪编码 / 税号尾码' : 'Code Text'}</label>
                  <input
                    className="input"
                    value={doc.seal.codeText}
                    onChange={(e) =>
                      setDoc((p) => ({ ...p, seal: { ...p.seal, codeText: e.target.value } }))
                    }
                  />
                </div>
              </div>

              <div>
                <label className="field-label">{isZh ? '印泥颜色' : 'Ink Color'}</label>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {SEAL_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      onClick={() => setDoc((p) => ({ ...p, seal: { ...p.seal, color: hex } }))}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: hex,
                        border:
                          doc.seal.color.toLowerCase() === hex.toLowerCase()
                            ? '3px solid #0F172A'
                            : '1px solid #CBD5E1',
                        cursor: 'pointer'
                      }}
                    />
                  ))}
                  <input
                    type="color"
                    value={doc.seal.color}
                    onChange={(e) =>
                      setDoc((p) => ({ ...p, seal: { ...p.seal, color: e.target.value } }))
                    }
                    style={{ width: 34, height: 28, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                </div>
              </div>
            </div>
          )}
        </aside>

        <section className="preview-pane">
          <div className="preview-toolbar no-print">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, flexWrap: 'wrap' }}>
              <CheckCircle2 size={15} color="#0F766E" />
              <strong>
                {isRmb ? totals.rmbUppercase : formatMoney(doc.currencySymbol, totals.grandTotal)}
              </strong>
              {isRmb && (
                <span style={{ color: '#64748B' }}>
                  ({formatMoney(doc.currencySymbol, totals.grandTotal)})
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPreviewZoom((z) => Math.max(0.55, Math.round((z - 0.08) * 100) / 100))}
                aria-label="Zoom out"
              >
                <ZoomOut size={13} />
                <span>-</span>
              </button>
              <span style={{ fontSize: 12, fontWeight: 700, minWidth: 42, textAlign: 'center' }}>
                {Math.round(previewZoom * 100)}%
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPreviewZoom((z) => Math.min(1.05, Math.round((z + 0.08) * 100) / 100))}
                aria-label="Zoom in"
              >
                <ZoomIn size={13} />
                <span>+</span>
              </button>
            </div>
          </div>

          {!docTypeAllowed && (
            <div className="print-only-notice">
              {isZh
                ? 'InvoiceKit 免费版仅支持打印导出「报价单」，报销单与电子收据需激活 Pro 版后导出。'
                : 'Free edition prints Quotations only. Activate InvoiceKit Pro to print Expense Claims or Receipts.'}
            </div>
          )}

          <div
            className="a4-scale-outer"
            style={{
              width: `calc(210mm * ${previewZoom})`,
              height: `calc(297mm * ${previewZoom})`
            }}
          >
            <div
              className="a4-scale-inner"
              style={{ transform: `scale(${previewZoom})` }}
            >
              <article
                className={`a4-invoice ${!docTypeAllowed ? 'print-locked' : ''}`}
                style={{ '--inv-accent': doc.accentColor } as React.CSSProperties}
              >
                {showWatermark && (
                  <div className="demo-watermark" aria-hidden="true">
                    {Array.from({ length: 8 }).map((_, idx) => (
                      <span key={idx}>
                        {isZh ? 'InvoiceKit 演示版 · 仅供预览' : 'InvoiceKit Demo Preview'}
                      </span>
                    ))}
                  </div>
                )}

                <div>
                  <header className="inv-header">
                    <div>
                      <h1 className="inv-title">{doc.title}</h1>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#334155', marginTop: 4 }}>
                        {doc.issuer.name}
                      </div>
                    </div>
                    <div className="inv-meta-box">
                      <div>
                        <strong>{isZh ? '单据编号：' : 'No.: '}</strong>
                        <span style={{ fontFamily: 'Consolas, monospace' }}>{doc.docNumber}</span>
                      </div>
                      <div>
                        <strong>{isZh ? '开具日期：' : 'Issue Date: '}</strong>
                        {doc.issueDate}
                      </div>
                      {doc.validUntil && (
                        <div>
                          <strong>{isZh ? '有效期至：' : 'Valid Until: '}</strong>
                          {doc.validUntil}
                        </div>
                      )}
                    </div>
                  </header>

                  <section className="inv-parties">
                    <div className="inv-party-card">
                      <div className="inv-party-label">
                        {isZh
                          ? doc.docType === 'expense'
                            ? '报销人信息'
                            : '开具方 / 收款方'
                          : 'FROM / ISSUER'}
                      </div>
                      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 2 }}>
                        {doc.issuer.name || '-'}
                      </div>
                      {(doc.issuer.contact || doc.issuer.phone) && (
                        <div>
                          {doc.issuer.contact} {doc.issuer.phone}
                        </div>
                      )}
                      {doc.issuer.taxId && (
                        <div>
                          {isZh ? '税号：' : 'Tax ID: '}
                          {doc.issuer.taxId}
                        </div>
                      )}
                      {doc.issuer.bankInfo && (
                        <div>
                          {isZh ? '账户：' : 'Bank: '}
                          {doc.issuer.bankInfo}
                        </div>
                      )}
                      {doc.issuer.address && <div>{doc.issuer.address}</div>}
                    </div>

                    <div className="inv-party-card">
                      <div className="inv-party-label">
                        {isZh
                          ? doc.docType === 'expense'
                            ? '归属 / 审批单位'
                            : '客户 / 付款方'
                          : 'TO / CLIENT'}
                      </div>
                      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 2 }}>
                        {doc.client.name || '-'}
                      </div>
                      {(doc.client.contact || doc.client.phone) && (
                        <div>
                          {doc.client.contact} {doc.client.phone}
                        </div>
                      )}
                      {doc.client.taxId && (
                        <div>
                          {isZh ? '税号：' : 'Tax ID: '}
                          {doc.client.taxId}
                        </div>
                      )}
                      {doc.client.bankInfo && (
                        <div>
                          {isZh ? '账户：' : 'Bank: '}
                          {doc.client.bankInfo}
                        </div>
                      )}
                      {doc.client.address && <div>{doc.client.address}</div>}
                    </div>
                  </section>

                  <table className="inv-table">
                    <thead>
                      <tr>
                        <th style={{ width: 32 }}>#</th>
                        <th>{isZh ? '项目与规格说明' : 'Description'}</th>
                        <th style={{ width: 52 }}>{isZh ? '单位' : 'Unit'}</th>
                        <th className="num" style={{ width: 62 }}>
                          {isZh ? '数量' : 'Qty'}
                        </th>
                        <th className="num" style={{ width: 92 }}>
                          {isZh ? '单价' : 'Price'}
                        </th>
                        <th className="num" style={{ width: 56 }}>
                          {isZh ? '税率' : 'Tax'}
                        </th>
                        <th className="num" style={{ width: 102 }}>
                          {isZh ? '价税小计' : 'Amount'}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {effectiveItems.map((item, idx) => {
                        let line = { netAmount: 0, taxAmount: 0, grossAmount: 0 };
                        try {
                          line = calculateLineItem(item, doc.taxMode);
                        } catch {
                          // Safe fallback
                        }
                        return (
                          <tr key={item.id}>
                            <td>{idx + 1}</td>
                            <td>
                              <div style={{ fontWeight: 700 }}>{item.name}</div>
                              {item.spec && (
                                <div style={{ fontSize: 11, color: '#64748B' }}>{item.spec}</div>
                              )}
                            </td>
                            <td>{item.unit}</td>
                            <td className="num">{item.qty}</td>
                            <td className="num">
                              {formatUnitPrice(doc.currencySymbol, item.unitPrice)}
                            </td>
                            <td className="num">{item.taxRate}%</td>
                            <td className="num" style={{ fontWeight: 700 }}>
                              {formatMoney(doc.currencySymbol, line.grossAmount)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  <div className="inv-summary-wrap">
                    <div className="inv-rmb-box">
                      <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 700 }}>
                        {isRmb
                          ? isZh
                            ? '人民币大写金额'
                            : 'RMB Amount in Words'
                          : isZh
                            ? `外币结算合计 (${doc.currencySymbol})`
                            : `Settlement Currency (${doc.currencySymbol})`}
                      </div>
                      <div style={{ fontSize: 16.5, fontWeight: 800, marginTop: 6, color: '#0F172A' }}>
                        {isRmb
                          ? totals.rmbUppercase
                          : formatMoney(doc.currencySymbol, totals.grandTotal)}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#475569', marginTop: 8 }}>
                        {isZh ? '计税口径：' : 'Tax Mode: '}
                        {doc.taxMode === 'inclusive'
                          ? isZh
                            ? '单价已含税（自动价税分离）'
                            : 'Tax Inclusive'
                          : isZh
                            ? '单价不含税（自动加计税额）'
                            : 'Tax Exclusive'}
                      </div>
                    </div>

                    <div className="inv-totals-box">
                      <div className="inv-total-row">
                        <span>{isZh ? '不含税金额小计' : 'Subtotal (Net)'}</span>
                        <span style={{ fontFamily: 'Consolas, monospace' }}>
                          {formatMoney(doc.currencySymbol, totals.subtotalNet)}
                        </span>
                      </div>
                      <div className="inv-total-row">
                        <span>{isZh ? '税额合计' : 'Tax Total'}</span>
                        <span style={{ fontFamily: 'Consolas, monospace' }}>
                          {formatMoney(doc.currencySymbol, totals.totalTax)}
                        </span>
                      </div>
                      <div className="inv-total-row">
                        <span>{isZh ? '优惠 / 减免' : 'Discount'}</span>
                        <span style={{ fontFamily: 'Consolas, monospace' }}>
                          -{formatMoney(doc.currencySymbol, totals.discountApplied)}
                        </span>
                      </div>
                      <div className="inv-grand-row">
                        <span>{isZh ? '价税合计' : 'Grand Total'}</span>
                        <span style={{ fontFamily: 'Consolas, monospace' }}>
                          {formatMoney(doc.currencySymbol, totals.grandTotal)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <footer className="inv-footer">
                  <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.6, flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, color: '#0F172A', marginBottom: 4 }}>
                      {isZh ? '付款方式与备注条款' : 'Payment Terms & Notes'}
                    </div>
                    {doc.paymentTerms && <div>{doc.paymentTerms}</div>}
                    {doc.notes && <div style={{ marginTop: 4 }}>{doc.notes}</div>}
                  </div>
                  {sealDataUri && (
                    <div className="inv-seal-slot">
                      <img src={sealDataUri} alt="Electronic Seal" width={144} height={144} />
                    </div>
                  )}
                </footer>
              </article>
            </div>
          </div>
        </section>
      </main>

      <ProModal
        open={proModalOpen}
        onClose={() => setProModalOpen(false)}
        locale={doc.locale}
        licenseStatus={licenseStatus}
        onLicenseChange={refreshLicense}
      />
    </div>
  );
}

export default App;
