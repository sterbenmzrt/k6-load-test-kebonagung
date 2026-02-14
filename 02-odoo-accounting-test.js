/**
 * ============================================================================
 * SCRIPT 02: ODOO ACCOUNTING MODULE PERFORMANCE TEST
 * PT. Kebonagung - odoo.ptkebonagung.com
 * ============================================================================
 *
 * Simulates real user workflow di Odoo Accounting:
 *   1. Login → Load web client
 *   2. Open Accounting Dashboard (action 207 — account.journal kanban)
 *   3. Browse journal entries / invoices (search_read)
 *   4. Open reconciliation view (bank_statement_reconciliation_view)
 *   5. Filter-based report queries (date range)
 *   6. Sustained concurrent report viewing
 *
 * How Odoo works internally:
 *   Browser navigates to: /web#action=207&model=account.journal&...
 *   Under the hood:
 *     1. POST /web/action/load  {action_id: 207}     → get action definition
 *     2. POST /web/dataset/call_kw  {search_read}     → get data records
 *     3. POST /web/dataset/call_kw  {read}            → get detail record
 *
 * Usage:
 *   k6 run -e TEST_PHASE=baseline 02-odoo-accounting-test.js
 *   k6 run -e TEST_PHASE=load    02-odoo-accounting-test.js
 *   k6 run -e TEST_PHASE=stress  02-odoo-accounting-test.js
 * ============================================================================
 */

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import {
  CONFIG, STAGES, ODOO_PATHS, ACCOUNTING_ACTIONS,
  thinkTime, shortThinkTime, odooJsonRpc, odooSearchRead, odooLoadAction, odooRead,
  BROWSER_HEADERS,
} from './config.js';

// =============================================================================
// CUSTOM METRICS
// =============================================================================

const loginTime          = new Trend('odoo_login_time',           true);
const dashboardTime      = new Trend('acct_dashboard_time',       true);
const reportRenderTime   = new Trend('accounting_report_render',  true);
const filterQueryTime    = new Trend('accounting_filter_query',   true);
const reportErrors       = new Rate('accounting_report_error_rate');
const successfulReports  = new Counter('successful_report_loads');
const totalLogins        = new Counter('total_logins');

// =============================================================================
// TEST CONFIGURATION
// =============================================================================

const testPhase = __ENV.TEST_PHASE || 'baseline';

function getStages() {
  switch (testPhase) {
    case 'load':    return STAGES.incrementalLoad;
    case 'stress':  return STAGES.stress;
    case 'baseline':
    default:        return STAGES.baseline;
  }
}

export const options = {
  stages: getStages(),

  thresholds: {
    'http_req_duration':                ['p(50)<1000', 'p(95)<3000', 'p(99)<5000'],
    'http_req_failed':                  ['rate<0.01'],
    'odoo_login_time':                  ['p(95)<5000'],
    'acct_dashboard_time':              ['p(95)<5000'],
    'accounting_report_render':         ['p(50)<2000', 'p(95)<5000', 'p(99)<10000'],
    'accounting_filter_query':          ['p(95)<3000'],
    'accounting_report_error_rate':     ['rate<0.05'],

    // Abort if system unresponsive
    'http_req_duration': [{ threshold: 'p(99)<30000', abortOnFail: true, delayAbortEval: '60s' }],
  },

  tags: {
    testType: 'odoo-accounting',
    phase: testPhase,
  },
};

// =============================================================================
// CONSTANTS
// =============================================================================

const ODOO_URL = CONFIG.urls.odoo;

// Accounting models for search_read queries
const ACCT_MODELS = {
  journal:       { model: 'account.journal',    fields: ['name', 'type', 'code', 'default_debit_account_id', 'default_credit_account_id'] },
  moveLines:     { model: 'account.move.line',  fields: ['date', 'name', 'ref', 'account_id', 'debit', 'credit', 'balance', 'partner_id'] },
  moves:         { model: 'account.move',       fields: ['name', 'date', 'ref', 'journal_id', 'state', 'amount'] },
  invoices:      { model: 'account.invoice',    fields: ['number', 'partner_id', 'date_invoice', 'amount_total', 'state', 'residual'] },
  partners:      { model: 'res.partner',        fields: ['name', 'debit', 'credit', 'total_invoiced'] },
};

// Date range filters
const DATE_FILTERS = [
  { start: '2025-01-01', end: '2025-03-31', label: 'Q1-2025' },
  { start: '2025-04-01', end: '2025-06-30', label: 'Q2-2025' },
  { start: '2025-07-01', end: '2025-09-30', label: 'Q3-2025' },
  { start: '2025-10-01', end: '2025-12-31', label: 'Q4-2025' },
  { start: '2025-01-01', end: '2025-12-31', label: 'FY-2025' },
];

// =============================================================================
// MAIN TEST FUNCTION
// =============================================================================

