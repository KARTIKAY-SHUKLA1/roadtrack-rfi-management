/* eslint-disable no-console */
/* global document, window */
// Real-browser review of the running RoadTrack app (Chromium via Playwright):
// screenshots, axe accessibility scan, console errors and failed requests per
// screen. Usage: node review.mjs <outDir> [base=http://localhost:4173]
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2] ?? 'out';
const BASE = process.argv[3] ?? 'http://localhost:4173';
const PASSWORD = process.env.ROADTRACK_DEMO_PASSWORD ?? 'roadtrack-dev-only';
fs.mkdirSync(out, { recursive: true });
const report = [];

async function newPage(browser, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({
    viewport,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  });
  const page = await context.newPage();
  page.problems = [];
  page.on('console', (m) => m.type() === 'error' && page.problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !page.expected?.includes(r.status())) {
      page.problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`);
    }
  });
  return { context, page };
}

async function login(page, email) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.waitForLoadState('networkidle');
}

async function capture(page, name, { fullPage = true } = {}) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400); // let charts and lazy chunks paint
  const file = path.join(out, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const violations = axe.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    nodes: v.nodes.length,
    help: v.help,
    sample: v.nodes[0]?.target?.join(' '),
  }));
  report.push({
    name,
    url: page.url().replace(BASE, ''),
    problems: [...page.problems],
    violations,
  });
  page.problems.length = 0;
  console.log(
    `${name}: ${violations.length} axe violation types, ${report.at(-1).problems.length} problems`,
  );
}

async function api(page, url) {
  const res = await page.request.get(`${BASE}${url}`);
  return res.json();
}

const browser = await chromium.launch();
try {
  // 0. landing page, 1. sign-in page
  {
    const { context, page } = await newPage(browser);
    await page.goto(BASE);
    await capture(page, '00-landing');
    await page.goto(`${BASE}/login`);
    await capture(page, '01-login', { fullPage: false });
    await context.close();
  }

  // 2. project manager: dashboard, strip, audit, risk flags
  {
    const { context, page } = await newPage(browser);
    await login(page, 'pm@roadtrack.local');
    await page.goto(`${BASE}/dashboard?packageId=2`);
    await capture(page, '02-dashboard-pkg2');
    await page.goto(`${BASE}/dashboard?packageId=1`);
    await capture(page, '02b-dashboard-pkg1');
    await page.goto(
      `${BASE}/strip?packageId=2&from=${encodeURIComponent('4+000')}&to=${encodeURIComponent('8+500')}`,
    );
    await capture(page, '03-strip-pkg2');
    // click a stretch: the at-risk WMM segment, or any segment
    const seg = page.locator('svg [role="button"]').first();
    if (await seg.count()) {
      await seg.click();
      await capture(page, '03b-strip-clicked');
    }
    await page.goto(
      `${BASE}/strip?packageId=2&at=${encodeURIComponent('2026-11-15T12:00')}&from=${encodeURIComponent('4+000')}&to=${encodeURIComponent('8+500')}`,
    );
    await capture(page, '03c-strip-history-before-revocation');
    await page.goto(`${BASE}/risk-flags`);
    await capture(page, '06-risk-flags-pm');
    await page.goto(`${BASE}/audit`);
    await capture(page, '07-audit-page');
    await context.close();
  }

  // 3. engineer on PKG-2: RFI detail, revoke preview, flags with actions
  {
    const { context, page } = await newPage(browser);
    await login(page, 'engineer3@roadtrack.local');
    const { rfis } = await api(page, '/api/v1/rfis?packageId=2');
    const gsb = rfis.find((r) => r.layer.code === 'GSB' && r.revision === 0);
    const emb2 = rfis.find((r) => r.layer.code === 'EMBANKMENT' && r.serial === 2);
    const bc = rfis.find((r) => r.layer.code === 'BC');
    await page.goto(`${BASE}/rfis/${gsb.id}`);
    await capture(page, '04-rfi-detail-revoked-gsb');
    await page.goto(`${BASE}/rfis/${bc.id}`);
    await capture(page, '04b-rfi-detail-submitted-bc');
    // revoke dialog with impact preview on Embankment 6+000-8+000
    await page.goto(`${BASE}/rfis/${emb2.id}`);
    await page.getByRole('button', { name: /revoke approval/i }).click();
    await page.getByLabel('Revoke from').fill('6+500');
    await page.getByLabel('Revoke to').fill('7+000');
    await page.getByLabel('Reason').fill('Plate load test failed at 6+700');
    await page.getByLabel('Lab test reference').fill('LAB/PKG-2/EMB/0204');
    await page.getByRole('button', { name: /preview impact/i }).click();
    await page.getByRole('region', { name: 'Revocation impact' }).waitFor();
    await capture(page, '05-revoke-impact-preview');
    await page.goto(`${BASE}/risk-flags?packageId=2`);
    await capture(page, '06b-risk-flags-engineer');
    await context.close();
  }

  // 4. contractor: list, raise form, panel refusal shown
  {
    const { context, page } = await newPage(browser);
    await login(page, 'contractor.alpha@roadtrack.local');
    await page.goto(`${BASE}/rfis`);
    await capture(page, '08-rfi-list-contractor');
    await page.goto(`${BASE}/rfis/new`);
    await capture(page, '08b-rfi-raise-form', { fullPage: false });
    await context.close();
  }

  // 5. admin
  {
    const { context, page } = await newPage(browser);
    await login(page, 'admin@roadtrack.local');
    await page.goto(`${BASE}/admin/users`);
    await capture(page, '09-admin-users');
    await page.goto(`${BASE}/admin/layers`);
    await capture(page, '09b-admin-layers');
    await page.goto(`${BASE}/admin/packages`);
    await capture(page, '09c-admin-packages');
    await context.close();
  }

  // 6. phone width
  {
    const { context, page } = await newPage(browser, { width: 390, height: 844 });
    await login(page, 'pm@roadtrack.local');
    await page.goto(`${BASE}/dashboard?packageId=2`);
    await capture(page, '10-mobile-dashboard');
    await page.goto(`${BASE}/strip?packageId=2`);
    await capture(page, '10b-mobile-strip');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    report.push({ name: 'mobile-horizontal-overflow-px', value: overflow });
    await context.close();
  }

  // 7. keyboard: tab order from the sign-in page reaches the fields and the button
  {
    const { context, page } = await newPage(browser);
    await page.goto(`${BASE}/login`);
    const order = [];
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      order.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''}:${(el.textContent || el.getAttribute('name') || '').trim().slice(0, 30)}`;
        }),
      );
    }
    report.push({ name: 'keyboard-tab-order-login', value: order });
    await context.close();
  }
} finally {
  await browser.close();
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
}
