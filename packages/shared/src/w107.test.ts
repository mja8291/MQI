import { describe, expect, it } from 'vitest';
import { minorDefects } from './minor-defects';
import { FIXTURE_ROWS, FIXTURE_SURVEY_ID } from './report/fixture-01a1911f';
import { SITE_PHOTO_RAIN_SPOUTS, SITE_PHOTO_ROOF_CLEAN } from './types';

/** W107 (2026-11-28): the public Minor defects page. */
describe('W107 minor defects', () => {
  const files = [
    { attachmentId: 'roof', surveyId: FIXTURE_SURVEY_ID, itemName: SITE_PHOTO_ROOF_CLEAN, locationName: '' },
    { attachmentId: 'furniture', surveyId: FIXTURE_SURVEY_ID, itemName: 'Furniture Condition', locationName: 'KG A' },
    { attachmentId: 'soundness', surveyId: FIXTURE_SURVEY_ID, itemName: 'Concrete/Plaster Soundness', locationName: 'Exterior Facade 1' },
  ];
  const notes = [{ surveyId: FIXTURE_SURVEY_ID, itemName: SITE_PHOTO_ROOF_CLEAN, locationName: '', note: 'Leaves on the slab' }];

  it('lists the roof upkeep defect, with only its photo and note, and no staff names', () => {
    const [c, ...rest] = minorDefects(FIXTURE_ROWS, files, notes);
    expect(rest).toHaveLength(0);
    expect(c!.campus).toBe('Shirin Sultan Dossa Campus XVI');
    expect(c!.region).toBe('South');
    expect(c!.area).toBe('Kolachi');
    expect(c!.date).toBe('2026-10-31');
    expect(c!.defects).toEqual([{ place: 'Roof', item: 'Roof unclean (dirt/vegetation)', rating: 'Poor', level: 'poor' }]);
    // Safety and OK-rated photos are never served on the public page.
    expect(c!.photos.map((p) => p.id)).toEqual(['roof']);
    expect(c!.photos[0]!.note).toBe('Leaves on the slab');
    expect(JSON.stringify(c)).not.toContain('Engineer A');
  });

  it('Poor and Very Poor minor items count; OK ones and training surveys do not; campuses without defects are left out', () => {
    const poor = FIXTURE_ROWS.map((r) => (r['Location Name'] === 'KG A' ? { ...r, 'Furniture Condition': 'Very Poor' } : r));
    const [c] = minorDefects(poor, files);
    expect(c!.defects.map((d) => `${d.place} · ${d.item} · ${d.level}`)).toContain('KG A (Ground) · Furniture Condition · veryPoor');
    expect(c!.photos.map((p) => p.id).sort()).toEqual(['furniture', 'roof']);

    const clean = FIXTURE_ROWS.map((r) => ({ ...r, 'Roof Clean of Dirt and Vegetation': 'Yes' }));
    expect(minorDefects(clean, files)).toHaveLength(0);

    const training = FIXTURE_ROWS.map((r) => ({ ...r, 'Survey Purpose': 'Checking/Training' }));
    expect(minorDefects(training, files)).toHaveLength(0);
  });
});

describe('W109 campus location', () => {
  it('town and city from the school list, the same name once', () => {
    const schools = [{ schoolId: '289', name: 'Shirin Sultan Dossa Campus XVI', region: 'South', area: 'Kolachi', town: 'Karachi', city: 'Karachi' }];
    const [c] = minorDefects(FIXTURE_ROWS, [], [], schools);
    expect(c!.location).toBe('Karachi');
    const [d] = minorDefects(FIXTURE_ROWS, [], [], [{ ...schools[0]!, town: 'Lyari' }]);
    expect(d!.location).toBe('Lyari, Karachi');
    expect(minorDefects(FIXTURE_ROWS, [])[0]!.location).toBe('');
  });
});

describe('W110 order: rain spouts, roof, minor safety items, Very Poor, Poor', () => {
  it('defects and photos put the roof upkeep first, then minor safety photos', () => {
    const rows = FIXTURE_ROWS.map((r) => ({
      ...r,
      'Rain Spouts Clear': 'No',
      ...(r['Location Name'] === 'KG A' ? { 'Furniture Condition': 'Very Poor', 'Green board/Softboard/Cabinet': 'Poor' } : {}),
      ...(r['Location Name'] === 'Roof 1' ? { 'Access to roof area /tanks': 'Very Poor' } : {}),
    }));
    const files = [
      { attachmentId: 'board', surveyId: FIXTURE_SURVEY_ID, itemName: 'Green board/Softboard/Cabinet', locationName: 'KG A' },
      { attachmentId: 'furniture', surveyId: FIXTURE_SURVEY_ID, itemName: 'Furniture Condition', locationName: 'KG A' },
      { attachmentId: 'access', surveyId: FIXTURE_SURVEY_ID, itemName: 'Access to roof area /tanks', locationName: 'Roof 1' },
      { attachmentId: 'roof', surveyId: FIXTURE_SURVEY_ID, itemName: SITE_PHOTO_ROOF_CLEAN, locationName: '' },
      { attachmentId: 'spouts', surveyId: FIXTURE_SURVEY_ID, itemName: SITE_PHOTO_RAIN_SPOUTS, locationName: '' },
    ];
    const [c] = minorDefects(rows, files);
    expect(c!.defects.slice(0, 2).map((d) => d.item)).toEqual(['Rain spouts unclear (blocked)', 'Roof unclean (dirt/vegetation)']);
    expect(c!.photos.map((p) => p.id)).toEqual(['spouts', 'roof', 'access', 'furniture', 'board']);
    expect(c!.photos[0]).toMatchObject({ place: 'Roof', item: 'Rain spouts unclear (blocked)', rating: 'Poor' });
  });
});
