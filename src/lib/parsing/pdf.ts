import "server-only";
import { extractText, getDocumentProxy } from "unpdf";

/**
 * Extract the text layer from a PDF. Scanned PDFs have no text layer; the caller then
 * needs OCR (OpenAI vision in this MVP) or routes the document to manual review.
 */
export async function extractPdfText(buf: Buffer): Promise<{ text: string; pages: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [text];
  return { text: pages.join("\n\f\n"), pages: totalPages };
}

/** Heuristic: fewer than ~40 printable characters per page means it is probably scanned. */
export function looksScanned(text: string, pages: number) {
  const printable = text.replace(/\s+/g, "").length;
  return printable < 40 * Math.max(1, pages);
}
