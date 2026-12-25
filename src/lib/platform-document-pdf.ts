import jsPDF from "jspdf";
import type {
  PlatformDocument,
  PlatformDocumentControlRow,
} from "./platform-documents-types";
import { withResolvedDocumentMetadata } from "./platform-document-control";
import {
  applyRunStyle,
  htmlToRichTextSegments,
  isRichTextContent,
  type RichTextRun,
  type RichTextTable,
} from "./platform-document-rich-text-pdf";

const HEADER_COLOR: [number, number, number] = [30, 58, 95];
const TABLE_HEADER_BG: [number, number, number] = [30, 58, 95];
const MARGIN = 18;
const HEADER_Y = 12;
const FOOTER_Y = 287;
const CONTENT_TOP = 22;
const CONTENT_BOTTOM = 275;

function formatVersion(doc: PlatformDocument): string {
  const v = doc.version || 1;
  return Number.isInteger(v) ? `${v}.0` : String(v);
}

function headerText(doc: PlatformDocument): string {
  const version = formatVersion(doc);
  if (doc.slug === "msa" && !doc.organizationName) {
    return `PREP SERVICES FBA LLC | Master Service Agreement | Version ${version}`;
  }
  const base = doc.headerLine || doc.title;
  return `${base} | Version ${version}`;
}

function footerText(doc: PlatformDocument, page: number, total: number): string {
  const label = doc.footerLine || "Prep Services FBA LLC";
  return `${label} | ${page} of ${total}`;
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\t/g, " ").trim();
}

type PdfLayout = {
  pdf: jsPDF;
  y: number;
  pageWidth: number;
  maxWidth: number;
  margin: number;
};

function createLayout(pdf: jsPDF): PdfLayout {
  return {
    pdf,
    y: CONTENT_TOP,
    pageWidth: pdf.internal.pageSize.getWidth(),
    maxWidth: pdf.internal.pageSize.getWidth() - MARGIN * 2,
    margin: MARGIN,
  };
}

function drawPageChrome(layout: PdfLayout, doc: PlatformDocument, page: number, total: number) {
  const { pdf, pageWidth } = layout;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(...HEADER_COLOR);
  const header = headerText(doc);
  pdf.text(header, pageWidth / 2, HEADER_Y, { align: "center" });
  pdf.setDrawColor(200, 200, 200);
  pdf.line(MARGIN, HEADER_Y + 2, pageWidth - MARGIN, HEADER_Y + 2);

  pdf.setFontSize(7);
  pdf.setTextColor(100, 100, 100);
  pdf.setDrawColor(200, 200, 200);
  pdf.line(MARGIN, FOOTER_Y - 3, pageWidth - MARGIN, FOOTER_Y - 3);
  pdf.text(footerText(doc, page, total), pageWidth / 2, FOOTER_Y, { align: "center" });
  pdf.setTextColor(0, 0, 0);
}

function ensureSpace(layout: PdfLayout, needed: number, doc: PlatformDocument, pageRef: { current: number; total: number }) {
  if (layout.y + needed <= CONTENT_BOTTOM) return;
  layout.pdf.addPage();
  pageRef.current += 1;
  pageRef.total += 1;
  layout.y = CONTENT_TOP;
}

function addParagraph(
  layout: PdfLayout,
  text: string,
  fontSize: number,
  isBold = false,
  doc: PlatformDocument,
  pageRef: { current: number; total: number },
  lineGap = 0.42
) {
  const content = normalizeText(text);
  if (!content) return;
  layout.pdf.setFontSize(fontSize);
  layout.pdf.setFont("helvetica", isBold ? "bold" : "normal");
  const lines = layout.pdf.splitTextToSize(content, layout.maxWidth);
  const lineHeight = fontSize * lineGap;
  for (const line of lines) {
    ensureSpace(layout, lineHeight + 1, doc, pageRef);
    layout.pdf.text(line, layout.margin, layout.y);
    layout.y += lineHeight;
  }
  layout.y += 2;
}

