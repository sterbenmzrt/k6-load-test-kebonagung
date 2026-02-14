/**
 * ============================================================================
 * SCRIPT 05: ENDURANCE / SOAK TEST
 * PT. Kebonagung - Long Duration Stability Test
 * ============================================================================
 *
 * Purpose:
 *   - Sustained load for 2-8 hours
 *   - Memory leak detection
 *   - Resource exhaustion monitoring
 *   - Long-term stability assessment
 *
 * Test covers all modules under stable load to detect:
 *   - Gradual performance degradation
 *   - Memory leaks / resource exhaustion
 *   - Database connection pool exhaustion
 *   - Session management issues
 *   - Cache effectiveness over time
 *
 * Usage:
 *   # 2-hour endurance test (default)
 *   k6 run -e DURATION=short 05-endurance-test.js
 *
 *   # 4-hour endurance test
 *   k6 run -e DURATION=medium 05-endurance-test.js
 *
 *   # 8-hour endurance test
 *   k6 run -e DURATION=long 05-endurance-test.js
 *
 *   # Custom VU count
 *   k6 run -e DURATION=short -e VU_COUNT=30 05-endurance-test.js
 * ============================================================================
 */

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend, Counter, Gauge } from 'k6/metrics';
import {
  CONFIG, STAGES, PUBLIC_PAGES,
  thinkTime, shortThinkTime, odooSearchRead, odooLoadAction, BROWSER_HEADERS,
} from './config.js';

// =============================================================================
// CUSTOM METRICS - Focus on stability over time
// =============================================================================

// Response time trends (for detecting gradual degradation)
const publicResponseTrend    = new Trend('endurance_public_response',     true);
const acctResponseTrend      = new Trend('endurance_acct_response',       true);
const invResponseTrend       = new Trend('endurance_inv_response',        true);
const loginResponseTrend     = new Trend('endurance_login_response',      true);

// Error tracking
const overallErrorRate       = new Rate('endurance_error_rate');
const publicErrorRate        = new Rate('endurance_public_errors');
const odooErrorRate          = new Rate('endurance_odoo_errors');

// Throughput
const successfulRequests     = new Counter('endurance_successful_requests');
const failedRequests         = new Counter('endurance_failed_requests');

// Iteration tracking (for calculating degradation over time)
const iterationDuration      = new Trend('endurance_iteration_duration',  true);

// =============================================================================
// TEST CONFIGURATION
// =============================================================================

const duration  = __ENV.DURATION || 'short';
const vuCount   = parseInt(__ENV.VU_COUNT) || 50;

function getStages() {
  const rampUp      = '5m';
  const rampDown    = '5m';

  const durations = {
    short:  '110m',   // ~2 hours total
    medium: '230m',   // ~4 hours total
    long:   '470m',   // ~8 hours total
  };

  const sustainDuration = durations[duration] || durations.short;

  return [
    { duration: rampUp,          target: vuCount },
    { duration: sustainDuration, target: vuCount },
    { duration: rampDown,        target: 0 },
  ];
}

export const options = {
  stages: getStages(),

  thresholds: {
    // Standard KPIs — should be maintained throughout the soak
    'http_req_duration':             ['p(50)<1000', 'p(95)<3000', 'p(99)<5000'],
    'http_req_failed':               ['rate<0.01'],

    // Endurance-specific: error rate should stay very low
    'endurance_error_rate':          ['rate<0.02'],
    'endurance_public_errors':       ['rate<0.01'],
    'endurance_odoo_errors':         ['rate<0.05'],

    // Response time stability
    'endurance_public_response':     ['p(95)<3000'],
    'endurance_acct_response':       ['p(95)<5000'],
    'endurance_inv_response':        ['p(95)<5000'],
    'endurance_login_response':      ['p(95)<5000'],

    // Abort thresholds (safety - per proposal Section 6)
    'http_req_duration': [{ threshold: 'p(99)<30000', abortOnFail: true, delayAbortEval: '120s' }],
    'http_req_failed':   [{ threshold: 'rate<0.30',   abortOnFail: true, delayAbortEval: '120s' }],
  },

  tags: {
    testType: 'endurance',
    duration: duration,
  },
};

// =============================================================================
// CONSTANTS
// =============================================================================

const PUBLIC_URL = CONFIG.urls.publicSite;
const ODOO_URL   = CONFIG.urls.odoo;

// Use PUBLIC_PAGES from config (5 pages)

