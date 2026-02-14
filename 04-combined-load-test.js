/**
 * ============================================================================
 * SCRIPT 04: COMBINED FULL LOAD TEST
 * PT. Kebonagung - All Applications & Modules
 * ============================================================================
 *
 * Combines all scenarios from Scripts 01-03 into a single test:
 *   - Public Website (ptkebonagung.com) — 5 pages
 *   - Odoo Accounting Module (action 207 + reports)
 *   - Odoo Inventory Module (action 259, 264 + stock queries)
 *
 * Load Pattern (per Technical Proposal Section 3):
 *   Ramp-up: 0 → 10 VUs (2 min)
 *   Baseline: 10 VUs (5 min)
 *   Peak Load: 10 → 200 VUs (15 min)
 *   Sustained Peak: 200 VUs (10 min)
 *   Cool-down: 200 → 0 VUs (3 min)
 *   Total: ~35 minutes
 *
 * Usage:
 *   k6 run 04-combined-load-test.js
 * ============================================================================
 */

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import {
  CONFIG, STAGES, ODOO_PATHS, PUBLIC_PAGES, ACCOUNTING_ACTIONS, INVENTORY_ACTIONS,
  thinkTime, shortThinkTime, odooSearchRead, odooLoadAction, odooRead, BROWSER_HEADERS,
} from './config.js';

// =============================================================================
// CUSTOM METRICS (per module)
// =============================================================================

const publicPageTime    = new Trend('public_page_load_time',  true);
const publicErrors      = new Rate('public_error_rate');
const acctReportTime    = new Trend('accounting_report_time', true);
const acctErrors        = new Rate('accounting_error_rate');
const invReportTime     = new Trend('inventory_report_time',  true);
const invErrors         = new Rate('inventory_error_rate');
const totalRequests     = new Counter('total_successful_requests');

// =============================================================================
// TEST CONFIGURATION — FULL LOAD PATTERN
// =============================================================================

export const options = {
  stages: STAGES.fullLoadPattern,

  thresholds: {
    'http_req_duration':          ['p(50)<1000', 'p(95)<3000', 'p(99)<5000'],
    'http_req_failed':            ['rate<0.01'],
    'http_reqs':                  ['rate>100'],
    'public_page_load_time':      ['p(95)<3000'],
    'accounting_report_time':     ['p(95)<5000', 'p(99)<10000'],
    'inventory_report_time':      ['p(95)<5000', 'p(99)<10000'],
    'public_error_rate':          ['rate<0.01'],
    'accounting_error_rate':      ['rate<0.05'],
    'inventory_error_rate':       ['rate<0.05'],

    // Abort if system unresponsive
    'http_req_duration': [{ threshold: 'p(99)<30000', abortOnFail: true, delayAbortEval: '30s' }],
    'http_req_failed':   [{ threshold: 'rate<0.50',   abortOnFail: true, delayAbortEval: '30s' }],
  },

  tags: { testType: 'combined-load' },
};

// =============================================================================
// CONSTANTS
// =============================================================================

const PUBLIC_URL = CONFIG.urls.publicSite;
const ODOO_URL   = CONFIG.urls.odoo;

const ACCT_MODELS = [
  { model: 'account.move.line', fields: ['date', 'name', 'account_id', 'debit', 'credit', 'balance'], name: 'move_lines' },
  { model: 'account.move',      fields: ['name', 'date', 'ref', 'journal_id', 'state', 'amount'],      name: 'journal_entries' },
  { model: 'account.invoice',   fields: ['number', 'partner_id', 'date_invoice', 'amount_total', 'state'], name: 'invoices' },
];

const INV_MODELS = [
  { model: 'stock.picking',    fields: ['name', 'partner_id', 'scheduled_date', 'state', 'picking_type_id', 'origin'], name: 'pickings' },
  { model: 'stock.quant',      fields: ['product_id', 'location_id', 'qty', 'in_date'],  name: 'stock_quants' },
  { model: 'stock.move',       fields: ['product_id', 'product_uom_qty', 'date', 'state', 'origin'], name: 'stock_moves' },
  { model: 'product.template', fields: ['name', 'qty_available', 'virtual_available', 'standard_price'], name: 'products' },
];

