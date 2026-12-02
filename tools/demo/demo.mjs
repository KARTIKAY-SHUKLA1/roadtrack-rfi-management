/* eslint-disable no-console */
/* global document */
// Recorded end-to-end demo in a real browser (Chromium): the panel scenario
// (P1-P4) and Variant B. Writes a .webm video and evidence.json with what the
// screens actually showed. Usage: node demo.mjs <outDir> [base]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
const BASE = process.argv[3] ?? 'http://localhost:4173';
const PASSWORD = 'roadtrack-dev-only';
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
  await pause(ms * 1.75);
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

try {
  // ---------- intro
  await page.goto(`${BASE}/login`);
  await say('RoadTrack: RFI workflow where approved RFIs are the only source of progress', 5000);
  await say(
    'Panel scenario on PKG-1: GSB is approved on 10+000-10+500 and 10+700-11+000 (seed data)',
    5000,
  );

  // ---------- P2: refusal names the missing stretch
  await login('contractor.alpha@roadtrack.local');
  await page.goto(`${BASE}/rfis/new`);
  await say('Contractor raises WMM for 10+000 to 11+000 on PKG-1', 3000);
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
    7000,
  );

  // ---------- P3: correct the draft to 10+000-10+500 and submit
  await page
    .getByRole('link', { name: /PKG-1\/WMM/ })
    .first()
    .click();
  await page.getByRole('link', { name: 'Edit draft' }).click();
  await page.getByLabel(/^To/).fill('10+500');
  await say('The draft was kept: narrow it to 10+000-10+500 and submit', 3500);
  await page.getByRole('button', { name: 'Save & submit' }).click();
  await page.getByText('Submitted', { exact: true }).first().waitFor();
  const wmmUrl = page.url().includes('/rfis/') && !page.url().endsWith('/edit') ? page.url() : null;
  await say('Submitted', 2500);
  const rfiUrl = wmmUrl ?? page.url().replace(/\/edit$/, '');
  await logout();

  await login('engineer1@roadtrack.local');
  await page.goto(rfiUrl);
  await say(
    'Engineer schedules the inspection, records it, then approves only 10+000 to 10+300',
    4500,
  );
  await action('Schedule inspection').click();
  await page.getByLabel('Inspection date and time (IST)').fill('2026-12-04T10:30');
  await action('Schedule').click();
  await page.getByText('Scheduled', { exact: true }).first().waitFor();
  await pause(1500);
  await action('Record inspection').click();
  await page
    .getByLabel('Inspection notes')
    .fill('Compaction and level checked; 10+300 to 10+500 is under-compacted.');
  await action('Save inspection').click();
  await action('Approve part').waitFor();
  await pause(1500);
  await action('Approve part').click();
  await page.getByLabel('Approve from').fill('10+000');
  await page.getByLabel('Approve to').fill('10+300');
  await page
    .getByLabel('Reason for the part not approved')
    .fill('Under-compacted between 10+300 and 10+500');
  await pause(2000);
  await action('Approve this part').click();
  await page.getByText('Partly approved', { exact: true }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await say(
    'Partly approved: the rejected 10+300-10+500 becomes revision /R1 for the contractor',
    6000,
  );
  await page.mouse.wheel(0, 500);
  await pause(2500);
  await logout();

  await login('pm@roadtrack.local');
  await page.goto(`${BASE}/dashboard?packageId=1`);
  const wmmCard = page.getByTestId('km-card-WMM');
  await wmmCard.waitFor();
  evidence.P3_wmm_card = (await wmmCard.innerText()).replace(/\s+/g, ' ');
  await wmmCard.scrollIntoViewIfNeeded();
  await say(
    'Project manager dashboard: WMM km done on PKG-1 = 0.3 km, worked out from approvals only',
    6500,
  );
  await page.goto(
    `${BASE}/strip?packageId=1&from=${encodeURIComponent('9+500')}&to=${encodeURIComponent('11+500')}`,
  );
  await say('Strip view: chainage across, layers down, coloured by status', 6000);
  await logout();

  // ---------- P4: two browsers approve one RFI at the same moment
  await login('engineer1@roadtrack.local');
  const list = await (await page.request.get(`${BASE}/api/v1/rfis?packageId=1`)).json();
  const emb = list.rfis.find((r) => r.layer.code === 'EMBANKMENT' && r.status === 'SUBMITTED');
  await page.goto(`${BASE}/rfis/${emb.id}`);
  await say(`Two engineers, one RFI (${emb.number}): first schedule and inspect it`, 3500);
  await action('Schedule inspection').click();
  await page.getByLabel('Inspection date and time (IST)').fill('2026-12-04T11:00');
  await action('Schedule').click();
  await action('Record inspection').waitFor();
  await action('Record inspection').click();
  await page.getByLabel('Inspection notes').fill('Levels and density within tolerance.');
  await action('Save inspection').click();
  await action('Approve').waitFor();

  const ctx2 = await browser.newContext({ viewport: VIEW, timezoneId: 'Asia/Kolkata' });
  const page2 = await ctx2.newPage();
  await login('engineer2@roadtrack.local', page2);
  await page2.goto(`${BASE}/rfis/${emb.id}`);
  await page2.getByRole('button', { name: 'Approve', exact: true }).waitFor();
  await say(
    'A second engineer has the same RFI open in another browser. Both press Approve together…',
    4500,
  );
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
    (await p.getByRole('alert').allInnerTexts()).join(' | ').replace(/\s+/g, ' ') ||
    `(no alert) status: ${await p
      .locator('h1 + span, h1 ~ span')
      .first()
      .innerText()
      .catch(() => '?')}`;
  evidence.P4_browser1 = await msg(page);
  evidence.P4_browser2 = await msg(page2);
  await page2.screenshot({ path: path.join(out, 'p4-browser2.png') });
  await page.screenshot({ path: path.join(out, 'p4-browser1.png') });
  const winnerHere = !/changed|someone|another|stale|reload/i.test(evidence.P4_browser1);
  await say(
    winnerHere
      ? 'This browser won the race. The other engineer got a clear "changed by someone else" message (no double approval).'
      : 'The other browser won. This engineer sees a clear message and the refreshed RFI; nothing is approved twice.',
    7000,
  );
  await ctx2.close();
  await logout();

  // ---------- Variant B: revoke after a failed lab test
  await login('engineer3@roadtrack.local');
  const list2 = await (await page.request.get(`${BASE}/api/v1/rfis?packageId=2`)).json();
  const sub = list2.rfis.find((r) => r.layer.code === 'SUBGRADE' && r.status === 'APPROVED');
  await page.goto(`${BASE}/rfis/${sub.id}`);
  await say(
    'Variant B: a lab test fails on approved Subgrade at 5+700 (PKG-2). The engineer revokes 5+600-5+800',
    5000,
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
    'Impact preview before anything is written: approvals above become at risk, km done drops on every layer',
    8000,
  );
  await action('Confirm revocation').click();
  await page.getByText('Partly approved', { exact: true }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await say(
    'Revoked. Subgrade is now partly approved and a rework draft went to the contractor',
    5000,
  );
  await page.goto(`${BASE}/risk-flags?packageId=2`);
  await say(
    'Every upper-layer RFI on the stretch is flagged "at risk": clear it once the layer below is re-approved, or revoke it',
    7000,
  );
  await logout();

  await login('pm@roadtrack.local');
  await page.goto(`${BASE}/dashboard?packageId=2`);
  await page.getByTestId('km-card-GSB').waitFor();
  evidence.VB_dashboard = (await page.getByTestId('km-card-GSB').innerText()).replace(/\s+/g, ' ');
  await say('Progress drops to match: at-risk approvals no longer count as km done', 6000);
  await page.goto(
    `${BASE}/strip?packageId=2&from=${encodeURIComponent('4+000')}&to=${encodeURIComponent('8+500')}`,
  );
  await say('Strip view now: revoked (dark red) and at risk (hatched) stretches', 6000);
  await page.goto(
    `${BASE}/strip?packageId=2&at=${encodeURIComponent('2026-11-15T12:00')}&from=${encodeURIComponent('4+000')}&to=${encodeURIComponent('8+500')}`,
  );
  await say(
    'History is preserved: the same strip as it stood on 15 Nov 2026, before any revocation',
    6000,
  );
  await page.goto(`${BASE}/audit`);
  await say('Audit trail: who, what, old value, new value and when, for every change', 6000);
  await say('RoadTrack: thank you', 3000);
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