const ODOO_MODELS = {
  accounting: [
    { model: 'account.move.line', fields: ['date', 'name', 'account_id', 'debit', 'credit', 'balance'], name: 'gl' },
    { model: 'account.move',      fields: ['name', 'date', 'ref', 'journal_id', 'state'],                name: 'journal' },
    { model: 'account.invoice',   fields: ['number', 'partner_id', 'date_invoice', 'amount_total'],      name: 'invoices' },
  ],
  inventory: [
    { model: 'product.template', fields: ['name', 'qty_available', 'standard_price'],         name: 'products' },
    { model: 'stock.quant',      fields: ['product_id', 'location_id', 'qty', 'in_date'],     name: 'stock' },
    { model: 'stock.move',       fields: ['product_id', 'product_uom_qty', 'date', 'state'],  name: 'moves' },
    { model: 'stock.picking',    fields: ['name', 'partner_id', 'state'],                      name: 'transfers' },
  ],
};

// =============================================================================
// MAIN TEST FUNCTION
// Traffic distribution: 25% Public | 35% Accounting | 35% Inventory | 5% Login
// =============================================================================

export default function () {
  const iterStart = Date.now();
  const roll = Math.random();

  if (roll < 0.25) {
    publicEnduranceScenario();
  } else if (roll < 0.60) {
    accountingEnduranceScenario();
  } else if (roll < 0.95) {
    inventoryEnduranceScenario();
  } else {
    // Pure login test (5%) — detects session/auth degradation
    loginOnlyScenario();
  }

  // Track iteration duration for degradation analysis
  iterationDuration.add(Date.now() - iterStart);
}

// =============================================================================
// PUBLIC WEBSITE ENDURANCE
// =============================================================================

function publicEnduranceScenario() {
  group('Endurance - Public Website', function () {
    const page = PUBLIC_PAGES[Math.floor(Math.random() * PUBLIC_PAGES.length)];

    const res = http.get(`${PUBLIC_URL}${page.path}`, {
      headers: BROWSER_HEADERS,
      tags: { name: 'endurance_public', module: 'public', type: 'page' },
      timeout: CONFIG.timeout,
    });

    const success = check(res, {
      'public: loads':      (r) => [200, 301, 302].includes(r.status),
      'public: time < 3s':  (r) => r.timings.duration < 3000,
    });

    publicResponseTrend.add(res.timings.duration);
    publicErrorRate.add(!success);
    overallErrorRate.add(!success);

    if (success) {
      successfulRequests.add(1);
    } else {
      failedRequests.add(1);
    }

    thinkTime();
  });
}

// =============================================================================
// ACCOUNTING ENDURANCE
// =============================================================================