function drawRichTextTable(
  layout: PdfLayout,
  table: RichTextTable,
  fontSize: number,
  doc: PlatformDocument,
  pageRef: { current: number; total: number }
) {
  if (!table.rows.length) return;

  const colCount = Math.max(...table.rows.map((row) => row.length));
  const colWidth = layout.maxWidth / colCount;
  const lineHeight = fontSize * 0.42;
  const padding = 1.5;

  for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
    const row = table.rows[rowIndex];
    const isHeader = table.hasHeaderRow && rowIndex === 0;

    layout.pdf.setFontSize(fontSize);
    layout.pdf.setFont("helvetica", isHeader ? "bold" : "normal");

    const cellLineCounts = row.map((cell) => {
      const lines = layout.pdf.splitTextToSize(cell || " ", Math.max(colWidth - padding * 2, 8));
      return Math.max(1, lines.length);
    });
    const rowHeight = Math.max(...cellLineCounts) * lineHeight + padding * 2;

    ensureSpace(layout, rowHeight + 2, doc, pageRef);

    let x = layout.margin;
    for (let colIndex = 0; colIndex < colCount; colIndex++) {
      const cellText = row[colIndex] || "";

      layout.pdf.setDrawColor(210, 210, 210);
      if (isHeader) {
        layout.pdf.setFillColor(...TABLE_HEADER_BG);
        layout.pdf.rect(x, layout.y - 4, colWidth, rowHeight, "FD");
        layout.pdf.setTextColor(255, 255, 255);
      } else {
        layout.pdf.rect(x, layout.y - 4, colWidth, rowHeight);
        layout.pdf.setTextColor(0, 0, 0);
      }

      layout.pdf.setFont("helvetica", isHeader ? "bold" : "normal");
      const lines = layout.pdf.splitTextToSize(cellText || " ", Math.max(colWidth - padding * 2, 8));
      let textY = layout.y;
      for (const line of lines) {
        layout.pdf.text(line, x + padding, textY);
        textY += lineHeight;
      }

      x += colWidth;
    }

    layout.y += rowHeight;
    layout.pdf.setTextColor(0, 0, 0);
  }

  layout.y += 4;
}

function drawRichTextRunsOnLayout(
  layout: PdfLayout,
  runs: RichTextRun[],
  defaultFontSize: number,
  doc: PlatformDocument,
  pageRef: { current: number; total: number }
) {
  if (!runs.length) return;

  const lineHeightFactor = 0.42;
  let y = layout.y;
  let cursorX = layout.margin;
  const rightEdge = layout.margin + layout.maxWidth;

  const ensureLineSpace = (fontSize: number) => {
    if (y + fontSize * lineHeightFactor > CONTENT_BOTTOM) {
      layout.pdf.addPage();
      pageRef.current += 1;
      pageRef.total += 1;
      y = CONTENT_TOP;
      cursorX = layout.margin;
    }
  };

  for (const run of runs) {
    const fontSize = run.fontSize || defaultFontSize;

    if (run.text === "\n") {
      cursorX = layout.margin;
      y += fontSize * lineHeightFactor;
      ensureLineSpace(fontSize);
      continue;
    }

    applyRunStyle(layout.pdf, run);
    const parts = run.text.split(/(\s+)/);

    for (const part of parts) {
      if (!part) continue;
      ensureLineSpace(fontSize);
      const width = layout.pdf.getTextWidth(part);
      if (cursorX + width > rightEdge && cursorX > layout.margin) {
        cursorX = layout.margin;
        y += fontSize * lineHeightFactor;
        ensureLineSpace(fontSize);
      }
      layout.pdf.text(part, cursorX, y);
      if (run.underline && part.trim()) {
        layout.pdf.setDrawColor(0, 0, 0);
        layout.pdf.line(cursorX, y + 0.8, cursorX + width, y + 0.8);
      }
      cursorX += width;
    }
  }

  layout.y = y + defaultFontSize * lineHeightFactor + 2;
}