// =============================================================================
// TRAFFIC DISTRIBUTION
// 30% Public | 35% Accounting | 35% Inventory
// =============================================================================

export default function () {
  const roll = Math.random();

  if (roll < 0.30) {
    publicWebsiteScenario();
  } else if (roll < 0.65) {
    accountingScenario();
  } else {
    inventoryScenario();
  }
}

// =============================================================================
// PUBLIC WEBSITE SCENARIO (30%)
// =============================================================================

function publicWebsiteScenario() {
  group('Combined - Public Website', function () {
    // Visit 2-3 random pages
    const shuffled = PUBLIC_PAGES.slice().sort(() => 0.5 - Math.random());
    const pages = shuffled.slice(0, Math.floor(Math.random() * 2) + 2);

    for (const page of pages) {
      const res = http.get(`${PUBLIC_URL}${page.path}`, {
        headers: BROWSER_HEADERS,
        tags: { name: `public_${page.label}`, module: 'public', type: 'page' },
        timeout: CONFIG.timeout,
      });

      const success = check(res, {
        [`${page.label}: loads`]:     (r) => [200, 301, 302].includes(r.status),
        [`${page.label}: time < 3s`]: (r) => r.timings.duration < 3000,
      });

      publicPageTime.add(res.timings.duration);
      publicErrors.add(!success);
      if (success) totalRequests.add(1);

      shortThinkTime();
    }

    thinkTime();
  });
}

// =============================================================================
// ACCOUNTING SCENARIO (35%)
// =============================================================================

