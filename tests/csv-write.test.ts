import { describe, expect, it } from "vitest";
import { pula, toCsv } from "@/lib/csv/write";

describe("CSV export", () => {
  it("formats money as plain decimals", () => {
    expect(pula(123450)).toBe("1234.50");
    expect(pula(-5)).toBe("-0.05");
    expect(pula(0)).toBe("0.00");
    expect(pula(null)).toBe("");
  });
  it("quotes, keeps UTF-8 and neutralises formulas", () => {
    const csv = toCsv(["Name", "Note", "Amount"], [["Ntšhabeleng, D", '=HYPERLINK("x")', "-12.50"], ["@evil", 'say "hi"', 3]]);
    expect(csv.startsWith("﻿Name,Note,Amount\r\n")).toBe(true);
    expect(csv).toContain('"Ntšhabeleng, D","\'=HYPERLINK(""x"")",-12.50\r\n');
    expect(csv).toContain("'@evil,\"say \"\"hi\"\"\",3\r\n");
  });
});
