import {
  calculateInvoiceTotals,
  calculateLineItem,
  shouldRenderWatermark,
  type InvoiceDocument,
  type SealConfig
} from './invoiceEngine';

const A4_WIDTH_PX = 1654; // 210mm @ 200 DPI
const A4_HEIGHT_PX = 2339; // 297mm @ 200 DPI

function formatCurrency(symbol: string, amount: number): string {
  return `${symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatUnitPrice(symbol: string, amount: number): string {
  const hasSubCents = Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6;
  return `${symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: hasSubCents ? 4 : 2
  })}`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of Array.from(para)) {
      const candidate = current + ch;
      if (ctx.measureText(candidate).width > maxWidth && current) {
        lines.push(current);
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

export function drawSealOnCanvas(
  ctx: CanvasRenderingContext2D,
  seal: SealConfig,
  centerX: number,
  centerY: number,
  size = 240
): void {
  if (!seal.enabled) return;
  const scale = size / 160;
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.rotate(-0.14);
  ctx.scale(scale, scale);

  const color = /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(seal.color.trim())
    ? seal.color.trim()
    : '#b42324';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 4;

  if (seal.style === 'round') {
    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 === 0 ? 22 : 9;
      const sx = Math.cos(angle) * r;
      const sy = Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fill();

    const chars = Array.from(seal.companyText.trim());
    if (chars.length > 0) {
      ctx.font = '700 15px "PingFang SC", "Microsoft YaHei UI", serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const arcSpan = Math.min(Math.PI * 1.35, Math.max(0.75, chars.length * 0.22));
      const step = chars.length === 1 ? 0 : arcSpan / (chars.length - 1);
      const startAngle = -Math.PI / 2 - arcSpan / 2;
      chars.forEach((ch, idx) => {
        const theta = startAngle + step * idx;
        ctx.save();
        ctx.rotate(theta + Math.PI / 2);
        ctx.translate(0, -54);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      });
    }

    ctx.font = '700 14px "PingFang SC", "Microsoft YaHei UI", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(seal.subText, 0, 38);

    ctx.font = '600 10px Consolas, monospace';
    ctx.fillText(seal.codeText, 0, 56);
  } else if (seal.style === 'oval') {
    ctx.beginPath();
    ctx.ellipse(0, 0, 74, 52, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 15px "PingFang SC", "Microsoft YaHei UI", serif';
    ctx.fillText(seal.companyText, 0, -16);
    ctx.font = '700 14px "PingFang SC", "Microsoft YaHei UI", serif';
    ctx.fillText(seal.subText, 0, 9);
    ctx.font = '600 10px Consolas, monospace';
    ctx.fillText(seal.codeText, 0, 30);
  } else {
    ctx.strokeRect(-71, -71, 142, 142);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 16px "PingFang SC", "Microsoft YaHei UI", serif';
    ctx.fillText(seal.companyText, 0, -18);
    ctx.font = '700 14px "PingFang SC", "Microsoft YaHei UI", serif';
    ctx.fillText(seal.subText, 0, 14);
    ctx.font = '600 10px Consolas, monospace';
    ctx.fillText(seal.codeText, 0, 42);
  }

  ctx.restore();
}

function drawTableHeader(
  ctx: CanvasRenderingContext2D,
  padX: number,
  contentW: number,
  colX: number[],
  y: number,
  accent: string,
  isZh: boolean
): number {
  ctx.fillStyle = '#EEF6F5';
  ctx.fillRect(padX, y, contentW, 54);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(padX, y);
  ctx.lineTo(padX + contentW, y);
  ctx.moveTo(padX, y + 54);
  ctx.lineTo(padX + contentW, y + 54);
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 19px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText('#', colX[0] + 12, y + 34);
  ctx.fillText(isZh ? '项目 / 规格描述' : 'Description', colX[1] + 8, y + 34);
  ctx.fillText(isZh ? '单位' : 'Unit', colX[2] + 8, y + 34);
  ctx.textAlign = 'right';
  ctx.fillText(isZh ? '数量' : 'Qty', colX[4] - 12, y + 34);
  ctx.fillText(isZh ? '单价' : 'Unit Price', colX[5] - 12, y + 34);
  ctx.fillText(isZh ? '税率' : 'Tax', colX[6] - 12, y + 34);
  ctx.fillText(isZh ? '金额' : 'Amount', colX[7] - 12, y + 34);
  ctx.textAlign = 'left';
  return y + 54;
}

export function renderInvoiceToCanvas(
  doc: InvoiceDocument,
  licenseActive: boolean
): HTMLCanvasElement {
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) throw new Error('Canvas 2D context unavailable');

  const isZh = doc.locale === 'zh';
  const accent = /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(doc.accentColor.trim())
    ? doc.accentColor.trim()
    : '#0F766E';
  const padX = 110;
  const contentW = A4_WIDTH_PX - padX * 2;
  const colX = [
    padX,
    padX + 68,
    padX + 490,
    padX + 610,
    padX + 750,
    padX + 940,
    padX + 1070,
    padX + contentW
  ];
  const descMaxW = colX[2] - colX[1] - 20;
  const cardW = (contentW - 28) / 2;

  // Pre-measure party cards
  mctx.font = '500 18px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const partyMetaLines = (party: InvoiceDocument['issuer']) => {
    const raw = [
      party.contact || party.phone ? `${party.contact}  ${party.phone}`.trim() : '',
      party.taxId ? `${isZh ? '税号' : 'Tax ID'}: ${party.taxId}` : '',
      party.bankInfo ? `${isZh ? '账户' : 'Bank'}: ${party.bankInfo}` : '',
      party.address
    ].filter(Boolean);
    return raw.flatMap((line) => wrapLines(mctx, line, cardW - 40));
  };
  const issuerLines = partyMetaLines(doc.issuer);
  const clientLines = partyMetaLines(doc.client);
  const cardH = Math.max(196, 108 + Math.max(issuerLines.length, clientLines.length) * 26);

  // Pre-measure rows
  const rowEntries = doc.items.map((item) => {
    mctx.font = '600 20px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const nameLines = wrapLines(mctx, item.name || '-', descMaxW);
    mctx.font = '500 17px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const specLines = item.spec ? wrapLines(mctx, item.spec, descMaxW) : [];
    const rowH = Math.max(58, 28 + nameLines.length * 26 + specLines.length * 22);
    return { item, nameLines, specLines, rowH };
  });

  // Pre-measure footer notes
  mctx.font = '500 19px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const noteText = [doc.paymentTerms, doc.notes].filter(Boolean).join('\n');
  const noteLines = wrapLines(mctx, noteText, contentW - 310);
  const footerH = Math.max(250, 96 + noteLines.length * 28);

  // Dry-run vertical pagination to compute total pages
  let pageCount = 1;
  let simY = 115 + 78 + 38 + cardH + 34 + 54;
  const pageBottomMargin = 110;
  for (const row of rowEntries) {
    if (simY + row.rowH > pageCount * A4_HEIGHT_PX - pageBottomMargin) {
      pageCount++;
      simY = (pageCount - 1) * A4_HEIGHT_PX + 110 + 54;
    }
    simY += row.rowH;
  }
  const summaryPlusFooterH = 38 + 215 + 48 + footerH;
  if (simY + summaryPlusFooterH > pageCount * A4_HEIGHT_PX - pageBottomMargin) {
    pageCount++;
  }

  const canvas = document.createElement('canvas');
  canvas.width = A4_WIDTH_PX;
  canvas.height = A4_HEIGHT_PX * pageCount;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const totals = calculateInvoiceTotals(doc.items, doc.taxMode, doc.discountAmount);

  // Fill white background across all pages + subtle page boundary rule if multi-page
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let p = 1; p < pageCount; p++) {
    ctx.strokeStyle = '#CBD5E1';
    ctx.setLineDash([12, 8]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, p * A4_HEIGHT_PX);
    ctx.lineTo(A4_WIDTH_PX, p * A4_HEIGHT_PX);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  let currentPage = 1;
  let y = 115;

  // Header
  ctx.fillStyle = accent;
  ctx.font = '800 50px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(doc.title || (isZh ? '单据' : 'Document'), padX, y);

  ctx.fillStyle = '#475569';
  ctx.font = '600 22px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(doc.issuer.name, padX, y + 40);

  ctx.textAlign = 'right';
  ctx.font = '600 21px "JetBrains Mono", Consolas, monospace';
  ctx.fillStyle = '#0F172A';
  ctx.fillText(`${isZh ? '单据编号' : 'No.'}: ${doc.docNumber}`, A4_WIDTH_PX - padX, y - 10);
  ctx.fillStyle = '#475569';
  ctx.font = '500 20px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(`${isZh ? '开具日期' : 'Issue Date'}: ${doc.issueDate}`, A4_WIDTH_PX - padX, y + 22);
  if (doc.validUntil) {
    ctx.fillText(`${isZh ? '有效期至' : 'Valid Until'}: ${doc.validUntil}`, A4_WIDTH_PX - padX, y + 52);
  }
  ctx.textAlign = 'left';

  y += 78;
  ctx.fillStyle = accent;
  ctx.fillRect(padX, y, contentW, 5);
  y += 38;

  // Party cards
  const parties = [
    {
      label: isZh ? (doc.docType === 'expense' ? '报销人信息' : '开具方信息') : 'FROM / ISSUER',
      name: doc.issuer.name,
      lines: issuerLines,
      x: padX
    },
    {
      label: isZh ? (doc.docType === 'expense' ? '审批 / 归属公司' : '客户 / 付款方') : 'TO / CLIENT',
      name: doc.client.name,
      lines: clientLines,
      x: padX + cardW + 28
    }
  ];

  for (const box of parties) {
    ctx.fillStyle = '#F8FAFC';
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.fillRect(box.x, y, cardW, cardH);
    ctx.strokeRect(box.x, y, cardW, cardH);

    ctx.fillStyle = accent;
    ctx.font = '800 18px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(box.label, box.x + 20, y + 32);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 22px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(box.name || '-', box.x + 20, y + 66);

    ctx.fillStyle = '#475569';
    ctx.font = '500 18px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    box.lines.forEach((line, idx) => {
      ctx.fillText(line, box.x + 20, y + 100 + idx * 26);
    });
  }

  y += cardH + 34;
  y = drawTableHeader(ctx, padX, contentW, colX, y, accent, isZh);

  rowEntries.forEach((row, idx) => {
    if (y + row.rowH > currentPage * A4_HEIGHT_PX - pageBottomMargin) {
      currentPage++;
      y = (currentPage - 1) * A4_HEIGHT_PX + 110;
      y = drawTableHeader(ctx, padX, contentW, colX, y, accent, isZh);
    }

    const { item, nameLines, specLines, rowH } = row;
    const lineTotals = calculateLineItem(item, doc.taxMode);

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 20px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(String(idx + 1), colX[0] + 12, y + 34);
    nameLines.forEach((nl, nIdx) => {
      ctx.fillText(nl, colX[1] + 8, y + 34 + nIdx * 26);
    });

    if (specLines.length > 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '500 17px "PingFang SC", "Microsoft YaHei UI", sans-serif';
      specLines.forEach((sl, sIdx) => {
        ctx.fillText(sl, colX[1] + 8, y + 34 + nameLines.length * 26 + sIdx * 22);
      });
    }

    ctx.fillStyle = '#334155';
    ctx.font = '500 19px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(item.unit, colX[2] + 8, y + 34);

    ctx.textAlign = 'right';
    ctx.font = '500 19px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(String(item.qty), colX[4] - 12, y + 34);
    ctx.fillText(formatUnitPrice(doc.currencySymbol, item.unitPrice), colX[5] - 12, y + 34);
    ctx.fillText(`${item.taxRate}%`, colX[6] - 12, y + 34);
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 20px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(formatCurrency(doc.currencySymbol, lineTotals.grossAmount), colX[7] - 12, y + 34);
    ctx.textAlign = 'left';

    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, y + rowH);
    ctx.lineTo(padX + contentW, y + rowH);
    ctx.stroke();

    y += rowH;
  });

  if (y + summaryPlusFooterH > currentPage * A4_HEIGHT_PX - pageBottomMargin) {
    currentPage++;
    y = (currentPage - 1) * A4_HEIGHT_PX + 110;
  }

  // Summary boxes
  y += 38;
  const rmbW = Math.round(contentW * 0.56);
  const totW = contentW - rmbW - 26;
  const totX = padX + rmbW + 26;
  const sumH = 215;

  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.fillRect(padX, y, rmbW, sumH);
  ctx.strokeRect(padX, y, rmbW, sumH);

  const isRmb = doc.currencySymbol === '¥';
  ctx.fillStyle = '#64748B';
  ctx.font = '700 19px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(
    isRmb
      ? isZh
        ? '人民币大写金额'
        : 'RMB Amount in Words'
      : isZh
        ? `外币结算合计 (${doc.currencySymbol})`
        : `Settlement Currency (${doc.currencySymbol})`,
    padX + 22,
    y + 38
  );

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 26px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const wordLine = isRmb
    ? totals.rmbUppercase
    : `${doc.currencySymbol}${totals.grandTotal.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })}`;
  const rmbLines = wrapLines(ctx, wordLine, rmbW - 44);
  rmbLines.slice(0, 2).forEach((line, idx) => {
    ctx.fillText(line, padX + 22, y + 84 + idx * 36);
  });

  ctx.fillStyle = '#475569';
  ctx.font = '500 18px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(
    `${isZh ? '计税口径' : 'Tax Mode'}: ${
      doc.taxMode === 'inclusive'
        ? isZh
          ? '单价含税'
          : 'Tax Inclusive'
        : isZh
          ? '单价不含税'
          : 'Tax Exclusive'
    }`,
    padX + 22,
    y + 184
  );

  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#CBD5E1';
  ctx.fillRect(totX, y, totW, sumH);
  ctx.strokeRect(totX, y, totW, sumH);

  const summaryRows: [string, string][] = [
    [isZh ? '不含税小计' : 'Subtotal (Net)', formatCurrency(doc.currencySymbol, totals.subtotalNet)],
    [isZh ? '税额合计' : 'Tax Total', formatCurrency(doc.currencySymbol, totals.totalTax)],
    [
      isZh ? '优惠 / 减免' : 'Discount',
      `-${formatCurrency(doc.currencySymbol, totals.discountApplied)}`
    ]
  ];
  summaryRows.forEach(([label, val], idx) => {
    const ry = y + 40 + idx * 36;
    ctx.fillStyle = '#475569';
    ctx.font = '600 19px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(label, totX + 20, ry);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#0F172A';
    ctx.font = '600 20px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(val, totX + totW - 20, ry);
    ctx.textAlign = 'left';
  });

  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(totX + 18, y + 146);
  ctx.lineTo(totX + totW - 18, y + 146);
  ctx.stroke();

  ctx.fillStyle = accent;
  ctx.font = '800 23px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(isZh ? '价税合计' : 'Grand Total', totX + 20, y + 190);
  ctx.textAlign = 'right';
  ctx.font = '800 30px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(formatCurrency(doc.currencySymbol, totals.grandTotal), totX + totW - 20, y + 190);
  ctx.textAlign = 'left';

  // Footer positioned below summary or anchored near bottom of last page
  const minFooterY = (currentPage - 1) * A4_HEIGHT_PX + 1960;
  const footerY = Math.max(y + sumH + 48, minFooterY);

  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX, footerY - 24);
  ctx.lineTo(A4_WIDTH_PX - padX, footerY - 24);
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 20px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(isZh ? '付款与备注条款' : 'Terms & Notes', padX, footerY + 14);

  ctx.fillStyle = '#475569';
  ctx.font = '500 19px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  noteLines.forEach((line, idx) => {
    ctx.fillText(line, padX, footerY + 50 + idx * 28);
  });

  if (doc.seal.enabled) {
    drawSealOnCanvas(ctx, doc.seal, A4_WIDTH_PX - padX - 130, footerY + 115, 230);
  }

  // Watermark across all pages when unlicensed
  if (shouldRenderWatermark(licenseActive)) {
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.09)';
    ctx.font = '800 44px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'center';
    const label = isZh ? 'InvoiceKit 演示版 · 仅供预览' : 'InvoiceKit Demo Preview';
    for (let p = 0; p < pageCount; p++) {
      const yOffset = p * A4_HEIGHT_PX;
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 2; col++) {
          ctx.save();
          ctx.translate(430 + col * 780, yOffset + 420 + row * 500);
          ctx.rotate(-0.48);
          ctx.fillText(label, 0, 0);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  }

  return canvas;
}

export async function exportInvoicePngBlob(
  doc: InvoiceDocument,
  licenseActive: boolean
): Promise<Blob> {
  const canvas = renderInvoiceToCanvas(doc, licenseActive);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode PNG'));
    }, 'image/png');
  });
}
