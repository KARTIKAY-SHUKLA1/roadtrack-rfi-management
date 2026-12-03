/* eslint-disable no-console */
/* global document */
// Recorded end-to-end demo in a real browser (Chromium): the homepage, the
// panel scenario (P1-P4), Variant B revocation, the at-risk cascade, rework
// and risk resolution, reporting and audit. Writes a .webm video and
// evidence.json with what the screens actually showed.
// Usage: [ROADTRACK_DEMO_PASSWORD=...] node demo.mjs <outDir> [base]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
const BASE = process.argv[3] ?? 'http://localhost:4173';
const PASSWORD = process.env.ROADTRACK_DEMO_PASSWORD ?? 'roadtrack-dev-only';
const VIEW = { width: 1280, height: 800 };
fs.mkdirSync(out, { recursive: true });
const evidence = {};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: VIEW,
  timezoneId: 'Asia/Kolkata',
  recordVideo: { dir: out, size: VIEW },
});
const page = await ctx.newPage();

async function say(text, ms = 4000, p = page) {
  await p.evaluate((t) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      el.setAttribute('aria-hidden', 'true');
      Object.assign(el.style, {
        position: 'fixed',
        left: '50%',
        bottom: '18px',
        transform: 'translateX(-50%)',
        zIndex: 99999,
        maxWidth: '1100px',
        padding: '10px 18px',
        borderRadius: '10px',
        background: 'rgba(15,23,42,0.92)',
        color: '#fff',
        font: '600 17px/1.4 system-ui, sans-serif',
        boxShadow: '0 6px 24px rgba(0,0,0,.25)',
        textAlign: 'center',
        pointerEvents: 'none',
      });
      document.body.appendChild(el);
    }
    el.textContent = t;
  }, text);
  await pause(ms * 1.2);
}

async function login(email, p = page) {
  await p.goto(`${BASE}/login`);
  await p.getByLabel('Email').pressSequentially(email, { delay: 60 });
  await p.getByLabel('Password').fill(PASSWORD);
  await p.getByRole('button', { name: /sign in/i }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.waitForLoadState('networkidle');
}

async function logout() {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/login'));
}

async function selectByText(label, text) {
  const select = page.getByRole('combobox', { name: new RegExp('^' + label) });
  const value = await select.evaluate(
    (el, t) => [...el.options].find((o) => o.textContent.includes(t))?.value,
    text,
  );
  await select.selectOption(value);
}

const action = (name) => page.getByRole('button', { name, exact: true });

/** An inspection slot tomorrow (IST), as the datetime-local input expects. */
function tomorrowAt(hhmm) {
  const d = new Date(Date.now() + 24 * 3600 * 1000 + 5.5 * 3600 * 1000);
  return `${d.toISOString().slice(0, 10)}T${hhmm}`;
}

/** GET an API path as the signed-in user; retries a dropped connection (hosted proxies). */
async function apiGet(apiPath, p = page) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await (await p.request.get(`${BASE}/api/v1${apiPath}`)).json();
    } catch (err) {
      if (attempt >= 3) throw err;
      await pause(2000);
    }
  }
}

async function rfisOf(packageId, p = page) {
  return (await apiGet(`/rfis?packageId=${packageId}`, p)).rfis;
}

async function scheduleAndInspect(notes, hhmm) {
  await action('Schedule inspection').click();
  await page.getByLabel('Inspection date and time (IST)').fill(tomorrowAt(hhmm));
  await action('Schedule').click();
  await action('Record inspection').waitFor();
  await action('Record inspection').click();
  await page.getByLabel('Inspection notes').fill(notes);
  await action('Save inspection').click();
}

