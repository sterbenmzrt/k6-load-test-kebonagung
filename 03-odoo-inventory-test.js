/**
 * ============================================================================
 * SCRIPT 03: ODOO INVENTORY MODULE PERFORMANCE TEST
 * PT. Kebonagung - odoo.ptkebonagung.com
 * ============================================================================
 *
 * Simulates real user workflow di Odoo Inventory:
 *   1. Login → Load web client
 *   2. Open Inventory Dashboard (action 259 — stock.picking.type kanban)
 *   3. Browse picking list (action 264 — stock.picking list view)
 *   4. Open picking detail (action 264 — stock.picking form view)
 *   5. Query stock data (search_read on stock models)
 *   6. Sustained read load
 *
 * Real Odoo URLs found:
 *   Dashboard: /web#view_type=kanban&model=stock.picking.type&menu_id=170&action=259
 *   List:      /web#min=1&limit=80&view_type=list&model=stock.picking&action=264&active_id=6
 *   Detail:    /web#id=134593&view_type=form&model=stock.picking&action=264&active_id=6
 *
 * Usage:
 *   k6 run -e TEST_PHASE=baseline 03-odoo-inventory-test.js
 *   k6 run -e TEST_PHASE=load    03-odoo-inventory-test.js
 *   k6 run -e TEST_PHASE=stress  03-odoo-inventory-test.js
 * ============================================================================
 */

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import {
  CONFIG, STAGES, ODOO_PATHS, INVENTORY_ACTIONS,
  thinkTime, shortThinkTime, odooJsonRpc, odooSearchRead, odooLoadAction, odooRead,
  BROWSER_HEADERS,
} from './config.js';

// =============================================================================
// CUSTOM METRICS
// =============================================================================

const loginTime             = new Trend('odoo_login_time',         true);
const dashboardTime         = new Trend('inv_dashboard_time',      true);
const pickingListTime       = new Trend('inv_picking_list_time',   true);
const pickingDetailTime     = new Trend('inv_picking_detail_time', true);
const stockQueryTime        = new Trend('inv_stock_query_time',    true);
const reportErrors          = new Rate('inventory_report_error_rate');
const successfulReports     = new Counter('successful_inventory_reports');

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
    'http_req_duration':             ['p(50)<1000', 'p(95)<3000', 'p(99)<5000'],
    'http_req_failed':               ['rate<0.01'],
    'odoo_login_time':               ['p(95)<5000'],
    'inv_dashboard_time':            ['p(95)<5000'],
    'inv_picking_list_time':         ['p(50)<2000', 'p(95)<5000'],
    'inv_picking_detail_time':       ['p(95)<5000'],
    'inv_stock_query_time':          ['p(95)<5000'],
    'inventory_report_error_rate':   ['rate<0.05'],

    // Abort if unresponsive
    'http_req_duration': [{ threshold: 'p(99)<30000', abortOnFail: true, delayAbortEval: '60s' }],
  },

  tags: {
    testType: 'odoo-inventory',
    phase: testPhase,
  },
};

// =============================================================================
// CONSTANTS
// =============================================================================

const ODOO_URL = CONFIG.urls.odoo;

// Stock models for queries
const STOCK_MODELS = {
  pickingType: {
    model: 'stock.picking.type',
    fields: ['name', 'code', 'warehouse_id', 'sequence_id', 'count_picking_ready', 'count_picking_late'],
    label: 'Picking Types',
  },
  picking: {
    model: 'stock.picking',
    fields: ['name', 'partner_id', 'scheduled_date', 'date_done', 'state', 'picking_type_id', 'origin', 'location_id', 'location_dest_id'],
    label: 'Pickings',
  },
  stockMove: {
    model: 'stock.move',
    fields: ['product_id', 'product_uom_qty', 'location_id', 'location_dest_id', 'date', 'state', 'origin'],
    label: 'Stock Moves',
  },
  stockQuant: {
    model: 'stock.quant',
    fields: ['product_id', 'location_id', 'qty', 'in_date', 'company_id'],
    label: 'Stock Quants',
  },
  product: {
    model: 'product.template',
    fields: ['name', 'type', 'categ_id', 'qty_available', 'virtual_available', 'list_price', 'standard_price'],
    label: 'Products',
  },
  warehouse: {
    model: 'stock.warehouse',
    fields: ['name', 'code', 'partner_id', 'lot_stock_id'],
    label: 'Warehouses',
  },
};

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
    dashboardScenario();              // 25% — open inventory dashboard
  } else if (roll < 0.50) {
    pickingListAndDetailScenario();   // 25% — browse picking list + open detail
  } else if (roll < 0.75) {
    stockDataQueryScenario();         // 25% — query stock/product data
  } else {
    sustainedReadScenario();          // 25% — sustained concurrent reads
  }
}

// =============================================================================
// SCENARIO 1: LOGIN
// =============================================================================

