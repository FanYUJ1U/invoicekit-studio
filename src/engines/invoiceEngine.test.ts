import { describe, expect, it } from 'vitest';
import {
  amountToRmbChinese, calculateInvoiceTotals, calculateLineItem, canUseDocType,
  createSampleInvoice, generateSealSvg, getEffectiveItems, parseAndValidateInvoiceJson,
  serializeInvoiceJson, shouldRenderWatermark,
  type InvoiceLineItem, type SealConfig
} from './invoiceEngine';

const item: InvoiceLineItem = {
  id: 'item-1', name: 'Design', spec: 'Desktop', unit: 'hour', qty: 2, unitPrice: 100, taxRate: 13
};
const seal: SealConfig = {
  enabled: true, style: 'round', companyText: '云岫数字工作室', subText: '财务专用章',
  codeText: 'SAMPLE-001', color: '#b42324'
};

describe('amountToRmbChinese', () => {
  it.each([
    [0, '零元整'],
    [-0.001, '零元整'],
    [-100.05, '负壹佰元零伍分'],
    [-0.05, '负伍分'],
    [100, '壹佰元整'],
    [10000, '壹万元整'],
    [100000, '壹拾万元整'],
    [100000000, '壹亿元整'],
    [1005, '壹仟零伍元整'],
    [10050, '壹万零伍拾元整'],
    [100050000, '壹亿零伍万元整'],
    [100005000, '壹亿零伍仟元整'],
    [100500000, '壹亿零伍拾万元整'],
    [100001001, '壹亿零壹仟零壹元整'],
    [100010001, '壹亿零壹万零壹元整'],
    [10001000, '壹仟万壹仟元整'],
    [0.5, '伍角'],
    [0.05, '伍分'],
    [100.5, '壹佰元伍角'],
    [100.05, '壹佰元零伍分'],
    [1020.34, '壹仟零贰拾元叁角肆分'],
    [1.20, '壹元贰角'],
    [19.99, '壹拾玖元玖角玖分'],
    [0.1 + 0.2, '叁角'],
    [1.005, '壹元零壹分'],
    [-1.005, '负壹元零壹分'],
    [99.999, '壹佰元整'],
    [1_000_000_000_000, '壹万亿元整'],
    [1_000_000_000_001.01, '壹万亿零壹元零壹分'],
    [NaN, '零元整'],
    [Infinity, '零元整'],
    [-Infinity, '零元整']
  ])('formats %s as %s', (amount, expected) => {
    expect(amountToRmbChinese(amount)).toBe(expected);
  });

  it('throws when the rounded cents exceed the safe range', () => {
    expect(() => amountToRmbChinese(100_000_000_000_000)).toThrow(RangeError);
  });
});