try {
  // ---------- 1. homepage: product and problem
  await page.goto(BASE);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await say(
    'RoadTrack: the RFI workflow of a road project, where approved RFIs are the only source of progress',
    4500,
  );
  await page.getByRole('heading', { name: /built bottom to top/i }).scrollIntoViewIfNeeded();
  await say(
    'Six layers, bottom to top. A layer starts on a stretch only once the layer below is approved over all of it',
    5000,
  );
  await page.getByRole('heading', { name: /progress drops to match/i }).scrollIntoViewIfNeeded();
  await say(
    'Variant B: a failed lab test revokes an approval and puts every layer above at risk',
    4000,
  );
  await page.getByRole('heading', { name: /try every role/i }).scrollIntoViewIfNeeded();
  await say('Every role has a demo account. The contractor signs in first', 3000);

  // ---------- 2. contractor: P2 refusal names the missing stretch
  await page.getByRole('link', { name: /sign in as arjun/i }).click();
  await page.getByLabel('Password').waitFor();
  await pause(800);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/rfis'));
  await page.goto(`${BASE}/rfis/new`);
  await say(
    'Panel scenario, PKG-1: GSB is approved on 10+000-10+500 and 10+700-11+000. Raise WMM for 10+000 to 11+000',
    4000,
  );
  await selectByText('Package', 'PKG-1');
  await selectByText('Layer', 'WMM');
  await page.getByLabel(/^From/).fill('10+000');
  await page.getByLabel(/^To/).fill('11+000');
  await page.getByLabel('Description').fill('WMM 10 km to 11 km');
  await page.getByRole('button', { name: 'Save & submit' }).click();
  const refusal = page.getByRole('alert').filter({ hasText: 'not approved' });
  await refusal.waitFor();
  evidence.P2_refusal = (await refusal.innerText()).replace(/\s+/g, ' ');
  await say(
    'Refused by the server, naming the missing stretch: GSB not approved on 10+500 to 10+700',
    5000,
  );

  await page
    .getByRole('link', { name: /PKG-1\/WMM/ })
    .first()
    .click();
  await page.getByRole('link', { name: 'Edit draft' }).click();
  await page.getByLabel(/^To/).fill('10+500');
  await say('The draft was kept. Narrow it to 10+000-10+500 and submit', 3000);
  await page.getByRole('button', { name: 'Save & submit' }).click();
  await page.getByText('Submitted', { exact: true }).first().waitFor();
  const rfiUrl = page.url().replace(/\/edit$/, '');
  await pause(1200);
  await logout();

  // ---------- 3. engineer: schedule, inspect, approve part
  await login('engineer1@roadtrack.local');
  await page.goto(rfiUrl);
  await say(
    'The engineer schedules the inspection, records it, then approves only 10+000 to 10+300',
    3500,
  );
  await scheduleAndInspect(
    'Compaction and level checked; 10+300 to 10+500 is under-compacted.',
    '10:30',
  );
  await action('Approve part').waitFor();
  await action('Approve part').click();
  await page.getByLabel('Approve from').fill('10+000');
  await page.getByLabel('Approve to').fill('10+300');
  await page
    .getByLabel('Reason for the part not approved')
    .fill('Under-compacted between 10+300 and 10+500');
  await pause(1200);
  await action('Approve this part').click();
  await page.getByText('Partly approved', { exact: true }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await say(
    'Partly approved: the RFI is split, and the rejected 10+300-10+500 becomes revision /R1 for the contractor',
    5000,
  );
  await page.mouse.wheel(0, 450);
  await pause(1800);
  await logout();

  // ---------- 4. certified progress
  await login('pm@roadtrack.local');
  await page.goto(`${BASE}/dashboard?packageId=1`);
  const wmmCard = page.getByTestId('km-card-WMM');
  await wmmCard.waitFor();
  evidence.P3_wmm_card = (await wmmCard.innerText()).replace(/\s+/g, ' ');
  await wmmCard.scrollIntoViewIfNeeded();
  await say(
    'Project manager: WMM km done on PKG-1 is 0.3 km, worked out from approvals only',
    4500,
  );
  await logout();

  // ---------- 5. P4: two engineers approve one RFI at the same moment
  await login('engineer1@roadtrack.local');
  const emb = (await rfisOf(1)).find(
    (r) => r.layer.code === 'EMBANKMENT' && r.status === 'SUBMITTED',
  );
  await page.goto(`${BASE}/rfis/${emb.id}`);
  await say(
    `Two engineers, one RFI (${emb.number}): it is inspected, then both approve at once`,
    3000,
  );
  await scheduleAndInspect('Levels and density within tolerance.', '11:00');
  await action('Approve').waitFor();
  const ctx2 = await browser.newContext({ viewport: VIEW, timezoneId: 'Asia/Kolkata' });
  const page2 = await ctx2.newPage();
  await login('engineer2@roadtrack.local', page2);
  await page2.goto(`${BASE}/rfis/${emb.id}`);
  await page2.getByRole('button', { name: 'Approve', exact: true }).waitFor();
  await action('Approve').click();
  await page2.getByRole('button', { name: 'Approve', exact: true }).click();
  await Promise.all([
    action('Confirm approval').click(),
    page2.getByRole('button', { name: 'Confirm approval' }).click(),
  ]);
  await page.waitForLoadState('networkidle');
  await page2.waitForLoadState('networkidle');
  await pause(1500);
  const msg = async (p) =>
    (await p.getByRole('alert').allInnerTexts()).join(' | ').replace(/\s+/g, ' ') || '(no alert)';
  evidence.P4_browser1 = await msg(page);
  evidence.P4_browser2 = await msg(page2);
  await page2.screenshot({ path: path.join(out, 'p4-browser2.png') });
  await page.screenshot({ path: path.join(out, 'p4-browser1.png') });
  const winnerHere = !/someone else|first/i.test(evidence.P4_browser1);
  await say(
    winnerHere
      ? 'Exactly one approval succeeds. The other engineer is told who acted first; nothing is approved twice'
      : 'The other engineer won. This one is told who acted first and sees the refreshed RFI; nothing is approved twice',
    5000,
  );
  await ctx2.close();
  await logout();

  // ---------- 6. Variant B: revoke after a failed lab test
  await login('engineer3@roadtrack.local');
  const sub = (await rfisOf(2)).find((r) => r.layer.code === 'SUBGRADE' && r.status === 'APPROVED');
  await page.goto(`${BASE}/rfis/${sub.id}`);
  await say(
    'Variant B, PKG-2: a lab test fails on approved Subgrade at 5+700. The engineer revokes 5+600-5+800',
    4000,
  );
  await action('Revoke approval').click();
  await page.getByLabel('Revoke from').fill('5+600');
  await page.getByLabel('Revoke to').fill('5+800');
  await page.getByLabel('Lab test reference').fill('LAB/PKG-2/SG/0231');
  await page.getByLabel('Reason').fill('Field density 93 % against 97 % required at 5+700');
  await page.getByRole('button', { name: /preview impact/i }).click();
  const impact = page.getByRole('region', { name: 'Revocation impact' });
  await impact.waitFor();
  evidence.VB_preview = (await impact.innerText()).replace(/\s+/g, ' ').slice(0, 600);
  await impact.scrollIntoViewIfNeeded();
  await say(
    'Impact preview before anything is written: the approvals above go at risk and km done drops on each layer',
    6000,
  );
  await action('Confirm revocation').click();
  await page.getByText('Partly approved', { exact: true }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await say(
    'Revoked: Subgrade is partly approved, and a rework draft went to the contractor',
    3500,
  );
  await page.goto(`${BASE}/risk-flags?packageId=2`);
  await page.getByRole('button', { name: /^Clear flag on GSB 5\+600/ }).waitFor();
  await say('AT_RISK cascade: every upper-layer approval on 5+600-5+800 is flagged at risk', 4500);
  await logout();

  // ---------- 7. progress recalculated
  await login('pm@roadtrack.local');
  await page.goto(`${BASE}/dashboard?packageId=2`);
  await page.getByTestId('km-card-GSB').waitFor();
  evidence.VB_dashboard = (await page.getByTestId('km-card-GSB').innerText()).replace(/\s+/g, ' ');
  await say('Progress drops to match: at-risk approvals no longer count as km done', 4500);
  await page.goto(
    `${BASE}/strip?packageId=2&from=${encodeURIComponent('4+000')}&to=${encodeURIComponent('8+500')}`,
  );
  await say(
    'Strip view: the revoked stretch in dark red, the at-risk layers above it hatched',
    4500,
  );
  await logout();

  // ---------- 8. rework: the contractor resubmits, the engineer re-approves
  await login('contractor.beta@roadtrack.local');
  const rework = (await rfisOf(2)).find(
    (r) => r.layer.code === 'SUBGRADE' && r.status === 'DRAFT' && r.chainage.from === '5+600',
  );
  evidence.VB_rework = rework?.number;
  await page.goto(`${BASE}/rfis/${rework.id}`);
  await say(`Rework: the contractor redoes the stretch and submits ${rework.number}`, 3500);
  await action('Submit for inspection').click();
  await action('Submit').click();
  await page.getByText('Submitted', { exact: true }).first().waitFor();
  await pause(1000);
  await logout();
  await login('engineer3@roadtrack.local');
  await page.goto(`${BASE}/rfis/${rework.id}`);
  await scheduleAndInspect('Re-compacted; field density 98 % at 5+700.', '12:00');
  await action('Approve').waitFor();
  await action('Approve').click();
  await action('Confirm approval').click();
  await page.getByText('Approved', { exact: true }).first().waitFor();
  await say('The new lab result passes: the rework is approved', 3000);

  // ---------- 9. risk resolution, bottom up
  await page.goto(`${BASE}/risk-flags?packageId=2`);
  for (const layer of ['GSB', 'WMM', 'DBM', 'BC']) {
    const clear = page.getByRole('button', { name: new RegExp(`^Clear flag on ${layer} 5\\+600`) });
    await clear.click();
    await page
      .getByLabel('Note')
      .fill(`Subgrade re-approved (${rework.number}); ${layer} verified.`);
    if (layer === 'GSB')
      await say('With Subgrade re-approved, each flag can be cleared, bottom up', 3500);
    await page.getByRole('button', { name: 'Clear flag', exact: true }).click();
    await clear.waitFor({ state: 'detached' });
  }
  evidence.VB_open_flags_after = (await apiGet('/risk-flags?packageId=2&open=true')).flags.length;
  await say('Risk resolved: the flags are closed with a note, and the approvals count again', 3500);
  await logout();

  // ---------- 10. reporting and audit
  await login('pm@roadtrack.local');
  await page.goto(`${BASE}/dashboard?packageId=2`);
  await page.getByTestId('km-card-GSB').waitFor();
  evidence.VB_dashboard_after = (await page.getByTestId('km-card-GSB').innerText()).replace(
    /\s+/g,
    ' ',
  );
  await say(
    'Km done is back up: planned against actual, days behind and stuck stretches update from approvals',
    5000,
  );
  await page.getByRole('heading', { name: 'Bottlenecks' }).scrollIntoViewIfNeeded();
  await pause(2500);
  await page.goto(
    `${BASE}/strip?packageId=2&at=${encodeURIComponent('2026-11-15T12:00')}&from=${encodeURIComponent('4+000')}&to=${encodeURIComponent('8+500')}`,
  );
  await say('History is kept: the strip as it stood on 15 Nov 2026, before any revocation', 4500);
  await page.goto(`${BASE}/audit`);
  await say('Audit trail: who, what, old value, new value and when, for every change', 4500);
  await say(
    'RoadTrack: certified progress, enforced layer order, revocations that follow through',
    3500,
  );
} finally {
  const video = page.video();
  await ctx.close();
  if (video) {
    const src = await video.path();
    fs.renameSync(src, path.join(out, 'roadtrack-demo.webm'));
  }
  await browser.close();
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
}