function accountingEnduranceScenario() {
  group('Endurance - Accounting', function () {
    // Login
    const loginSuccess = enduranceLogin();
    if (!loginSuccess) {
      odooErrorRate.add(true);
      overallErrorRate.add(true);
      failedRequests.add(1);
      sleep(5);
      return;
    }

    // Random accounting report
    const reports = ODOO_MODELS.accounting;
    const report = reports[Math.floor(Math.random() * reports.length)];

    const res = odooSearchRead(
      report.model,
      [],
      report.fields,
      80,
      {
        name: `endurance_acct_${report.name}`,
        module: 'accounting',
        type: 'report',
        scenario: 'endurance',
      }
    );

    const success = check(res, {
      'acct report: loads':      (r) => r.status === 200,
      'acct report: valid JSON': (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'acct report: time < 5s':  (r) => r.timings.duration < 5000,
    });

    acctResponseTrend.add(res.timings.duration);
    odooErrorRate.add(!success);
    overallErrorRate.add(!success);

    if (success) {
      successfulRequests.add(1);
    } else {
      failedRequests.add(1);
    }

    thinkTime();

    // Second read for sustained pressure
    const secondReport = reports[Math.floor(Math.random() * reports.length)];
    const secondRes = odooSearchRead(secondReport.model, [], secondReport.fields, 80, {
      name: `endurance_acct_second_${secondReport.name}`,
      module: 'accounting',
      type: 'report',
      scenario: 'endurance',
    });

    acctResponseTrend.add(secondRes.timings.duration);
    if (secondRes.status === 200) successfulRequests.add(1);

    thinkTime();
  });
}

// =============================================================================
// INVENTORY ENDURANCE
// =============================================================================

function inventoryEnduranceScenario() {
  group('Endurance - Inventory', function () {
    // Login
    const loginSuccess = enduranceLogin();
    if (!loginSuccess) {
      odooErrorRate.add(true);
      overallErrorRate.add(true);
      failedRequests.add(1);
      sleep(5);
      return;
    }

    // Random inventory report
    const reports = ODOO_MODELS.inventory;
    const report = reports[Math.floor(Math.random() * reports.length)];

    const res = odooSearchRead(
      report.model,
      report.name === 'moves' ? [['state', '=', 'done']] : [],
      report.fields,
      80,
      {
        name: `endurance_inv_${report.name}`,
        module: 'inventory',
        type: 'report',
        scenario: 'endurance',
      }
    );

    const success = check(res, {
      'inv report: loads':      (r) => r.status === 200,
      'inv report: valid JSON': (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'inv report: time < 5s':  (r) => r.timings.duration < 5000,
    });

    invResponseTrend.add(res.timings.duration);
    odooErrorRate.add(!success);
    overallErrorRate.add(!success);

    if (success) {
      successfulRequests.add(1);
    } else {
      failedRequests.add(1);
    }

    thinkTime();

    // Second read
    const secondReport = reports[Math.floor(Math.random() * reports.length)];
    const secondRes = odooSearchRead(secondReport.model, [], secondReport.fields, 80, {
      name: `endurance_inv_second_${secondReport.name}`,
      module: 'inventory',
      type: 'report',
      scenario: 'endurance',
    });

    invResponseTrend.add(secondRes.timings.duration);
    if (secondRes.status === 200) successfulRequests.add(1);

    thinkTime();
  });
}

// =============================================================================
// LOGIN-ONLY SCENARIO (detect auth degradation)
// =============================================================================

function loginOnlyScenario() {
  group('Endurance - Login Only', function () {
    const loginSuccess = enduranceLogin();
    overallErrorRate.add(!loginSuccess);

    if (loginSuccess) {
      successfulRequests.add(1);
    } else {
      failedRequests.add(1);
    }

    thinkTime();
  });
}

// =============================================================================
// SHARED LOGIN
// =============================================================================

function enduranceLogin() {
  const loginPageRes = http.get(`${ODOO_URL}/web/login`, {
    headers: BROWSER_HEADERS,
    tags: { name: 'endurance_login_page', type: 'auth', scenario: 'endurance' },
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
    tags: { name: 'endurance_login_submit', type: 'auth', scenario: 'endurance' },
    timeout: CONFIG.timeout,
    redirects: 5,
  });

  loginResponseTrend.add(loginRes.timings.duration);

  return check(loginRes, {
    'endurance login: success': (r) => r.status === 200 && r.url && r.url.includes('/web'),
  });
}

// =============================================================================
// LIFECYCLE HOOKS
// =============================================================================

export function setup() {
  const durationLabels = { short: '~2 hours', medium: '~4 hours', long: '~8 hours' };

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ENDURANCE / SOAK TEST`);
  console.log(`  Duration: ${durationLabels[duration] || durationLabels.short}`);
  console.log(`  VU Count: ${vuCount} (sustained)`);
  console.log(`  Public: ${PUBLIC_URL}`);
  console.log(`  Odoo:   ${ODOO_URL}`);
  console.log(`  Purpose: Memory leak detection, resource exhaustion, long-term stability`);
  console.log(`  Started: ${new Date().toISOString()}`);
  console.log(`${'='.repeat(70)}\n`);
  console.log(`${'!'.repeat(70)}`);
  console.log(`  ⚠️  SAFETY: Auto-abort is enabled.`);
  console.log(`  Abort triggers: p99 > 30s or error rate > 30%`);
  console.log(`  Manual abort: Ctrl+C at any time`);
  console.log(`${'!'.repeat(70)}\n`);

  // Health checks
  const publicCheck = http.get(`${PUBLIC_URL}/`, { tags: { name: 'setup_public' }, timeout: '10s' });
  const odooCheck   = http.get(`${ODOO_URL}/web/login`, { tags: { name: 'setup_odoo' }, timeout: '10s' });

  check(publicCheck, { 'SETUP: Public site reachable': (r) => [200, 301, 302].includes(r.status) });
  check(odooCheck,   { 'SETUP: Odoo reachable':        (r) => r.status === 200 });

  return { startTime: Date.now() };
}

export function teardown(data) {
  const elapsed = ((Date.now() - data.startTime) / 1000 / 60).toFixed(1);
  const hours   = (elapsed / 60).toFixed(1);

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ENDURANCE TEST COMPLETED`);
  console.log(`  Duration: ${elapsed} minutes (${hours} hours)`);
  console.log(`  Ended: ${new Date().toISOString()}`);
  console.log(`  `);
  console.log(`  📊 Review response time trends for degradation patterns.`);
  console.log(`  📈 Compare p95 at test start vs end for stability assessment.`);
  console.log(`  🔍 Check error rate trend for resource exhaustion indicators.`);
  console.log(`${'='.repeat(70)}\n`);
}