function addRichTextBody(
  layout: PdfLayout,
  html: string,
  defaultFontSize: number,
  doc: PlatformDocument,
  pageRef: { current: number; total: number }
) {
  const segments = htmlToRichTextSegments(html, defaultFontSize);
  if (!segments.length) return;

  for (const segment of segments) {
    if (segment.type === "table") {
      drawRichTextTable(layout, segment.table, defaultFontSize, doc, pageRef);
      continue;
    }
    drawRichTextRunsOnLayout(layout, segment.runs, defaultFontSize, doc, pageRef);
  }
}

function addBodyContent(
  layout: PdfLayout,
  text: string,
  fontSize: number,
  doc: PlatformDocument,
  pageRef: { current: number; total: number }
) {
  if (isRichTextContent(text)) {
    addRichTextBody(layout, text, fontSize, doc, pageRef);
    return;
  }
  addParagraph(layout, text, fontSize, false, doc, pageRef);
}

function drawKeyValueTable(
  layout: PdfLayout,
  rows: PlatformDocumentControlRow[],
  doc: PlatformDocument,
  pageRef: { current: number; total: number },
  showHeading: boolean
) {
  if (!rows.length) return;

  if (showHeading) {
    addParagraph(layout, "Document Control", 11, true, doc, pageRef);
    layout.y += 1;
  }

  const col1 = layout.maxWidth * 0.35;
  const col2 = layout.maxWidth * 0.65;
  const rowHeight = 7;
  const tableWidth = layout.maxWidth;

  ensureSpace(layout, rowHeight + 4, doc, pageRef);

  const drawHeader = () => {
    layout.pdf.setFillColor(...TABLE_HEADER_BG);
    layout.pdf.rect(layout.margin, layout.y - 4.5, tableWidth, rowHeight, "F");
    layout.pdf.setTextColor(255, 255, 255);
    layout.pdf.setFontSize(9);
    layout.pdf.setFont("helvetica", "bold");
    layout.pdf.text("Field", layout.margin + 2, layout.y);
    layout.pdf.text("Value", layout.margin + col1 + 2, layout.y);
    layout.pdf.setTextColor(0, 0, 0);
    layout.y += rowHeight;
  };

  drawHeader();

  for (const row of rows) {
    ensureSpace(layout, rowHeight + 2, doc, pageRef);
    if (layout.y > CONTENT_BOTTOM - rowHeight) {
      drawHeader();
    }
    layout.pdf.setDrawColor(210, 210, 210);
    layout.pdf.rect(layout.margin, layout.y - 4.5, tableWidth, rowHeight);
    layout.pdf.line(layout.margin + col1, layout.y - 4.5, layout.margin + col1, layout.y - 4.5 + rowHeight);
    layout.pdf.setFontSize(8.5);
    layout.pdf.setFont("helvetica", "bold");
    layout.pdf.text(row.field, layout.margin + 2, layout.y);
    layout.pdf.setFont("helvetica", "normal");
    const valueLines = layout.pdf.splitTextToSize(row.value, col2 - 4);
    layout.pdf.text(valueLines[0] || "", layout.margin + col1 + 2, layout.y);
    layout.y += rowHeight;
  }
  layout.y += 4;
}

export type SignedMsaAcceptanceData = {
  effectiveDate: string;
  clientDetails: {
    legalName: string;
    companyName: string;
    address: string;
    email: string;
    phone: string;
  };
  acceptedAt?: string;
};

function drawSignedMsaAcceptance(
  layout: PdfLayout,
  doc: PlatformDocument,
  pageRef: { current: number; total: number },
  acceptance: SignedMsaAcceptanceData
) {
  layout.y += 8;
  addParagraph(layout, "Execution and acceptance", 11, true, doc, pageRef);
  addParagraph(
    layout,
    `This Master Service Agreement is entered into as of ${acceptance.effectiveDate}.`,
    9,
    false,
    doc,
    pageRef
  );

  addParagraph(layout, "Client", 10, true, doc, pageRef);
  addParagraph(layout, acceptance.clientDetails.companyName, 9, false, doc, pageRef);
  addParagraph(layout, acceptance.clientDetails.address, 9, false, doc, pageRef);
  addParagraph(
    layout,
    `${acceptance.clientDetails.email} | ${acceptance.clientDetails.phone}`,
    9,
    false,
    doc,
    pageRef
  );

  addParagraph(
    layout,
    `ACCEPTANCE: This Agreement may be executed electronically and shall be deemed legally binding upon digital acceptance through the ${doc.organizationName || "PrepCorex"} client portal.`,
    9,
    true,
    doc,
    pageRef
  );
  addParagraph(
    layout,
    `Accepted by: ${acceptance.clientDetails.legalName}`,
    9,
    false,
    doc,
    pageRef
  );
  if (acceptance.acceptedAt) {
    addParagraph(layout, `Date: ${acceptance.acceptedAt}`, 9, false, doc, pageRef);
  }
}

