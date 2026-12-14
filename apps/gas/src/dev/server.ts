/**
 * Local dev API: the real server core on the in-memory fake, on http://localhost:8787/api.
 * Seeded with the v1 response headers and dev logins (see DEV_USERS). Used by `npm run dev`
 * and by the Playwright suite. State lives in memory and resets on restart.
 */
import { createServer } from 'node:http';
import { API_VERSION, ATTACHMENTS_HEADER, CAMPUS_ADDITIONS_HEADER, CAMPUS_ADDITIONS_TAB, PLAN_HEADER, PLAN_TAB, RM_PLAN_HEADER, RM_PLAN_TAB, RESPONSES_HEADER, RESPONSES_TAB } from '@mqi/shared';
import { createMemoryEnv } from '../adapters/memory';
import type { MemoryEnv } from '../adapters/memory';
import { ensureAdmin, hashPassword } from '../core/auth';
import { Ctx } from '../core/context';
import { handleRequest } from '../core/router';
import { setupCore } from '../core/setup';
import { Table } from '../core/system';
import { bytesToHex } from '@mqi/shared';

export const DEV_PASSWORD = 'mqi-dev-pass-1';
export const DEV_USERS = [
  { email: 'admin@tcf.test', name: 'Dev Admin', role: 'ADMIN' },
  { email: 'surveyor@tcf.test', name: 'Dev Surveyor', role: 'SURVEYOR' },
  { email: 'reviewer@tcf.test', name: 'Dev Reviewer', role: 'REVIEWER' },
  // R&M Budget site (Build 1).
  { email: 'costs@tcf.test', name: 'Dev Cost Manager', role: 'COST_MANAGER' },
  // W123: HOCO rulings on Unsafe status.
  { email: 'verifier@tcf.test', name: 'Dev Verifier', role: 'VERIFIER' },
  // W133: the Operations review: one region (South West) and its zone (Southern).
  { email: 'regional@tcf.test', name: 'Dev Regional', role: 'REGIONAL_OPS', scope: 'South West' },
  { email: 'zonal@tcf.test', name: 'Dev Zonal', role: 'ZONAL_OPS', scope: 'Southern' },
] as const;

/** R&M Budget: a small SMS 2026 tab (one row per school unit), matching the sample school list. */
export const SAMPLE_SMS: string[][] = [
  ['School ID', 'Campus Name', 'Campus Name with ID', 'Assessment Year', 'Campus ID', 'Unit ID', 'eCompoundNo', 'Build Donor new', 'School Type', 'Programme', 'Region', 'Area', 'Cluster', 'Location', 'Built Year', 'Build Donor'],
  ['1001', 'OGS Trust Campus', '', '2026', '947', '5001', 'S/1/10', '', 'PR', 'Flagship', 'South West', 'Gadap West I', 'Gadap', '', '2001', 'Donor A'],
  ['1002', 'OGS Trust Campus', '', '2026', '947', '5002', 'S/1/10', '', 'SC', 'Flagship', 'South West', 'Gadap West I', 'Gadap', '', '2001', 'Donor A'],
  ['1003', 'OGS Trust Campus II', '', '2026', '948', '5003', 'S/1/10', '', 'PR', 'Flagship', 'South West', 'Gadap West I', 'Gadap', '', '2005', 'Donor B'],
  ['1004', 'Zia & Faiza Bhutta Family Foundation Campus', '', '2026', '1306', '5004', '', '', 'PR', 'Flagship', 'North', 'Sheikhupura', '', '', '2010', 'Donor C'],
  ['1005', 'Alfalah Campus', '', '2026', '499', '5005', 'LS/1/05', '', 'PR', 'Flagship', 'Lower Sindh', 'Hyderabad 1', '', '', '1999', 'Donor D'],
  ['1006', 'Fazalillahi Campus-I', '', '2026', '107', '5006', 'SW/6/99', '', 'PR', 'Flagship', 'South West', 'Baldia Town 2', '', '', '1998', 'Donor E'],
];

