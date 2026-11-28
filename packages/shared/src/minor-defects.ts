import { latestSurveys } from './export/campus-summary';
import { buildReportModel, reportSourceFromFound } from './report/model';
import type { SheetRow } from './read-models';
import { RUBRIC_GROUPS } from './rubric/items';
import { SITE_PHOTO_RAIN_SPOUTS, SITE_PHOTO_ROOF_CLEAN } from './types';
import type { School } from './types';

/** W109: "Korangi, Karachi": town and city, the same name once. */
function locationOf(s: School | undefined): string {
  if (!s) return '';
  const parts = [s.town, s.city].map((x) => (x ?? '').trim()).filter(Boolean);
  return [...new Set(parts.map((p) => p.toLowerCase()))].map((k) => parts.find((p) => p.toLowerCase() === k)!).join(', ');
}

/**
 * W107 (2026-11-28): the public Minor defects page for Operations staff. For each campus's latest
 * actual survey (training surveys left out, as on the dashboard): the minor (*) items rated Poor or
 * Very Poor at each location, a roof not clean or rain spouts not clear (the Review page's upkeep
 * questions), and only the photos taken on those defects. Built with the PDF report's own rules
 * (buildReportModel), so the page and the report always agree. No staff names are included: the
 * page needs no sign-in.
 */

export interface MinorDefect {
  /** "Classroom 1 (Ground)", "Roof 1", "Roof · upkeep". */
  place: string;
  item: string;
  rating: string;
  level: 'poor' | 'veryPoor';
}

export interface MinorDefectPhoto {
  /** Attachment id, read through public.photo. */
  id: string;
  /** W110: a minor (*) item in the Safety group (shown right after the roof upkeep photos). */
  safety?: boolean;
  place: string;
  item: string;
  rating: string;
  /** The surveyor's note on this item, when there is one. */
  note?: string;
}

export interface MinorDefectCampus {
  campusId: string;
  campus: string;
  region: string;
  area: string;
  /** W109: town and city from the school list ("" when unknown). */
  location: string;
  surveyId: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Minor (school-maintained) items score, 0–100. */
  minorScore: number | null;
  defects: MinorDefect[];
  photos: MinorDefectPhoto[];
}

export interface MinorDefectsResult {
  generatedAt: string;
  campuses: MinorDefectCampus[];
}

export interface MinorPhotoFile {
  attachmentId: string;
  surveyId: string;
  itemName: string;
  locationName: string;
}

export interface MinorNote {
  surveyId: string;
  itemName: string;
  locationName: string;
  note: string;
}

const UPKEEP_PLACE = 'Roof · upkeep (Review page)';

/**
 * W110 (2026-11-29): the roof upkeep answers, named as the Operations team says them and shown first
 * (rain spouts, then roof) in a campus's defects and photos. Both read as Poor, as in the report.
 */
const UPKEEP: Record<string, { label: string; rank: number }> = {
  [SITE_PHOTO_RAIN_SPOUTS]: { label: 'Rain spouts unclear (blocked)', rank: 0 },
  [SITE_PHOTO_ROOF_CLEAN]: { label: 'Roof unclean (dirt/vegetation)', rank: 1 },
};
const UPKEEP_RANK = new Map(Object.values(UPKEEP).map((u) => [u.label, u.rank]));
/** 0 and 1 for the upkeep answers, 2 for everything else (a stable sort keeps the report's order). */
export const upkeepRank = (item: string): number => UPKEEP_RANK.get(item) ?? 2;
/** "Ground · Classroom — Class 3 A" → "Class 3 A (Ground)"; External and Roof places by name alone, as in photo captions. */
function placeOf(label: string): string {
  const m = /^(.*?) · .*? — (.*)$/.exec(label);
  if (!m) return label;
  const [, floor, name] = m;
  return floor === 'External' || floor === 'Roof' ? name! : `${name} (${floor})`;
}

const MINOR_ITEMS = new Set(RUBRIC_GROUPS.filter((g) => g.principalMaintained).map((g) => g.name));
/** W110: minor (*) items in the Safety group (Access to roof, Distribution Board …): the "unsafe" ones. */
const MINOR_SAFETY = new Set(RUBRIC_GROUPS.filter((g) => g.principalMaintained && g.category === 'Safety').map((g) => g.name));