export type GeneratePlatformDocumentPdfOptions = {
  signedMsaAcceptance?: SignedMsaAcceptanceData;
};

/** Signature page appended to a partner-uploaded MSA PDF after the client signs. */
export async function generateSignedMsaAcceptancePagePDF(
  doc: PlatformDocument,
  acceptance: SignedMsaAcceptanceData
): Promise<Blob> {
  const resolved = withResolvedDocumentMetadata(doc);
  const pdf = new jsPDF("p", "mm", "a4");
  const layout = createLayout(pdf);
  const pageRef = { current: 1, total: 1 };
  drawSignedMsaAcceptance(layout, resolved, pageRef, acceptance);
  drawPageChrome(layout, resolved, 1, 1);
  return pdf.output("blob");
}

export async function generatePlatformDocumentPDF(
  doc: PlatformDocument,
  options?: GeneratePlatformDocumentPdfOptions
): Promise<Blob> {
  const resolved = withResolvedDocumentMetadata(doc);
  if (doc.documentControl?.length) {
    resolved.documentControl = doc.documentControl;
  }
  const pdf = new jsPDF("p", "mm", "a4");
  const layout = createLayout(pdf);
  const pageRef = { current: 1, total: 1 };

  if (resolved.coverTitle) {
    addParagraph(layout, resolved.coverTitle, 16, true, doc, pageRef, 0.5);
    layout.y += 2;
  }
  if (resolved.coverSubtitle) {
    addParagraph(layout, resolved.coverSubtitle, 10, false, doc, pageRef);
    layout.y += 2;
  }

  if (resolved.documentControl?.length) {
    drawKeyValueTable(
      layout,
      resolved.documentControl,
      doc,
      pageRef,
      resolved.showDocumentControlHeading ?? resolved.slug === "msa"
    );
  }

  if (resolved.preamble) {
    addParagraph(layout, "Important Notice", 11, true, doc, pageRef);
    addBodyContent(layout, resolved.preamble, 9, doc, pageRef);
  }

  if (resolved.intro) {
    addBodyContent(layout, resolved.intro, 9, doc, pageRef);
  }

  if (resolved.tableOfContents) {
    addParagraph(layout, "Table of Contents", 11, true, doc, pageRef);
    addBodyContent(layout, resolved.tableOfContents, 8.5, doc, pageRef);
  }

  for (const section of resolved.sections) {
    ensureSpace(layout, 14, doc, pageRef);
    addParagraph(layout, section.title, 10, true, doc, pageRef);
    layout.y += 1;
    addBodyContent(layout, section.body, 9, doc, pageRef);
    layout.y += 4;
  }

  if (options?.signedMsaAcceptance) {
    drawSignedMsaAcceptance(layout, resolved, pageRef, options.signedMsaAcceptance);
  }

  const totalPages = pdf.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    pdf.setPage(i);
    drawPageChrome(layout, resolved, i, totalPages);
  }

  return pdf.output("blob");
}

export function platformDocumentPdfFilename(doc: PlatformDocument): string {
  const version = formatVersion(doc).replace(/\s+/g, "");
  const slugLabel =
    doc.slug === "msa" ? "MSA" : doc.slug === "terms" ? "Schedule-A" : "Schedule-D";
  const orgPrefix = doc.organizationName
    ? doc.organizationName.replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") ||
      "Partner"
    : "Prep-Services-FBA";
  return `${orgPrefix}-${slugLabel}-v${version}.pdf`;
}
