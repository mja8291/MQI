import type { StalledUpload } from '@mqi/shared';
import { PROP } from './context';
import type { Ctx } from './context';
import { stalledSurveys } from './files';
import { Table } from './system';

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

/**
 * W111 (A3): the daily photo reminder (a time trigger, every morning). Each surveyor whose photos have
 * waited more than a day gets one plain email listing those surveys and what to do; the admin address
 * (ADMIN_EMAIL) gets the whole list. Photos the phone reported it no longer has are not asked for
 * (only the admin list shows them). Returns how many emails went out.
 */
export function sendPhotoReminders(ctx: Ctx): { surveyors: number; admin: boolean } {
  const { surveys, owners } = stalledSurveys(ctx);
  const users = Table.of(ctx.env, 'USERS', 'id');
  const byOwner = new Map<string, StalledUpload[]>();
  for (const s of surveys) {
    if (!s.waiting) continue;
    const owner = owners[s.surveyId] ?? '';
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), s]);
  }
  let sent = 0;
  for (const [ownerId, list] of byOwner) {
    const u = users.get(ownerId);
    if (!u?.email || u.status === 'revoked' || u.status === 'REVOKED') continue;
    const photos = list.reduce((n, s) => n + s.waiting, 0);
    const lines = list.map((s) => `  - ${s.campusName || s.surveyId.slice(0, 8)}: ${s.waiting} of ${s.total} photos (survey of ${day(s.since)})`);
    ctx.env.mail.send(
      u.email,
      `MQI: ${photos} ${photos === 1 ? 'photo is' : 'photos are'} still on your phone`,
      [
        `Dear ${u.name || 'colleague'},`,
        '',
        'The MQI server is still waiting for these photos from your phone:',
        ...lines,
        '',
        'Please, today:',
        '  1. Connect to Wi-Fi.',
        '  2. Open MQI and tap "Send photos now" on Home.',
        '  3. Keep the screen open until it says "All photos sent".',
        '',
        'Do not uninstall MQI or clear its data: these photos are only on your phone.',
        '',
        'TCF MQI (automatic message)',
      ].join('\n'),
    );
    sent++;
  }
  const admin = ctx.env.props.get(PROP.ADMIN_EMAIL);
  if (admin && surveys.length) {
    const rows = surveys.map((s) => `  - ${s.surveyor}: ${s.campusName || s.surveyId.slice(0, 8)}, ${s.waiting} of ${s.total} waiting${s.notOnPhone ? `, ${s.notOnPhone} not on the phone` : ''} (since ${day(s.since)}, last photo ${day(s.lastReceived) || 'never'})`);
    ctx.env.mail.send(admin, `MQI: photos waiting more than a day (${surveys.length} ${surveys.length === 1 ? 'survey' : 'surveys'})`, [`Reminders sent to ${sent} ${sent === 1 ? 'surveyor' : 'surveyors'}.`, '', ...rows, '', 'Manage users → Photos waiting more than a day: Rescue photos asks a phone to send again.'].join('\n'));
  }
  return { surveyors: sent, admin: Boolean(admin && surveys.length) };
}