function loginScenario() {
  let success = false;

  group('Inventory - 01 Login', function () {
    const loginPageRes = http.get(`${ODOO_URL}/web/login`, {
      headers: BROWSER_HEADERS,
      tags: { name: 'inv_login_page', module: 'inventory', type: 'auth' },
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
      tags: { name: 'inv_login_submit', module: 'inventory', type: 'auth' },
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
    shortThinkTime();
  });

  return success;
}

// =============================================================================
// SCENARIO 2: INVENTORY DASHBOARD (25%)
// Simulates: user clicks Inventory menu → dashboard kanban loads
// /web#view_type=kanban&model=stock.picking.type&menu_id=170&action=259
// =============================================================================

function dashboardScenario() {
  group('Inventory - 02 Dashboard', function () {
    const action = INVENTORY_ACTIONS.dashboard;

    // Step 1: Load action 259 definition
    const actionRes = odooLoadAction(action.actionId, {
      name: 'inv_load_action_259',
      module: 'inventory',
      type: 'action',
    });

    check(actionRes, {
      'dashboard action: loads':      (r) => r.status === 200,
      'dashboard action: valid JSON': (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
    });

    dashboardTime.add(actionRes.timings.duration);

    shortThinkTime();

    // Step 2: Load picking types data (kanban cards)
    const pickingTypeRes = odooSearchRead(
      action.model,
      [],
      STOCK_MODELS.pickingType.fields,
      80,
      {
        name: 'inv_picking_types_kanban',
        module: 'inventory',
        type: 'report',
        report: 'dashboard_picking_types',
      }
    );

    const typesOk = check(pickingTypeRes, {
      'picking types: loads':       (r) => r.status === 200,
      'picking types: valid JSON':  (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'picking types: no error':    (r) => { try { return !JSON.parse(r.body).error; } catch (e) { return false; } },
      'picking types: time < 5s':   (r) => r.timings.duration < 5000,
    });

    dashboardTime.add(pickingTypeRes.timings.duration);
    reportErrors.add(!typesOk);
    if (typesOk) successfulReports.add(1);

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 3: PICKING LIST + DETAIL (25%)
// Simulates: user clicks a picking type → list view → clicks a picking → detail
// /web#min=1&limit=80&view_type=list&model=stock.picking&action=264&active_id=6
// /web#id=134593&view_type=form&model=stock.picking&action=264&active_id=6
// =============================================================================

function pickingListAndDetailScenario() {
  group('Inventory - 03 Picking List & Detail', function () {
    const listAction = INVENTORY_ACTIONS.pickingList;

    // Step 1: Load action 264 definition
    const actionRes = odooLoadAction(listAction.actionId, {
      name: 'inv_load_action_264',
      module: 'inventory',
      type: 'action',
    });

    check(actionRes, {
      'picking action: loads': (r) => r.status === 200,
    });

    shortThinkTime();

    // Step 2: Search picking list (like the list view)
    const listRes = odooSearchRead(
      listAction.model,
      [],
      STOCK_MODELS.picking.fields,
      80,
      {
        name: 'inv_picking_list',
        module: 'inventory',
        type: 'report',
        report: 'picking_list',
      }
    );

    const listOk = check(listRes, {
      'picking list: loads':       (r) => r.status === 200,
      'picking list: valid JSON':  (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'picking list: no error':    (r) => { try { return !JSON.parse(r.body).error; } catch (e) { return false; } },
      'picking list: time < 5s':   (r) => r.timings.duration < 5000,
    });

    pickingListTime.add(listRes.timings.duration);
    reportErrors.add(!listOk);
    if (listOk) successfulReports.add(1);

    thinkTime();

    // Step 3: Open a detail record (form view)
    if (listOk) {
      try {
        const data = JSON.parse(listRes.body);
        if (data.result && data.result.length > 0) {
          // Pick a random record from results
          const randomIdx = Math.floor(Math.random() * Math.min(data.result.length, 10));
          const recordId = data.result[randomIdx].id;

          const detailRes = odooRead(
            listAction.model,
            [recordId],
            STOCK_MODELS.picking.fields,
            {
              name: `inv_picking_detail_${recordId}`,
              module: 'inventory',
              type: 'detail',
              report: 'picking_detail',
            }
          );

          const detailOk = check(detailRes, {
            'picking detail: loads':       (r) => r.status === 200,
            'picking detail: valid JSON':  (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
            'picking detail: time < 5s':   (r) => r.timings.duration < 5000,
          });

          pickingDetailTime.add(detailRes.timings.duration);
          reportErrors.add(!detailOk);
          if (detailOk) successfulReports.add(1);

          // Also load related stock moves for this picking
          const movesRes = odooSearchRead(
            'stock.move',
            [['picking_id', '=', recordId]],
            STOCK_MODELS.stockMove.fields,
            80,
            {
              name: `inv_picking_moves_${recordId}`,
              module: 'inventory',
              type: 'detail',
              report: 'picking_moves',
            }
          );

          check(movesRes, {
            'picking moves: loads': (r) => r.status === 200,
          });

          pickingDetailTime.add(movesRes.timings.duration);
        }
      } catch (e) {
        // Skip detail if parse fails
      }
    }

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 4: STOCK DATA QUERIES (25%)
// Query stock quants, products, warehouses, stock moves
// =============================================================================

function stockDataQueryScenario() {
  group('Inventory - 04 Stock Data Queries', function () {
    // Query 1: Stock on hand (quants)
    const quantRes = odooSearchRead(
      STOCK_MODELS.stockQuant.model,
      [['qty', '>', 0]],
      STOCK_MODELS.stockQuant.fields,
      100,
      {
        name: 'inv_stock_quants',
        module: 'inventory',
        type: 'report',
        report: 'stock_on_hand',
      }
    );

    const quantOk = check(quantRes, {
      'stock quants: loads':      (r) => r.status === 200,
      'stock quants: valid JSON': (r) => { try { JSON.parse(r.body); return true; } catch (e) { return false; } },
      'stock quants: time < 5s':  (r) => r.timings.duration < 5000,
    });

    stockQueryTime.add(quantRes.timings.duration);
    reportErrors.add(!quantOk);
    if (quantOk) successfulReports.add(1);

    thinkTime();

    // Query 2: Products
    const productRes = odooSearchRead(
      STOCK_MODELS.product.model,
      [],
      STOCK_MODELS.product.fields,
      80,
      {
        name: 'inv_products',
        module: 'inventory',
        type: 'report',
        report: 'products',
      }
    );

    check(productRes, {
      'products: loads':      (r) => r.status === 200,
      'products: time < 5s':  (r) => r.timings.duration < 5000,
    });

    stockQueryTime.add(productRes.timings.duration);

    thinkTime();

    // Query 3: Recent stock moves (done)
    const movesRes = odooSearchRead(
      STOCK_MODELS.stockMove.model,
      [['state', '=', 'done']],
      STOCK_MODELS.stockMove.fields,
      100,
      {
        name: 'inv_stock_moves_done',
        module: 'inventory',
        type: 'report',
        report: 'done_moves',
      }
    );

    check(movesRes, {
      'done moves: loads':      (r) => r.status === 200,
      'done moves: time < 5s':  (r) => r.timings.duration < 5000,
    });

    stockQueryTime.add(movesRes.timings.duration);

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 5: SUSTAINED READ LOAD (25%)
// Cycle through multiple queries — sustained pressure
// =============================================================================

function sustainedReadScenario() {
  group('Inventory - 05 Sustained Read Load', function () {
    const models = [
      STOCK_MODELS.picking,
      STOCK_MODELS.stockQuant,
      STOCK_MODELS.stockMove,
      STOCK_MODELS.product,
    ];

    const repeatCount = Math.floor(Math.random() * 3) + 3; // 3-5 reads

    for (let i = 0; i < repeatCount; i++) {
      const model = models[i % models.length];

      const res = odooSearchRead(
        model.model,
        [],
        model.fields,
        80,
        {
          name: `inv_sustained_${model.label.toLowerCase().replace(/[\s/()]/g, '_')}_${i}`,
          module: 'inventory',
          type: 'report',
          scenario: 'sustained_read',
          iteration: String(i),
        }
      );

      const success = check(res, {
        [`sustained ${model.label} #${i + 1}: loads`]:     (r) => r.status === 200,
        [`sustained ${model.label} #${i + 1}: time < 5s`]: (r) => r.timings.duration < 5000,
      });

      stockQueryTime.add(res.timings.duration);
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
  console.log(`  ODOO INVENTORY MODULE TEST — ${testPhase.toUpperCase()} PHASE`);
  console.log(`  Target: ${ODOO_URL}`);
  console.log(`  Database: ${CONFIG.odoo.database}`);
  console.log(`  User: ${CONFIG.odoo.username}`);
  console.log(`  Dashboard Action ID: ${INVENTORY_ACTIONS.dashboard.actionId}`);
  console.log(`  Picking Action ID: ${INVENTORY_ACTIONS.pickingList.actionId}`);
  console.log(`  Started: ${new Date().toISOString()}`);
  console.log(`${'='.repeat(70)}\n`);

  const healthCheck = http.get(`${ODOO_URL}/web/login`, {
    tags: { name: 'setup_health_check' },
    timeout: '15s',
  });

  const isUp = check(healthCheck, {
    'SETUP: Odoo is reachable': (r) => r.status === 200,
  });

  if (!isUp) {
    console.error(`❌ Odoo at ${ODOO_URL} is not reachable!`);
  }

  return { startTime: Date.now() };
}

export function teardown(data) {
  const elapsed = ((Date.now() - data.startTime) / 1000 / 60).toFixed(1);
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  INVENTORY TEST COMPLETED`);
  console.log(`  Duration: ${elapsed} minutes`);
  console.log(`${'='.repeat(70)}\n`);
}