function accountingScenario() {
  group('Combined - Accounting', function () {
    // Login
    const loginSuccess = odooLoginFlow();
    if (!loginSuccess) {
      acctErrors.add(true);
      sleep(3);
      return;
    }

    // Load dashboard action
    const actionRes = odooLoadAction(ACCOUNTING_ACTIONS.dashboard.actionId, {
      name: 'combined_acct_action',
      module: 'accounting',
      type: 'action',
    });
    acctReportTime.add(actionRes.timings.duration);
    if (actionRes.status === 200) totalRequests.add(1);

    shortThinkTime();

    // Load report data
    const report = ACCT_MODELS[Math.floor(Math.random() * ACCT_MODELS.length)];
    const res = odooSearchRead(report.model, [], report.fields, 80, {
      name: `combined_acct_${report.name}`,
      module: 'accounting',
      type: 'report',
    });

    const success = check(res, {
      [`acct ${report.name}: loads`]:      (r) => r.status === 200,
      [`acct ${report.name}: valid JSON`]: (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      [`acct ${report.name}: time < 5s`]:  (r) => r.timings.duration < 5000,
    });

    acctReportTime.add(res.timings.duration);
    acctErrors.add(!success);
    if (success) totalRequests.add(1);

    thinkTime();

    // Filtered query
    const dateField = report.model === 'account.invoice' ? 'date_invoice' : 'date';
    const filteredRes = odooSearchRead(
      report.model,
      [[dateField, '>=', '2025-01-01'], [dateField, '<=', '2025-12-31']],
      report.fields, 80,
      { name: `combined_acct_filter_${report.name}`, module: 'accounting', type: 'report' }
    );

    acctReportTime.add(filteredRes.timings.duration);
    if (filteredRes.status === 200) totalRequests.add(1);

    thinkTime();
  });
}

// =============================================================================
// INVENTORY SCENARIO (35%)
// =============================================================================

function inventoryScenario() {
  group('Combined - Inventory', function () {
    // Login
    const loginSuccess = odooLoginFlow();
    if (!loginSuccess) {
      invErrors.add(true);
      sleep(3);
      return;
    }

    // Load dashboard action
    const actionRes = odooLoadAction(INVENTORY_ACTIONS.dashboard.actionId, {
      name: 'combined_inv_action',
      module: 'inventory',
      type: 'action',
    });
    invReportTime.add(actionRes.timings.duration);
    if (actionRes.status === 200) totalRequests.add(1);

    shortThinkTime();

    // Load picking list
    const pickingRes = odooSearchRead(
      'stock.picking',
      [],
      INV_MODELS[0].fields,
      80,
      { name: 'combined_inv_pickings', module: 'inventory', type: 'report' }
    );

    const pickingOk = check(pickingRes, {
      'inv pickings: loads':      (r) => r.status === 200,
      'inv pickings: valid JSON': (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'inv pickings: time < 5s':  (r) => r.timings.duration < 5000,
    });

    invReportTime.add(pickingRes.timings.duration);
    invErrors.add(!pickingOk);
    if (pickingOk) totalRequests.add(1);

    thinkTime();

    // Additional stock query
    const report = INV_MODELS[Math.floor(Math.random() * INV_MODELS.length)];
    const domain = report.model === 'stock.move' ? [['state', '=', 'done']] : [];
    const extraRes = odooSearchRead(report.model, domain, report.fields, 100, {
      name: `combined_inv_${report.name}`,
      module: 'inventory',
      type: 'report',
    });

    invReportTime.add(extraRes.timings.duration);
    if (extraRes.status === 200) totalRequests.add(1);

    thinkTime();
  });
}

// =============================================================================
// SHARED: ODOO LOGIN FLOW
// =============================================================================

function odooLoginFlow() {
  const loginPageRes = http.get(`${ODOO_URL}/web/login`, {
    headers: BROWSER_HEADERS,
    tags: { name: 'combined_login_page', type: 'auth' },
    timeout: CONFIG.timeout,
  });

  if (loginPageRes.status !== 200) return false;

  const csrfMatch = loginPageRes.body
    ? loginPageRes.body.match(/name="csrf_token"\s+value="([^"]+)"/)
    : null;
  const csrf = csrfMatch ? csrfMatch[1] : '';

  const loginRes = http.post(`${ODOO_URL}/web/login`, {
    login:      CONFIG.odoo.username,
    password:   CONFIG.odoo.password,
    csrf_token: csrf,
    db:         CONFIG.odoo.database,
  }, {
    headers: BROWSER_HEADERS,
    tags: { name: 'combined_login_submit', type: 'auth' },
    timeout: CONFIG.timeout,
    redirects: 5,
  });

  return check(loginRes, {
    'combined login: success': (r) => r.status === 200 && r.url && r.url.includes('/web'),
  });
}

// =============================================================================
// LIFECYCLE HOOKS
// =============================================================================

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  COMBINED FULL LOAD TEST`);
  console.log(`  Public: ${PUBLIC_URL} (${PUBLIC_PAGES.length} pages)`);
  console.log(`  Odoo:   ${ODOO_URL}`);
  console.log(`  Load Pattern: 0→10→200→200→0 VUs over ~35 minutes`);
  console.log(`  Traffic Split: 30% Public | 35% Accounting | 35% Inventory`);
  console.log(`  Started: ${new Date().toISOString()}`);
  console.log(`${'='.repeat(70)}\n`);

  const publicCheck = http.get(`${PUBLIC_URL}/`, { tags: { name: 'setup_public' }, timeout: '10s' });
  const odooCheck   = http.get(`${ODOO_URL}/web/login`, { tags: { name: 'setup_odoo' }, timeout: '10s' });

  check(publicCheck, { 'SETUP: Public site reachable': (r) => [200, 301, 302].includes(r.status) });
  check(odooCheck,   { 'SETUP: Odoo reachable':        (r) => r.status === 200 });

  return { startTime: Date.now() };
}

export function teardown(data) {
  const elapsed = ((Date.now() - data.startTime) / 1000 / 60).toFixed(1);
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  COMBINED LOAD TEST COMPLETED`);
  console.log(`  Duration: ${elapsed} minutes`);
  console.log(`${'='.repeat(70)}\n`);
}