export default function () {
  // Step 1: Login
  const loginSuccess = loginScenario();
  if (!loginSuccess) {
    reportErrors.add(true);
    sleep(5);
    return;
  }

  // Step 2: Random scenario
  const roll = Math.random();

  if (roll < 0.25) {
    dashboardScenario();            // 25% — open dashboard, browse journals
  } else if (roll < 0.50) {
    reportBrowsingScenario();       // 25% — browse move lines, invoices
  } else if (roll < 0.75) {
    filterReportScenario();         // 25% — date-filtered queries
  } else {
    concurrentReportViewingScenario(); // 25% — repeated report access
  }
}

// =============================================================================
// SCENARIO 1: LOGIN
// =============================================================================

function loginScenario() {
  let success = false;

  group('Accounting - 01 Login', function () {
    const loginPageRes = http.get(`${ODOO_URL}/web/login`, {
      headers: BROWSER_HEADERS,
      tags: { name: 'acct_login_page', module: 'accounting', type: 'auth' },
      timeout: CONFIG.timeout,
    });

    check(loginPageRes, {
      'login page: status 200': (r) => r.status === 200,
    });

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
      tags: { name: 'acct_login_submit', module: 'accounting', type: 'auth' },
      timeout: CONFIG.timeout,
      redirects: 5,
    });

    success = check(loginRes, {
      'login: status 200':          (r) => r.status === 200,
      'login: redirected to /web':  (r) => r.url && r.url.includes('/web'),
      'login: not on login page':   (r) => r.url && !r.url.endsWith('/web/login'),
      'login: time < 5s':           (r) => r.timings.duration < 5000,
    });

    loginTime.add(loginRes.timings.duration);
    totalLogins.add(1);
    shortThinkTime();
  });

  return success;
}

// =============================================================================
// SCENARIO 2: DASHBOARD — Open Accounting Dashboard (25%)
// Simulates: user clicks Accounting menu → dashboard kanban loads
// /web#view_type=kanban&model=account.journal&menu_id=128&action=207
// =============================================================================

