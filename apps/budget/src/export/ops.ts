import ExcelJS from 'exceljs';
import { OPS_STATE_LABEL, regionView } from '@mqi/shared';
import type { OpsReviewDetail } from '@mqi/shared';

/**
 * W133: the Operations review list in Excel, for Zonal and Regional staff to send to their teams.
 * Campuses and the number of units only: no costs, rates or budget.
 */

const HEAD: Partial<ExcelJS.Style> = {
  font: { bold: true, color: { argb: 'FFFFFFFF' } },
  fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0E5C4D' } },
  alignment: { vertical: 'middle', wrapText: true },
};

function sheet(wb: ExcelJS.Workbook, name: string, title: string, sub: string, cols: { h: string; w: number }[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4 }] });
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF123D24' } };
  ws.getCell('A2').value = sub;
  ws.getCell('A2').font = { italic: true, color: { argb: 'FF4B5C50' } };
  const r = ws.getRow(4);
  cols.forEach((c, i) => {
    const cell = r.getCell(i + 1);
    cell.value = c.h;
    Object.assign(cell, { style: HEAD });
    ws.getColumn(i + 1).width = c.w;
  });
  r.height = 30;
  return ws;
}

const unsafeText = (u: string) => (u === 'critical' ? 'Critically Unsafe' : u === 'partial' ? 'Partially Unsafe' : '');

export async function opsXlsx(d: OpsReviewDetail, regions: string[]): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MQI R&M Budget';
  const sub = `${d.review.cycleName} · shortlist "${d.review.scenarioName}" · sent ${d.review.sentAt.slice(0, 10)} by ${d.review.sentBy}`;

  const sum = sheet(wb, 'Summary', 'Operations review: units shortlisted', sub, [
    { h: 'Region', w: 22 },
    { h: 'Zone', w: 16 },
    { h: 'Status', w: 34 },
    { h: 'Main Stream (sent)', w: 14 },
    { h: 'Siblings (sent)', w: 14 },
    { h: 'Units (sent)', w: 12 },
    { h: 'Main Stream (now)', w: 14 },
    { h: 'Siblings (now)', w: 14 },
    { h: 'Units (now)', w: 12 },
    { h: 'Swaps', w: 10 },
    { h: 'Note', w: 40 },
  ]);
  const list = sheet(wb, 'Shortlist', 'Shortlist after the swaps', sub, [
    { h: 'Region', w: 20 },
    { h: 'Area', w: 20 },
    { h: 'Campus ID', w: 11 },
    { h: 'Campus', w: 40 },
    { h: 'E-compound', w: 13 },
    { h: 'Role', w: 13 },
    { h: 'Goes with', w: 11 },
    { h: 'Category', w: 26 },
    { h: 'MQI %', w: 9 },
    { h: 'Band', w: 12 },
    { h: 'Unsafe', w: 17 },
    { h: 'Change', w: 14 },
  ]);
  const sw = sheet(wb, 'Swaps', 'Swaps', sub, [
    { h: 'Region', w: 20 },
    { h: 'Out: campus', w: 34 },
    { h: 'Out: siblings', w: 34 },
    { h: 'In: campus', w: 34 },
    { h: 'In: siblings', w: 34 },
    { h: 'Category', w: 24 },
    { h: 'Reason', w: 44 },
    { h: 'By', w: 20 },
    { h: 'On', w: 12 },
  ]);
  const pool = sheet(wb, 'Not shortlisted', 'Other campuses of the region (can be swapped in)', sub, [
    { h: 'Region', w: 20 },
    { h: 'Area', w: 20 },
    { h: 'Campus ID', w: 11 },
    { h: 'Campus', w: 40 },
    { h: 'E-compound', w: 13 },
    { h: 'MQI %', w: 9 },
    { h: 'Band', w: 12 },
    { h: 'Unsafe', w: 17 },
  ]);

  let rs = 5;
  let rl = 5;
  let rw = 5;
  let rp = 5;
  for (const region of regions) {
    const st = d.review.regions.find((r) => r.region === region);
    const v = regionView(d.units, d.swaps, region);
    const swaps = d.swaps.filter((s) => s.region === region);
    sum.getRow(rs++).values = [region, st?.zone ?? '', st ? OPS_STATE_LABEL[st.state] : '', v.sent.mainStream, v.sent.siblings, v.sent.units, v.now.mainStream, v.now.siblings, v.now.units, swaps.length, st?.note ?? ''];
    for (const g of v.groups) {
      for (const u of [g.main, ...g.siblings]) {
        list.getRow(rl++).values = [
          region,
          u.area,
          u.campusId,
          u.name,
          u.eCompoundNo,
          u === g.main ? 'Main Stream' : 'Sibling',
          u === g.main ? '' : g.main.campusId,
          g.main.categoryName,
          u.score ?? 'No survey',
          u.band,
          unsafeText(u.unsafe),
          g.swappedIn ? 'Swapped in' : '',
        ];
      }
    }
    for (const s of swaps) {
      sw.getRow(rw++).values = [region, `${s.outId} ${s.outName}`, s.outSiblings.map((x) => `${x.campusId} ${x.name}`).join('; '), `${s.inId} ${s.inName}`, s.inSiblings.map((x) => `${x.campusId} ${x.name}`).join('; '), s.categoryName, s.reason, s.by, s.at.slice(0, 10)];
    }
    for (const u of v.pool) pool.getRow(rp++).values = [region, u.area, u.campusId, u.name, u.eCompoundNo, u.score ?? 'No survey', u.band, unsafeText(u.unsafe)];
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