describe('tax and totals', () => {
  it('adds exclusive tax and extracts inclusive tax', () => {
    expect(calculateLineItem(item, 'exclusive')).toEqual({ netAmount: 200, taxAmount: 26, grossAmount: 226 });
    expect(calculateLineItem({ ...item, unitPrice: 113 }, 'inclusive'))
      .toEqual({ netAmount: 200, taxAmount: 26, grossAmount: 226 });
    expect(calculateLineItem(item, 'inclusive')).toEqual({ netAmount: 176.99, taxAmount: 23.01, grossAmount: 200 });
  });

  it('rounds fractional quantities and line-level tax to cents', () => {
    expect(calculateLineItem({ ...item, qty: 0.5, unitPrice: 2.01, taxRate: 50 }, 'exclusive'))
      .toEqual({ netAmount: 1.01, taxAmount: 0.51, grossAmount: 1.52 });
    const tinyItem = { ...item, qty: 1, unitPrice: 0.05, taxRate: 10 };
    expect(calculateInvoiceTotals([tinyItem, tinyItem], 'exclusive')).toMatchObject({
      subtotalNet: 0.1, totalTax: 0.02, grandTotal: 0.12
    });
    expect(calculateLineItem({ ...tinyItem, unitPrice: 0.01, taxRate: 100 }, 'inclusive'))
      .toEqual({ netAmount: 0, taxAmount: 0.01, grossAmount: 0.01 });
  });

  it('sums integer cents and applies discounts after tax in both modes', () => {
    const smallItem = { ...item, qty: 1, unitPrice: 19.99, taxRate: 0 };
    const numberTrap = { ...smallItem, unitPrice: 0.1 + 0.2 };
    expect(calculateInvoiceTotals([item, smallItem, numberTrap], 'exclusive', 1.005)).toEqual({
      subtotalNet: 220.29, totalTax: 26, discountApplied: 1.01, grandTotal: 245.28,
      rmbUppercase: '贰佰肆拾伍元贰角捌分'
    });
    expect(calculateInvoiceTotals([{ ...item, unitPrice: 113 }, smallItem], 'inclusive', 10)).toEqual({
      subtotalNet: 219.99, totalTax: 26, discountApplied: 10, grandTotal: 235.99,
      rmbUppercase: '贰佰叁拾伍元玖角玖分'
    });
  });

  it('caps discounts, treats negative discounts as zero, and handles refunds and empty invoices', () => {
    expect(calculateInvoiceTotals([item], 'exclusive', 300)).toMatchObject({ discountApplied: 226, grandTotal: 0 });
    expect(calculateInvoiceTotals([item], 'exclusive', -50)).toMatchObject({ discountApplied: 0, grandTotal: 226 });
    expect(calculateInvoiceTotals([{ ...item, qty: -2 }], 'exclusive', 50)).toMatchObject({
      subtotalNet: -200, totalTax: -26, discountApplied: 0, grandTotal: -226, rmbUppercase: '负贰佰贰拾陆元整'
    });
    expect(calculateInvoiceTotals([], 'inclusive', 10)).toEqual({
      subtotalNet: 0, totalTax: 0, discountApplied: 0, grandTotal: 0, rmbUppercase: '零元整'
    });
  });

  it('rejects non-finite inputs, invalid rates, and totals outside the safe range', () => {
    expect(() => calculateLineItem({ ...item, qty: NaN }, 'exclusive')).toThrow(RangeError);
    expect(() => calculateLineItem({ ...item, taxRate: -1 }, 'inclusive')).toThrow(RangeError);
    expect(() => calculateInvoiceTotals([item], 'exclusive', Infinity)).toThrow(RangeError);
    const largeItem = { ...item, qty: 1, unitPrice: 50_000_000_000_000, taxRate: 0 };
    expect(() => calculateInvoiceTotals([largeItem, largeItem], 'exclusive')).toThrow(RangeError);
  });
});

describe('generateSealSvg', () => {
  it('draws the round seal with an arched company and a five-pointed star', () => {
    const svg = generateSealSvg(seal, 240);
    expect(svg).toContain('width="240" height="240" viewBox="0 0 160 160"');
    expect(svg).toContain('<circle');
    expect(svg).toContain('<textPath href="#seal-company-arc"');
    expect(svg).toContain(seal.companyText);
    expect(svg.match(/<polygon points="([^"]+)"/)?.[1].split(' ')).toHaveLength(10);
    expect(svg).toContain(seal.subText);
    expect(svg).toContain(seal.codeText);
  });

  it('draws oval and square outlines, and returns no markup for a disabled seal', () => {
    expect(generateSealSvg({ ...seal, style: 'oval' })).toContain('<ellipse');
    expect(generateSealSvg({ ...seal, style: 'square' })).toContain('<rect');
    expect(generateSealSvg({ ...seal, enabled: false })).toBe('');
    expect(generateSealSvg(seal, NaN)).toContain('width="160" height="160"');
  });

  it('escapes every user-provided string and replaces XML-invalid controls', () => {
    const svg = generateSealSvg({
      ...seal, companyText: 'A & B <工作室>', subText: '"财务"\u0000', codeText: "A'B",
      color: 'red" onload="alert(1)'
    });
    expect(svg).toContain('A &amp; B &lt;工作室&gt;');
    expect(svg).toContain('&quot;财务&quot;\uFFFD');
    expect(svg).toContain('A&apos;B');
    expect(svg).toContain('stroke="red&quot; onload=&quot;alert(1)"');
    expect(svg).not.toContain(' onload="');
  });
});

