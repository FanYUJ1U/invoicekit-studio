import { FREE_LIMITS, isDocTypeFree } from '../lib/license';

export type InvoiceDocType = 'quote' | 'expense' | 'receipt';
export type TaxMode = 'exclusive' | 'inclusive';
export type InvoiceLocale = 'zh' | 'en';
export type SealStyle = 'round' | 'oval' | 'square';

export interface InvoiceLineItem {
  id: string;
  name: string;
  spec: string;
  unit: string;
  qty: number;
  unitPrice: number;
  /** Percentage points, e.g. 6 for 6%. */
  taxRate: number;
}

export interface SealConfig {
  enabled: boolean;
  style: SealStyle;
  companyText: string;
  subText: string;
  codeText: string;
  color: string;
}

export interface InvoiceParty {
  name: string;
  contact: string;
  phone: string;
  taxId: string;
  bankInfo: string;
  address: string;
}

export interface InvoiceDocument {
  version: 1;
  locale: InvoiceLocale;
  docType: InvoiceDocType;
  docNumber: string;
  issueDate: string;
  validUntil: string;
  title: string;
  taxMode: TaxMode;
  currencySymbol: string;
  discountAmount: number;
  issuer: InvoiceParty;
  client: InvoiceParty;
  items: InvoiceLineItem[];
  notes: string;
  paymentTerms: string;
  seal: SealConfig;
  accentColor: string;
}

const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

// Use the input's decimal representation so scaling and midpoint rounding are exact.
function decimalRatio(value: number): [numerator: bigint, denominator: bigint] {
  if (!Number.isFinite(value)) throw new RangeError('Expected a finite number');
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = BigInt(whole + fraction);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? [digits, 10n ** BigInt(scale)] : [digits * 10n ** BigInt(-scale), 1n];
}

function roundRatio(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n) return -roundRatio(-numerator, denominator);
  return (numerator + denominator / 2n) / denominator;
}

function checkCents(cents: bigint): bigint {
  if (cents < -MAX_CENTS || cents > MAX_CENTS) throw new RangeError('Amount exceeds the safe cent range');
  return cents;
}

function centsToAmount(cents: bigint): number {
  return Number(checkCents(cents)) / 100;
}

const RMB_DIGITS = '零壹贰叁肆伍陆柒捌玖';
const RMB_PLACES = ['', '拾', '佰', '仟'];
const RMB_GROUPS = ['', '万', '亿', '万亿'];

function formatRmbCents(cents: bigint): string {
  if (cents === 0n) return '零元整';
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const yuan = absolute / 100n;
  const jiao = Number(absolute / 10n % 10n);
  const fen = Number(absolute % 10n);
  let wholeText = '';
  let gap = false;
  let groupIndex = 0;

  for (let remaining = yuan; remaining > 0n; remaining /= 10000n, groupIndex++) {
    const group = Number(remaining % 10000n);
    if (group === 0) {
      gap = wholeText !== '';
      continue;
    }

    let groupText = '';
    let zero = false;
    for (let place = 3; place >= 0; place--) {
      const digit = Math.floor(group / 10 ** place) % 10;
      if (digit === 0) {
        zero = groupText !== '';
      } else {
        groupText += (zero ? '零' : '') + RMB_DIGITS[digit] + RMB_PLACES[place];
        zero = false;
      }
    }

    wholeText = groupText + RMB_GROUPS[groupIndex] + (gap ? '零' : '') + wholeText;
    gap = group < 1000;
  }

  let result = (negative ? '负' : '') + (yuan > 0n ? wholeText + '元' : '');
  if (jiao === 0 && fen === 0) return result + '整';
  if (jiao > 0) result += RMB_DIGITS[jiao] + '角';
  if (fen > 0) result += (yuan > 0n && jiao === 0 ? '零' : '') + RMB_DIGITS[fen] + '分';
  return result;
}

/** Non-finite input displays as zero. Finite amounts beyond the safe cent range throw. */
export function amountToRmbChinese(amount: number): string {
  if (!Number.isFinite(amount)) return '零元整';
  const [numerator, denominator] = decimalRatio(amount);
  return formatRmbCents(checkCents(roundRatio(numerator * 100n, denominator)));
}

function isTaxRate(rate: number): boolean {
  return rate >= 0 && rate <= 100;
}