/** W110: photo order: upkeep (0, 1), minor Safety items (2), Very Poor (3), Poor (4); the report's order within. */
function photoRank(p: { item: string; rating: string; safety?: boolean }): number {
  const u = upkeepRank(p.item);
  if (u < 2) return u;
  if (p.safety) return 2;
  return /very poor|none|unsafe/i.test(p.rating) ? 3 : 4;
}

/** Campuses with at least one minor defect, most defects first. */
export function minorDefects(rows: readonly SheetRow[], files: readonly MinorPhotoFile[], notes: readonly MinorNote[] = [], schools: readonly School[] = []): MinorDefectCampus[] {
  const schoolById = new Map(schools.map((sc) => [sc.schoolId, sc]));
  const filesBySurvey = new Map<string, MinorPhotoFile[]>();
  for (const f of files) filesBySurvey.set(f.surveyId, [...(filesBySurvey.get(f.surveyId) ?? []), f]);
  const notesBySurvey = new Map<string, MinorNote[]>();
  for (const n of notes) if (n.note.trim()) notesBySurvey.set(n.surveyId, [...(notesBySurvey.get(n.surveyId) ?? []), n]);

  const out: MinorDefectCampus[] = [];
  for (const { found } of latestSurveys(rows)) {
    const model = buildReportModel(
      reportSourceFromFound({
        ...found,
        photos: (filesBySurvey.get(found.surveyId) ?? []).map((f) => ({ attachmentId: f.attachmentId, itemName: f.itemName, locationName: f.locationName })),
        notes: (notesBySurvey.get(found.surveyId) ?? []).map((n) => ({ itemName: n.itemName, locationName: n.locationName, note: n.note.trim() })),
      }),
    );
    const defects: MinorDefect[] = model.minor.byLocation
      .flatMap((l) =>
        l.items
          .filter((it) => it.level === 'poor' || it.level === 'veryPoor')
          .map((it) => {
            const upkeep = l.label === UPKEEP_PLACE ? UPKEEP[it.label] : undefined;
            return upkeep
              ? { place: 'Roof', item: upkeep.label, rating: 'Poor', level: 'poor' as const }
              : { place: placeOf(l.label), item: it.label, rating: it.rating, level: it.level as MinorDefect['level'] };
          }),
      )
      .sort((a, b) => upkeepRank(a.item) - upkeepRank(b.item));
    if (!defects.length) continue;
    // Photos of minor (*) items (some, like Access to roof, sit in the report's Safety group) and of
    // the roof upkeep answers, Poor and Very Poor only (severity 0–2; upkeep photos are 2).
    const photos: MinorDefectPhoto[] = model.photos
      .filter((p) => (p.section === 'Minor' || MINOR_ITEMS.has(p.itemName)) && p.severity <= 2)
      .map((p) => {
        const upkeep = UPKEEP[p.itemName];
        return {
          id: p.id,
          safety: MINOR_SAFETY.has(p.itemName),
          place: upkeep ? 'Roof' : p.captionParts.place,
          item: upkeep ? upkeep.label : p.captionParts.item,
          rating: upkeep ? 'Poor' : p.captionParts.rating,
          ...(p.captionParts.note ? { note: p.captionParts.note } : {}),
        };
      })
      // W110: rain spouts unclear, roof unclean, then minor Safety (unsafe) items, then Very Poor, then Poor.
      .sort((a, b) => photoRank(a) - photoRank(b));
    out.push({
      campusId: found.schoolId ?? '',
      campus: found.campusName,
      region: found.region,
      area: found.area,
      location: locationOf(schoolById.get(found.schoolId ?? '')),
      surveyId: found.surveyId,
      date: found.submittedAt.slice(0, 10),
      minorScore: model.minor.minor.score,
      defects,
      photos,
    });
  }
  return out.sort((a, b) => b.defects.length - a.defects.length || a.campus.localeCompare(b.campus));
}