describe('invoice JSON', () => {
  it.each(['quote', 'expense', 'receipt'] as const)('round-trips the %s sample in both locales', docType => {
    const chinese = createSampleInvoice(docType);
    const english = createSampleInvoice(docType, 'en');
    expect(chinese).toMatchObject({ version: 1, locale: 'zh', docType });
    expect(english).toMatchObject({ version: 1, locale: 'en', docType });
    expect(chinese.title).not.toBe(english.title);
    expect(chinese.items[0].name).not.toBe(english.items[0].name);
    for (const doc of [chinese, english]) {
      expect(parseAndValidateInvoiceJson(serializeInvoiceJson(doc))).toEqual({ ok: true, data: doc });
    }
  });

  it('handles invalid JSON and rejects missing, unknown, or mistyped fields', () => {
    const doc = createSampleInvoice('quote');
    expect(parseAndValidateInvoiceJson('{')).toEqual({ ok: false, error: 'Invalid JSON.' });
    for (const invalid of [
      null, [], {}, { ...doc, version: 2 }, { ...doc, locale: 'fr' }, { ...doc, docType: 'bill' },
      { ...doc, taxMode: 'other' }, { ...doc, extra: true }, { ...doc, currencySymbol: undefined },
      { ...doc, issueDate: '2026-02-29' }, { ...doc, validUntil: 'tomorrow' },
      { ...doc, discountAmount: -1 }, { ...doc, discountAmount: '10' },
      { ...doc, issuer: { ...doc.issuer, phone: 123 } }, { ...doc, client: { ...doc.client, extra: true } },
      { ...doc, seal: { ...doc.seal, style: 'triangle' } }, { ...doc, seal: { ...doc.seal, enabled: 1 } },
      { ...doc, items: {} }, { ...doc, items: [{ ...item, qty: '2' }] },
      { ...doc, items: [{ ...item, unitPrice: null }] }, { ...doc, items: [{ ...item, taxRate: 101 }] },
      { ...doc, items: [{ ...item, id: ' ' }] }, { ...doc, items: [item, item] }
    ]) {
      expect(parseAndValidateInvoiceJson(JSON.stringify(invalid))).toMatchObject({ ok: false });
    }
  });

  it('accepts an empty draft and rejects amounts that would overflow', () => {
    const doc = { ...createSampleInvoice('expense'), items: [] };
    expect(parseAndValidateInvoiceJson(serializeInvoiceJson(doc))).toEqual({ ok: true, data: doc });
    const tooLarge = { ...doc, items: [{ ...item, unitPrice: 1e20 }] };
    expect(parseAndValidateInvoiceJson(serializeInvoiceJson(tooLarge))).toEqual({
      ok: false, error: 'Invoice amounts exceed the supported range.'
    });
  });
});

describe('Free and Pro gating', () => {
  it('gates document types and the watermark', () => {
    for (const docType of ['quote', 'expense', 'receipt'] as const) {
      expect(canUseDocType(docType, false)).toBe(docType === 'quote');
      expect(canUseDocType(docType, true)).toBe(true);
    }
    expect(shouldRenderWatermark(false)).toBe(true);
    expect(shouldRenderWatermark(true)).toBe(false);
  });

  it('returns the first three items on Free and all items on Pro without mutating input', () => {
    const items = Object.freeze(Array.from({ length: 5 }, (_, index) => ({ ...item, id: String(index) })));
    expect(getEffectiveItems(items, false)).toEqual(items.slice(0, 3));
    expect(getEffectiveItems(items, true)).toEqual(items);
    expect(getEffectiveItems(items, true)).not.toBe(items);
    expect(getEffectiveItems([], false)).toEqual([]);
  });
});