function calculateLineCents(item: InvoiceLineItem, taxMode: TaxMode) {
  if (!isTaxRate(item.taxRate)) throw new RangeError('Tax rate must be between 0 and 100');
  const [qty, qtyScale] = decimalRatio(item.qty);
  const [price, priceScale] = decimalRatio(item.unitPrice);
  const [rate, rateScale] = decimalRatio(item.taxRate);
  const extended = checkCents(roundRatio(qty * price * 100n, qtyScale * priceScale));
  const percentScale = 100n * rateScale;

  if (taxMode === 'inclusive') {
    const tax = roundRatio(extended * rate, percentScale + rate);
    return { net: extended - tax, tax, gross: extended };
  }

  const tax = roundRatio(extended * rate, percentScale);
  return { net: extended, tax, gross: checkCents(extended + tax) };
}

export function calculateLineItem(item: InvoiceLineItem, taxMode: TaxMode): {
  netAmount: number;
  taxAmount: number;
  grossAmount: number;
} {
  const { net, tax, gross } = calculateLineCents(item, taxMode);
  return { netAmount: centsToAmount(net), taxAmount: centsToAmount(tax), grossAmount: centsToAmount(gross) };
}

/** Apply a document-level discount after tax, capped at the positive gross total. */
export function calculateInvoiceTotals(
  items: readonly InvoiceLineItem[],
  taxMode: TaxMode,
  discountAmount = 0
): {
  subtotalNet: number;
  totalTax: number;
  discountApplied: number;
  grandTotal: number;
  rmbUppercase: string;
} {
  let net = 0n;
  let tax = 0n;
  for (const item of items) {
    const line = calculateLineCents(item, taxMode);
    net += line.net;
    tax += line.tax;
  }
  const gross = checkCents(net + tax);
  const [discount, scale] = decimalRatio(discountAmount);
  const requested = roundRatio(discount * 100n, scale);
  const maximum = gross > 0n ? gross : 0n;
  const applied = requested < 0n ? 0n : requested > maximum ? maximum : requested;
  const total = gross - applied;
  return {
    subtotalNet: centsToAmount(net),
    totalTax: centsToAmount(tax),
    discountApplied: centsToAmount(applied),
    grandTotal: centsToAmount(total),
    rmbUppercase: formatRmbCents(total)
  };
}