export function seedDevEnv(env: MemoryEnv): void {
  // v1's tabs exist before v2 ever runs; Source App is added by v2 itself.
  env.responses.createTab(RESPONSES_TAB, RESPONSES_HEADER.filter((h) => h !== 'Source App'));
  env.responses.createTab('MQI Survey Attachments', [...ATTACHMENTS_HEADER]);
  // W64: one campus in the R&M Plan 2026-27.
  env.responses.createTab(RM_PLAN_TAB, [...RM_PLAN_HEADER]);
  env.responses.appendRaw(RM_PLAN_TAB, [["948", "OGS Trust Campus II", "S/1/10", "South West"]]);
  // W73: one other name and one added campus, for the e2e tests.
  env.responses.createTab(CAMPUS_ADDITIONS_TAB, [...CAMPUS_ADDITIONS_HEADER]);
  env.responses.appendRaw(CAMPUS_ADDITIONS_TAB, [
    ["Other name", "947", "", "Orangi Gadap Seaside Campus", "", "", "", "", "test"],
    ["Add", "9901", "GGPS Test Added", "", "South West", "Gadap West I", "S/1/10", "99011", "test"],
  ]);
  // W63: a small Campus Survey Plan, one campus per category (the live tab holds the R&M master sheet).
  env.responses.createTab(PLAN_TAB, [...PLAN_HEADER]);
  env.responses.appendRaw(PLAN_TAB, [
    ["947", "S/1/10", "OGS Trust Campus", "South West", "Survey with App", ""],
    ["948", "S/1/10", "OGS Trust Campus II", "South West", "Survey with App", ""],
    ["107", "SW/6/99", "Fazalillahi Campus-I", "South West", "Done without App", "Unsafe"],
    ["1306", "N/9/09", "Zia & Faiza Bhutta Family Foundation Campus", "North", "Done without App", "Safe"],
    ["499", "LS/1/05", "Alfalah Campus", "Lower Sindh", "Last 5 Year Exemption", ""],
    ["5001", "GPC/1/24", "GGPS Sample", "GP Central Punjab", "PSSP/PSRP Deduction", ""],
    ["5002", "N/77/20", "Campus Not In The App List", "North", "Survey with App", ""],
  ]);
  // R&M Budget: the campus master tab.
  env.responses.createTab('SMS 2026', SAMPLE_SMS[0]!);
  env.responses.appendRaw('SMS 2026', SAMPLE_SMS.slice(1));
  env.props.set('PBKDF2_ITERATIONS', '1000');
  setupCore(env);
  const ctx = new Ctx(env, 'seed', 'seed');
  for (const u of DEV_USERS) {
    const { userId } = ensureAdmin(env, ctx, u.email, u.name);
    const salt = env.crypto.randomBytes(16);
    Table.of(env, 'CREDENTIALS', 'userId').update(userId, {
      hash: hashPassword(env, DEV_PASSWORD, salt, 1000),
      salt: bytesToHex(salt),
      iterations: '1000',
      mustChange: 'FALSE',
    });
    Table.of(env, 'USERS', 'id').update(userId, { role: u.role, ...('scope' in u ? { scope: u.scope } : {}) });
  }
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('dev/server.ts');
/** Test-only network faults (see POST /__dev/faults). */
const faults: { fail: number; dropAfterWrite: number; delayMs: number; actions: string[] | null } = { fail: 0, dropAfterWrite: 0, delayMs: 0, actions: null };

if (isMain) {
  const env = createMemoryEnv({ now: Date.now() });
  env.now = () => Date.now();
  seedDevEnv(env);
  const PORT = Number(process.env.PORT ?? 8787);
  createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end(JSON.stringify({ ok: true, apiVersion: API_VERSION }));
    }
    // Test hooks (dev only): inspect the fake sheet, simulate network faults.
    if (req.url === '/__dev/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end(
        JSON.stringify({
          responses: env.responses.objects(RESPONSES_TAB),
          attachments: env.responses.objects('MQI Survey Attachments'),
          files: env.drive.files.size,
          appendCalls: env.responses.appendCalls,
        }),
      );
    }
    // POST /__dev/faults {fail?, dropAfterWrite?, delayMs?, actions?}: the next `fail` API calls
    // never reach the server (connection dropped); the next `dropAfterWrite` are processed and
    // their answer is lost; every call waits delayMs. `actions` limits faults to those actions.
    if (req.url === '/__dev/faults' && req.method === 'POST') {
      let b = '';
      req.on('data', (c: Buffer) => (b += c.toString('utf8')));
      req.on('end', () => {
        Object.assign(faults, { fail: 0, dropAfterWrite: 0, delayMs: 0, actions: null }, JSON.parse(b || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(faults));
      });
      return;
    }
    if (req.url !== '/api' || req.method !== 'POST') return void res.writeHead(404).end();
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const action = (() => {
        try {
          return String((JSON.parse(body) as { action?: string }).action ?? '');
        } catch {
          return '';
        }
      })();
      const targeted = !faults.actions || faults.actions.includes(action);
      setTimeout(() => {
        if (targeted && faults.fail > 0) {
          faults.fail--;
          return void res.destroy();
        }
        const out = handleRequest(env, body);
        if (targeted && faults.dropAfterWrite > 0) {
          faults.dropAfterWrite--;
          return void res.destroy();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      }, faults.delayMs);
    });
  }).listen(PORT, () => {
    console.log(`MQI dev API on http://localhost:${PORT}/api`);
    console.log(`Dev logins (password ${DEV_PASSWORD}): ${DEV_USERS.map((u) => u.email).join(', ')}`);
  });
}
