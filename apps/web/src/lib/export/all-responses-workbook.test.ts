import { describe, expect, it } from "vitest";
import { campusDetail, campusTracker } from "@mqi/shared";
import { buildAllResponsesWorkbook } from "./all-responses-workbook";

/** W84: Tracker, Detail and Descriptive (Tracker and Detail come worked out from the server). */
describe("exported workbook", () => {
  const header = ["Survey ID", "Timestamp", "Campus Name", "School ID", "Region", "Area", "Overall Score", "Location Name", "Floor Level", "Location Type", "Rubric Version", "Paint"];
  const rows = [["s1", "2026-11-10T05:00:00.000Z", "OGS Trust Campus", "947", "South West", "Gadap", "72", "Class 1 A", "Ground", "Classroom", "2026-11-18", "Good"]];

  it("has Tracker, Detail and Descriptive", () => {
    const detail = campusDetail(rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]!]))), [], []);
    const wb = buildAllResponsesWorkbook({ header, rows }, { detail, tracker: campusTracker(detail, []), generatedAt: "" }, new Date("2026-11-21T00:00:00Z"));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Tracker", "Detail", "HOCO review", "Descriptive"]);
    const sheet = wb.getWorksheet("Detail")!;
    expect(sheet.getRow(1).getCell(3).value).toBe("Campus");
    expect(sheet.getRow(2).getCell(3).value).toBe("OGS Trust Campus");
  });

  it("W134: Detail and the HOCO review sheet carry HOCO's ruling and the Structural Consultant", () => {
    const detail = campusDetail(rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]!]))), [], []);
    const wb = buildAllResponsesWorkbook({ header, rows }, {
      detail,
      tracker: campusTracker(detail, []),
      generatedAt: "",
      rulings: {
        "947": { campusId: "947", name: "OGS Trust Campus", region: "South West", status: "critical", observed: "partial", remark: "Cracks in the slab", by: "Dev Verifier", at: "2026-12-10T09:30:00.000Z", consultant: "Zia Engineers" },
        "1306": { campusId: "1306", name: "Zia Campus", region: "North", status: "partial", observed: "none", remark: "Seen on site", by: "Dev Verifier", at: "2026-12-11T10:00:00.000Z" },
      },
      assignments: { "947": { campusId: "947", consultant: "Zia Engineers", note: "Visit by Friday", by: "Dev Verifier", at: "2026-12-09T08:00:00.000Z" } },
      consultants: [{ name: "Zia Engineers", contact: "0300 0000000" }],
    });
    const d = wb.getWorksheet("Detail")!;
    const col = (ws: typeof d, head: string) => (ws.getRow(1).values as unknown[]).indexOf(head);
    expect(d.getRow(2).getCell(col(d, "HOCO review")).value).toBe("Marked Critically Unsafe by HOCO");
    expect(d.getRow(2).getCell(col(d, "HOCO remark")).value).toBe("Cracks in the slab");
    expect(d.getRow(2).getCell(col(d, "Structural consultant")).value).toBe("Zia Engineers");
    expect(d.getRow(2).getCell(col(d, "Consultant contact")).value).toBe("0300 0000000");
    expect(d.getRow(2).getCell(col(d, "Consultant assigned on")).value).toBe("2026-12-09 08:00");
    const h = wb.getWorksheet("HOCO review")!;
    // The campus not surveyed is listed too.
    expect([h.getRow(2).getCell(1).value, h.getRow(3).getCell(1).value].sort()).toEqual(["1306", "947"]);
    const zia = h.getRow(2).getCell(1).value === "1306" ? h.getRow(2) : h.getRow(3);
    expect(zia.getCell(col(h, "Source")).value).toBe("Not surveyed");
    expect(zia.getCell(col(h, "HOCO review")).value).toBe("Marked Partially Unsafe by HOCO (MQI App survey pending)");
  });

  it("without the server's summary, still every response under Descriptive", () => {
    const wb = buildAllResponsesWorkbook({ header, rows }, null);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Descriptive"]);
    expect(wb.getWorksheet("Descriptive")!.rowCount).toBe(2);
  });
});
