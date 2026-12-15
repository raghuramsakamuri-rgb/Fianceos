import "server-only";
import Papa from "papaparse";
import { readSheet } from "read-excel-file/node";

export type Cell = string | number | boolean | Date | null;
export type Grid = Cell[][];

/** Parse a CSV or XLSX file into a grid of cells (first sheet for XLSX). */
export async function parseTabular(buf: Buffer, mime: string): Promise<Grid> {
  if (mime === "text/csv" || mime === "application/vnd.ms-excel") {
    const text = buf.toString("utf8").replace(/^\uFEFF/, "");
    const res = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
    return (res.data as string[][]).map((r) => r.map((c) => (c === "" ? null : c)));
  }
  const rows = await readSheet(buf);
  return rows.map((r) => r.map((c) => (c === undefined ? null : (c as Cell))));
}