function escapeXml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;'
  };
  return value
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
    .replace(/[&<>"']/g, char => entities[char]);
}

export function generateSealSvg(seal: SealConfig, size = 160): string {
  if (!seal.enabled) return '';
  const pixels = Number.isFinite(size) && size > 0 ? size : 160;
  const { style } = seal;
  const color = escapeXml(seal.color);
  const company = escapeXml(seal.companyText);
  const subText = escapeXml(seal.subText);
  const code = escapeXml(seal.codeText);
  const outline = style === 'round'
    ? '<circle cx="80" cy="80" r="74"/>'
    : style === 'oval'
      ? '<ellipse cx="80" cy="80" rx="74" ry="52"/>'
      : '<rect x="9" y="9" width="142" height="142" rx="4"/>';
  const companyText = style === 'round'
    ? '<defs><path id="seal-company-arc" d="M 25 82 A 55 55 0 0 1 135 82"/></defs>' +
      `<text font-size="16" font-weight="700"><textPath href="#seal-company-arc" startOffset="50%">${company}</textPath></text>`
    : `<text x="80" y="${style === 'oval' ? 64 : 67}" font-size="16" font-weight="700">${company}</text>`;
  const star = style === 'round'
    ? '<polygon points="80,57 85.4,73.6 102.8,73.6 88.7,83.9 94.1,100.4 80,90.2 65.9,100.4 71.3,83.9 57.2,73.6 74.6,73.6"/>'
    : '';
  const subY = style === 'oval' ? 88 : 116;
  const codeY = style === 'oval' ? 108 : 134;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 160 160">` +
    `<g fill="none" stroke="${color}" stroke-width="4">${outline}</g>` +
    `<g fill="${color}" text-anchor="middle" font-family="serif">${companyText}${star}` +
    `<text x="80" y="${subY}" font-size="14">${subText}</text>` +
    `<text x="80" y="${codeY}" font-size="10">${code}</text></g></svg>`;
}

export function createSampleInvoice(docType: InvoiceDocType, locale: InvoiceLocale = 'zh'): InvoiceDocument {
  const local = (zh: string, en: string) => locale === 'zh' ? zh : en;
  const line = (
    id: string, name: string, spec: string, unit: string, qty: number, unitPrice: number, taxRate: number
  ): InvoiceLineItem => ({ id, name, spec, unit, qty, unitPrice, taxRate });
  const studio: InvoiceParty = {
    name: local('云岫数字工作室', 'Cloudridge Digital Studio'),
    contact: local('林遥', 'Yao Lin'),
    phone: '138 0000 0101',
    taxId: 'SAMPLE-STUDIO-001',
    bankInfo: local('示例银行 · 尾号 6028', 'Sample Bank · ending in 6028'),
    address: local('上海市徐汇区云栖路 18 号', '18 Yunqi Road, Xuhui, Shanghai')
  };
  const client: InvoiceParty = {
    name: local('北岸创意有限公司', 'Northbank Creative Co.'),
    contact: local('周宁', 'Ning Zhou'),
    phone: '138 0000 0102',
    taxId: 'SAMPLE-CLIENT-001',
    bankInfo: '',
    address: local('杭州市西湖区青石路 26 号', '26 Qingshi Road, Xihu, Hangzhou')
  };
  const base: InvoiceDocument = {
    version: 1,
    locale,
    docType,
    docNumber: 'QT-20260518-001',
    issueDate: '2026-05-18',
    validUntil: '2026-06-17',
    title: local('报价单', 'Freelance Quotation'),
    taxMode: 'exclusive',
    currencySymbol: '¥',
    discountAmount: 300,
    issuer: studio,
    client,
    items: [
      line('quote-1', local('需求梳理与交互原型', 'Discovery and prototype'), local('访谈、流程及交互原型', 'Interviews, flows and clickable prototype'), local('项', 'project'), 1, 3800, 6),
      line('quote-2', local('响应式界面设计', 'Responsive UI design'), local('桌面与移动端', 'Desktop and mobile'), local('页', 'page'), 5, 680, 6),
      line('quote-3', local('前端开发与交付', 'Frontend development'), local('组件开发及上线交接', 'Component development and handoff'), local('天', 'day'), 4, 950, 6)
    ],
    notes: local('含两轮集中修改，第三方服务费用另计。', 'Includes two revision rounds. Third-party service fees are billed separately.'),
    paymentTerms: local('签约付 40%，验收付 60%。', '40% on signing and 60% on acceptance.'),
    seal: {
      enabled: true, style: 'round', companyText: studio.name,
      subText: local('合同专用章', 'Contracts'), codeText: 'SAMPLE-001', color: '#b42324'
    },
    accentColor: '#274762'
  };

  if (docType === 'expense') {
    const employee = { ...studio, name: studio.contact, taxId: '', bankInfo: '' };
    return {
      ...base, docNumber: 'EC-20260518-001', title: local('报销单', 'Expense Claim'),
      validUntil: '', discountAmount: 0, taxMode: 'inclusive', issuer: employee, client: studio,
      items: [
        line('expense-1', local('高铁车票', 'Rail tickets'), local('上海 ↔ 杭州客户拜访', 'Shanghai–Hangzhou client visit'), local('张', 'ticket'), 2, 73, 0),
        line('expense-2', local('差旅住宿', 'Business hotel'), local('杭州 · 5 月 14 日', 'Hangzhou · May 14'), local('晚', 'night'), 1, 428.80, 6),
        line('expense-3', local('设计协作软件', 'Design collaboration software'), local('项目席位 · 五月', 'Project seat · May'), local('月', 'month'), 1, 149, 0)
      ],
      notes: local('车票、住宿发票及软件账单随单提交。', 'Rail tickets, hotel invoice and software statement are attached.'),
      paymentTerms: local('审批后随下一次付款批次报销。', 'Reimburse in the next payment batch after approval.'),
      seal: { ...base.seal, style: 'oval', subText: local('财务专用章', 'Finance') }
    };
  }

  if (docType === 'receipt') {
    return {
      ...base, docNumber: 'RC-20260518-001', title: local('电子收据', 'Official Receipt'),
      validUntil: '', discountAmount: 0, taxMode: 'inclusive',
      items: [
        line('receipt-1', local('网站项目第二期款', 'Website milestone payment'), local('里程碑二 · 界面设计验收', 'Milestone 2 · UI design accepted'), local('期', 'milestone'), 1, 6800, 6)
      ],
      notes: local('已于 2026-05-18 收到银行转账，对应合同 SAMPLE-WEB-026。', 'Bank transfer received on 2026-05-18 for contract SAMPLE-WEB-026.'),
      paymentTerms: local('本期款项已结清。', 'This milestone has been paid in full.'),
      seal: { ...base.seal, style: 'square', subText: local('收款专用章', 'Payments Received') }
    };
  }

  return base;
}

export function serializeInvoiceJson(doc: InvoiceDocument): string {
  return JSON.stringify(doc, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactFields(value: Record<string, unknown>, strings: readonly string[], other: readonly string[] = []): boolean {
  return Object.keys(value).length === strings.length + other.length &&
    strings.every(key => Object.hasOwn(value, key) && typeof value[key] === 'string') &&
    other.every(key => Object.hasOwn(value, key));
}

function isParty(value: unknown): value is InvoiceParty {
  return isRecord(value) && exactFields(value, ['name', 'contact', 'phone', 'taxId', 'bankInfo', 'address']);
}

function isSeal(value: unknown): value is SealConfig {
  return isRecord(value) && exactFields(value, ['companyText', 'subText', 'codeText', 'color'], ['enabled', 'style']) &&
    typeof value.enabled === 'boolean' &&
    (value.style === 'round' || value.style === 'oval' || value.style === 'square');
}

function isLineItem(value: unknown): value is InvoiceLineItem {
  return isRecord(value) && exactFields(value, ['id', 'name', 'spec', 'unit'], ['qty', 'unitPrice', 'taxRate']) &&
    typeof value.id === 'string' && value.id.trim() !== '' &&
    typeof value.qty === 'number' && Number.isFinite(value.qty) &&
    typeof value.unitPrice === 'number' && Number.isFinite(value.unitPrice) &&
    typeof value.taxRate === 'number' && isTaxRate(value.taxRate);
}

function isIsoDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isInvoiceDocument(value: unknown): value is InvoiceDocument {
  return isRecord(value) &&
    exactFields(
      value,
      ['docNumber', 'issueDate', 'validUntil', 'title', 'currencySymbol', 'notes', 'paymentTerms', 'accentColor'],
      ['version', 'locale', 'docType', 'taxMode', 'discountAmount', 'issuer', 'client', 'items', 'seal']
    ) &&
    value.version === 1 && (value.locale === 'zh' || value.locale === 'en') &&
    (value.docType === 'quote' || value.docType === 'expense' || value.docType === 'receipt') &&
    (value.taxMode === 'exclusive' || value.taxMode === 'inclusive') &&
    isIsoDate(value.issueDate) && (value.validUntil === '' || isIsoDate(value.validUntil)) &&
    typeof value.discountAmount === 'number' && Number.isFinite(value.discountAmount) && value.discountAmount >= 0 &&
    isParty(value.issuer) && isParty(value.client) && isSeal(value.seal) &&
    Array.isArray(value.items) && value.items.every(isLineItem) &&
    new Set(value.items.map(item => item.id)).size === value.items.length;
}

export function parseAndValidateInvoiceJson(raw: string): { ok: true; data: InvoiceDocument } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Invalid JSON.' };
  }
  if (!isInvoiceDocument(value)) return { ok: false, error: 'Invalid version 1 invoice document.' };

  try {
    calculateInvoiceTotals(value.items, value.taxMode, value.discountAmount);
  } catch {
    return { ok: false, error: 'Invoice amounts exceed the supported range.' };
  }
  return { ok: true, data: value };
}

export function canUseDocType(docType: InvoiceDocType, licenseActive: boolean): boolean {
  return licenseActive || isDocTypeFree(docType);
}

export function getEffectiveItems(items: readonly InvoiceLineItem[], licenseActive: boolean): InvoiceLineItem[] {
  return items.slice(0, licenseActive ? items.length : FREE_LIMITS.maxItems);
}

export function shouldRenderWatermark(licenseActive: boolean): boolean {
  return !licenseActive;
}
