/** Writes CSV that Excel, Google Sheets and accounting software import cleanly. */

type Cell = string | number | null | undefined;

/** Thebe → "1234.50" (plain decimal, no "P" or thousands separators, for spreadsheets). */
export function pula(thebe: number | null | undefined): string {
  if (thebe === null || thebe === undefined) return "";
  const sign = thebe < 0 ? "-" : "";
  const abs = Math.abs(Math.round(thebe));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function cell(v: Cell): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // A text cell starting with = + - @ would run as a formula in a spreadsheet: neutralise it
  // (numbers such as -12.50 are left alone).
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: Cell[][]): string {
  // BOM so Excel opens UTF-8 (names like "Dikgang Ntšhabeleng") correctly; CRLF per RFC 4180
  return "﻿" + [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