function dashboardScenario() {
  group('Accounting - 02 Dashboard', function () {
    const action = ACCOUNTING_ACTIONS.dashboard;

    // Step 1: Load action definition (browser does this on menu click)
    const actionRes = odooLoadAction(action.actionId, {
      name: 'acct_load_action_207',
      module: 'accounting',
      type: 'action',
    });

    check(actionRes, {
      'dashboard action: loads':      (r) => r.status === 200,
      'dashboard action: valid JSON': (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
    });

    dashboardTime.add(actionRes.timings.duration);

    shortThinkTime();

    // Step 2: Load journal data (kanban view data)
    const journalRes = odooSearchRead(
      action.model,
      [],
      ACCT_MODELS.journal.fields,
      80,
      {
        name: 'acct_journals_kanban',
        module: 'accounting',
        type: 'report',
        report: 'dashboard_journals',
      }
    );

    const journalOk = check(journalRes, {
      'journals: loads':       (r) => r.status === 200,
      'journals: valid JSON':  (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'journals: no error':    (r) => { try { return !JSON.parse(r.body).error; } catch (e) { return false; } },
      'journals: time < 5s':   (r) => r.timings.duration < 5000,
    });

    dashboardTime.add(journalRes.timings.duration);
    reportErrors.add(!journalOk);
    if (journalOk) successfulReports.add(1);

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 3: REPORT BROWSING — Browse move lines, invoices (25%)
// Simulates: user opens journal entries list → scrolls through data
// =============================================================================

function reportBrowsingScenario() {
  group('Accounting - 03 Report Browsing', function () {
    // Pick random report type
    const reportTypes = ['moveLines', 'moves', 'invoices', 'partners'];
    const reportKey = reportTypes[Math.floor(Math.random() * reportTypes.length)];
    const report = ACCT_MODELS[reportKey];

    // Search read with pagination
    const dataRes = odooSearchRead(
      report.model,
      [],
      report.fields,
      80,
      {
        name: `acct_browse_${reportKey}`,
        module: 'accounting',
        type: 'report',
        report: reportKey,
      }
    );

    const success = check(dataRes, {
      [`${reportKey}: loads`]:       (r) => r.status === 200,
      [`${reportKey}: valid JSON`]:  (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      [`${reportKey}: no error`]:    (r) => { try { return !JSON.parse(r.body).error; } catch (e) { return false; } },
      [`${reportKey}: time < 5s`]:   (r) => r.timings.duration < 5000,
    });

    reportRenderTime.add(dataRes.timings.duration);
    reportErrors.add(!success);
    if (success) successfulReports.add(1);

    thinkTime();

    // Simulate opening a detail record (if we got results)
    if (success) {
      try {
        const data = JSON.parse(dataRes.body);
        if (data.result && data.result.length > 0) {
          const recordId = data.result[0].id;
          const detailRes = odooRead(
            report.model,
            [recordId],
            report.fields,
            {
              name: `acct_detail_${reportKey}`,
              module: 'accounting',
              type: 'detail',
              report: reportKey,
            }
          );

          check(detailRes, {
            [`${reportKey} detail: loads`]: (r) => r.status === 200,
          });

          reportRenderTime.add(detailRes.timings.duration);
        }
      } catch (e) {
        // Skip detail if parse fails
      }
    }

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 4: FILTER-BASED REPORTS — Date range queries (25%)
// =============================================================================

function filterReportScenario() {
  group('Accounting - 04 Filtered Reports', function () {
    const dateFilter = DATE_FILTERS[Math.floor(Math.random() * DATE_FILTERS.length)];

    // Filter journal entries by date
    const moveLineRes = odooSearchRead(
      'account.move.line',
      [['date', '>=', dateFilter.start], ['date', '<=', dateFilter.end]],
      ACCT_MODELS.moveLines.fields,
      80,
      {
        name: `acct_filter_movelines_${dateFilter.label}`,
        module: 'accounting',
        type: 'report',
        report: 'filtered_move_lines',
        period: dateFilter.label,
      }
    );

    const moveLineOk = check(moveLineRes, {
      [`move lines (${dateFilter.label}): loads`]:     (r) => r.status === 200,
      [`move lines (${dateFilter.label}): valid JSON`]: (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      [`move lines (${dateFilter.label}): time < 5s`]:  (r) => r.timings.duration < 5000,
    });

    filterQueryTime.add(moveLineRes.timings.duration);
    reportErrors.add(!moveLineOk);
    if (moveLineOk) successfulReports.add(1);

    thinkTime();

    // Filter invoices by date
    const invoiceRes = odooSearchRead(
      'account.invoice',
      [['date_invoice', '>=', dateFilter.start], ['date_invoice', '<=', dateFilter.end]],
      ACCT_MODELS.invoices.fields,
      80,
      {
        name: `acct_filter_invoices_${dateFilter.label}`,
        module: 'accounting',
        type: 'report',
        report: 'filtered_invoices',
        period: dateFilter.label,
      }
    );

    check(invoiceRes, {
      [`invoices (${dateFilter.label}): loads`]: (r) => r.status === 200,
    });

    filterQueryTime.add(invoiceRes.timings.duration);

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 5: CONCURRENT REPORT VIEWING (25%)
// Repeated access to same reports — sustained pressure
// =============================================================================

function concurrentReportViewingScenario() {
  group('Accounting - 05 Concurrent Viewing', function () {
    const models = [ACCT_MODELS.moveLines, ACCT_MODELS.moves, ACCT_MODELS.invoices];
    const repeatCount = Math.floor(Math.random() * 3) + 3; // 3-5 reads

    for (let i = 0; i < repeatCount; i++) {
      const model = models[i % models.length];
      const modelKey = Object.keys(ACCT_MODELS).find(k => ACCT_MODELS[k] === model) || 'unknown';

      const res = odooSearchRead(
        model.model,
        [],
        model.fields,
        80,
        {
          name: `acct_concurrent_${modelKey}_${i}`,
          module: 'accounting',
          type: 'report',
          scenario: 'concurrent',
          iteration: String(i),
        }
      );

      const success = check(res, {
        [`concurrent ${modelKey} #${i + 1}: loads`]:      (r) => r.status === 200,
        [`concurrent ${modelKey} #${i + 1}: time < 5s`]:  (r) => r.timings.duration < 5000,
      });

      reportRenderTime.add(res.timings.duration);
      reportErrors.add(!success);
      if (success) successfulReports.add(1);

      shortThinkTime();
    }

    thinkTime();
  });
}

// =============================================================================
// LIFECYCLE HOOKS
// =============================================================================

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ODOO ACCOUNTING MODULE TEST — ${testPhase.toUpperCase()} PHASE`);
  console.log(`  Target: ${ODOO_URL}`);
  console.log(`  Database: ${CONFIG.odoo.database}`);
  console.log(`  User: ${CONFIG.odoo.username}`);
  console.log(`  Dashboard Action ID: ${ACCOUNTING_ACTIONS.dashboard.actionId}`);
  console.log(`  Started: ${new Date().toISOString()}`);
  console.log(`${'='.repeat(70)}\n`);

  const healthCheck = http.get(`${ODOO_URL}/web/login`, {
    tags: { name: 'setup_health_check' },
    timeout: '15s',
  });

  const isUp = check(healthCheck, {
    'SETUP: Odoo is reachable': (r) => r.status === 200,
    'SETUP: Login form present': (r) => r.body && r.body.includes('login'),
  });

  if (!isUp) {
    console.error(`❌ Odoo at ${ODOO_URL} is not reachable!`);
  }

  return { startTime: Date.now() };
}

export function teardown(data) {
  const elapsed = ((Date.now() - data.startTime) / 1000 / 60).toFixed(1);
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ACCOUNTING TEST COMPLETED`);
  console.log(`  Duration: ${elapsed} minutes`);
  console.log(`${'='.repeat(70)}\n`);
}
