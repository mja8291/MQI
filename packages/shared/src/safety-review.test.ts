import { describe, expect, it, test } from 'vitest';
import { effectiveLevel, parseAssignments, parseConsultants, parseRulings, pendingReview, rulingKind, rulingNote } from './safety-review';
import { joinCampusSurveys } from './budget/source';
import type { CapturedSchool } from './api';

describe('W123 HOCO rulings', () => {
  it('names how a ruling relates to the observation', () => {
    expect(rulingKind({ observed: 'critical', status: 'safe' })).toBe('downgraded');
    expect(rulingNote({ observed: 'critical', status: 'safe' })).toBe('Ruled out by HOCO');
    expect(rulingNote({ observed: 'critical', status: 'partial' })).toBe('Downgraded to Partially Unsafe by HOCO');
    expect(rulingKind({ observed: 'safe', status: 'critical' })).toBe('upgraded');
    expect(rulingKind({ observed: 'critical', status: 'critical' })).toBe('confirmed');
    expect(rulingKind({ observed: 'unsafe', status: 'partial' })).toBe('downgraded');
    expect(rulingKind({ observed: 'none', status: 'critical' })).toBe('added');
  });

  it('counts the ruling over the observation; critical without a ruling waits for review', () => {
    expect(effectiveLevel('critical', { status: 'safe' })).toBeNull();
    expect(effectiveLevel('safe', { status: 'partial' })).toBe('partial');
    expect(effectiveLevel('none', null)).toBeNull();
    expect(effectiveLevel('unsafe')).toBe('unsafe');
    expect(pendingReview('critical')).toBe(true);
    expect(pendingReview('unsafe')).toBe(true);
    expect(pendingReview('partial')).toBe(false);
    expect(pendingReview('critical', { status: 'critical' })).toBe(false);
  });

  it('keeps the latest ruling per campus; a withdrawn row removes it', () => {
    const row = (id: string, ruling: string, at: string) => ({ 'Campus ID': id, Ruling: ruling, 'Ruled At': at, Observed: 'critical', Campus: `C${id}`, Remark: 'r' });
    const r = parseRulings([row('1', 'safe', 'a'), row('1', 'partial', 'b'), row('2', 'critical', 'c'), row('2', 'withdrawn', 'd'), row('3', 'nonsense', 'e')]);
    expect(Object.keys(r)).toEqual(['1']);
    expect(r['1']).toMatchObject({ status: 'partial', at: 'b', observed: 'critical' });
  });

  it('the budget takes the Unsafe tier from the ruling, surveyed or not', () => {
    const master = ['A', 'B', 'C'].map((campusId) => ({ campusId, name: campusId, region: 'R', area: '', cluster: '', eCompoundNo: '', schoolIds: [], schoolType: '', programme: '', builtYear: null, buildDonor: '' }));
    const surveyed = (schoolId: string, unsafeItems?: string[]): CapturedSchool => ({
      schoolId, surveyId: schoolId, name: schoolId, region: 'R', area: '', date: '2026-11-20T10:00:00Z', overall: 70, band: 'Good', major: null, minor: null, criticalItems: {}, ...(unsafeItems ? { unsafeItems } : {}),
    });
    const ruling = (campusId: string, status: 'critical' | 'partial' | 'safe') => ({ campusId, name: campusId, region: 'R', status, observed: 'none' as const, remark: 'r', by: 'v', at: 'x' });
    const { campuses } = joinCampusSurveys(
      master as never,
      [surveyed('A', ['Column']), surveyed('B')],
      { from: '2026-01-01', to: '2026-12-31' },
      { A: ruling('A', 'safe'), C: ruling('C', 'critical') },
    );
    expect(campuses.map((c) => c.unsafe)).toEqual([null, null, 'critical']);
  });
});

describe('W125 Structural Consultants', () => {
  test('the list keeps one per name, ignoring case and spaces, A–Z; a later contact fills a blank one', () => {
    expect(
      parseConsultants([
        { Name: 'Zia  Engineers', Contact: '' },
        { Name: 'Asif Structures', Contact: '0300' },
        { Name: 'zia engineers', Contact: 'zia@x.pk' },
        { Name: '  ', Contact: 'x' },
      ]),
    ).toEqual([
      { name: 'Asif Structures', contact: '0300' },
      { name: 'Zia Engineers', contact: 'zia@x.pk' },
    ]);
  });

  test('the latest assignment per campus is in force; an empty one removes it', () => {
    const a = parseAssignments([
      { 'Campus ID': '947', Consultant: 'Asif Structures', 'Assigned By': 'V', 'Assigned At': '1' },
      { 'Campus ID': '948', Consultant: 'Zia Engineers' },
      { 'Campus ID': '947', Consultant: 'Zia Engineers', 'Assigned At': '2' },
      { 'Campus ID': '948', Consultant: '' },
    ]);
    expect(Object.keys(a)).toEqual(['947']);
    expect(a['947']).toMatchObject({ consultant: 'Zia Engineers', at: '2' });
  });

  test('a ruling carries the consultant assigned at the time', () => {
    const r = parseRulings([{ 'Campus ID': '947', Ruling: 'safe', Observed: 'critical', Consultant: 'Asif Structures' }]);
    expect(r['947']?.consultant).toBe('Asif Structures');
  });
});
