/**
 * ============================================================================
 * K6 SHARED CONFIGURATION
 * PT. Kebonagung - Benchmark & Load Testing Services
 * ============================================================================
 *
 * Shared configuration module for all k6 test scripts.
 * Contains: URLs, credentials, load stages, thresholds, and helper functions.
 *
 * Usage:
 *   import { CONFIG, STAGES, THRESHOLDS, odooLogin, thinkTime } from './config.js';
 * ============================================================================
 */

import http from "k6/http";
import { sleep } from "k6";

// =============================================================================
// BASE CONFIGURATION
// =============================================================================

export const CONFIG = {
  // Target Applications
  urls: {
    publicSite: __ENV.PUBLIC_URL || 'https://ptkebonagung.com',
    odoo:       __ENV.ODOO_URL   || 'https://odoo.ptkebonagung.com',
  },

  // Odoo Credentials
  odoo: {
    database: __ENV.ODOO_DB   || 'kebonagung',
    username: __ENV.ODOO_USER || 'devops.sitespirit@gmail.com',
    password: __ENV.ODOO_PASS || '@Devops321#@!',
  },

  // Server Monitoring (SSH access — for reference, not used by k6 directly)
  servers: {
    odooService: { host: '192.168.30.11', user: 'sitespirit', pass: 'sitespiritxkba@2609381209381203' },
    odooDb:      { host: '192.168.30.23', user: 'sitespirit', pass: 'sitespiritxkba@26210938129038901238' },
  },

  // Think time range (seconds) - simulates realistic user behavior
  thinkTime: {
    min: 1,
    max: 5,
  },

  // Request timeout (milliseconds)
  timeout: '60s',
};

// =============================================================================
// LOAD PATTERN STAGES (per Technical Proposal Section 3)
// =============================================================================

export const STAGES = {
  // Phase 1: Baseline Performance Test (1-5 VUs)
  baseline: [
    { duration: "1m", target: 1 },
    { duration: "3m", target: 5 },
    { duration: "5m", target: 5 }, // sustain baseline
    { duration: "1m", target: 0 }, // cool-down
  ],

  // Phase 2: Incremental Load Test (10 → 25 → 50 → 100 → 150 → 200 VUs)
  incrementalLoad: [
    { duration: "2m", target: 10 },
    { duration: "3m", target: 10 }, // hold at 10
    { duration: "2m", target: 25 },
    { duration: "3m", target: 25 }, // hold at 25
    { duration: "2m", target: 50 },
    { duration: "3m", target: 50 }, // hold at 50
    { duration: "2m", target: 100 },
    { duration: "3m", target: 100 }, // hold at 100
    { duration: "2m", target: 150 },
    { duration: "3m", target: 150 }, // hold at 150
    { duration: "2m", target: 200 },
    { duration: "5m", target: 200 }, // hold at 200
    { duration: "3m", target: 0 }, // cool-down
  ],

  // Phase 3: Stress Test (200+ VUs - beyond normal capacity)
  stress: [
    { duration: "2m", target: 50 }, // warm-up
    { duration: "3m", target: 100 },
    { duration: "5m", target: 200 },
    { duration: "5m", target: 300 }, // beyond expected capacity
    { duration: "5m", target: 400 }, // extreme stress
    { duration: "3m", target: 0 }, // cool-down
  ],

  // Phase 4: Endurance / Soak Test (stable load for 2-8 hours)
  endurance: {
    short: [
      // 2 hours
      { duration: "5m", target: 50 }, // ramp-up
      { duration: "110m", target: 50 }, // sustained
      { duration: "5m", target: 0 }, // cool-down
    ],
    medium: [
      // 4 hours
      { duration: "5m", target: 50 },
      { duration: "230m", target: 50 },
      { duration: "5m", target: 0 },
    ],
    long: [
      // 8 hours
      { duration: "5m", target: 50 },
      { duration: "470m", target: 50 },
      { duration: "5m", target: 0 },
    ],
  },

  // Combined Full Load Pattern (per Proposal Section 3 - Total ~35 min)
  fullLoadPattern: [
    { duration: "2m", target: 10 }, // Ramp-up: 0 → 10 VUs
    { duration: "5m", target: 10 }, // Baseline: hold 10 VUs
    { duration: "15m", target: 200 }, // Peak Load: 10 → 200 VUs
    { duration: "10m", target: 200 }, // Sustained Peak: hold 200 VUs
    { duration: "3m", target: 0 }, // Cool-down: 200 → 0 VUs
  ],
};

// =============================================================================
// PERFORMANCE THRESHOLDS & KPIs (per Technical Proposal Section 4)
// =============================================================================

export const THRESHOLDS = {
  // Standard thresholds for all tests
  standard: {
    http_req_duration: [
      { threshold: "p(50)<1000", abortOnFail: false }, // p50 < 1s
      { threshold: "p(95)<3000", abortOnFail: false }, // p95 < 3s
      { threshold: "p(99)<5000", abortOnFail: false }, // p99 < 5s
    ],
    http_req_failed: ["rate<0.01"], // Error rate < 1%
    http_reqs: ["rate>100"], // Throughput > 100 req/s
  },

  // Abort thresholds (per Proposal Section 6 - Testing Guardrails)
  abort: {
    http_req_duration: ["p(99)<30000"], // abort if p99 > 30s (system unresponsive)
    http_req_failed: ["rate<0.50"], // abort if error rate > 50%
  },

  // Per-module custom thresholds
  accounting: {
    "http_req_duration{module:accounting}": [
      { threshold: "p(50)<1000", abortOnFail: false },
      { threshold: "p(95)<3000", abortOnFail: false },
      { threshold: "p(99)<5000", abortOnFail: false },
    ],
    "http_req_duration{type:report}": [
      { threshold: "p(95)<5000", abortOnFail: false }, // reports can be slower
    ],
  },

  inventory: {
    "http_req_duration{module:inventory}": [
      { threshold: "p(50)<1000", abortOnFail: false },
      { threshold: "p(95)<3000", abortOnFail: false },
      { threshold: "p(99)<5000", abortOnFail: false },
    ],
    "http_req_duration{type:report}": [
      { threshold: "p(95)<5000", abortOnFail: false },
    ],
  },
};

// =============================================================================
// ODOO SPECIFIC CONSTANTS (based on real Odoo URL paths)
// =============================================================================

export const ODOO_PATHS = {
  // API Endpoints
  login:       '/web/login',
  web:         '/web',
  sessionInfo: '/web/session/get_session_info',
  dataset:     '/web/dataset/call_kw',
  actionLoad:  '/web/action/load',
  searchRead:  '/web/dataset/search_read',
};

// Accounting actions (from actual Odoo URLs)
export const ACCOUNTING_ACTIONS = {
  // Dashboard: /web#view_type=kanban&model=account.journal&menu_id=128&action=207
  dashboard: { actionId: 207, model: 'account.journal', menuId: 128, viewType: 'kanban' },
  // Reports/Reconciliation: /web#action=bank_statement_reconciliation_view&active_id=21
  reconciliation: { actionId: 'bank_statement_reconciliation_view', activeId: 21 },
};

// Inventory actions (from actual Odoo URLs)
export const INVENTORY_ACTIONS = {
  // Dashboard: /web#view_type=kanban&model=stock.picking.type&menu_id=170&action=259
  dashboard: { actionId: 259, model: 'stock.picking.type', menuId: 170, viewType: 'kanban' },
  // List: /web#min=1&limit=80&view_type=list&model=stock.picking&action=264&active_id=6
  pickingList: { actionId: 264, model: 'stock.picking', activeId: 6, viewType: 'list' },
  // Detail: /web#id=134593&view_type=form&model=stock.picking&action=264&active_id=6
  pickingDetail: { actionId: 264, model: 'stock.picking', activeId: 6, viewType: 'form' },
};

// Public website pages
export const PUBLIC_PAGES = [
  { path: '/',                          label: 'Homepage' },
  { path: '/produk/',                   label: 'Produk' },
  { path: '/tentang-pg-kebon-agung/',   label: 'Tentang PG Kebon Agung' },
  { path: '/tentang-pg-trangkil/',      label: 'Tentang PG Trangkil' },
  { path: '/gcg/',                      label: 'GCG' },
];

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

/**
 * Simulate realistic user think time
 * Uses random duration between min and max from config
 */
export function thinkTime() {
  const min = CONFIG.thinkTime.min;
  const max = CONFIG.thinkTime.max;
  sleep(Math.random() * (max - min) + min);
}

/**
 * Short think time for rapid interactions (e.g., clicking between tabs)
 */
export function shortThinkTime() {
  sleep(Math.random() * 1.5 + 0.5); // 0.5s - 2s
}

/**
 * Login to Odoo and return session cookies
 * @returns {object} - HTTP response with session cookies
 */
export function odooLogin() {
  const loginUrl = `${CONFIG.urls.odoo}/web/login`;

  // Step 1: GET login page to get CSRF token
  const loginPage = http.get(loginUrl, {
    tags: { name: "odoo_login_page", module: "auth" },
    timeout: CONFIG.timeout,
  });

  // Extract CSRF token from login page
  const csrfMatch = loginPage.body.match(/name="csrf_token"\s+value="([^"]+)"/);
  const csrf = csrfMatch ? csrfMatch[1] : "";

  // Step 2: POST login credentials
  const loginPayload = {
    login: CONFIG.odoo.username,
    password: CONFIG.odoo.password,
    csrf_token: csrf,
    db: CONFIG.odoo.database,
  };

  const loginRes = http.post(loginUrl, loginPayload, {
    tags: { name: "odoo_login_submit", module: "auth" },
    timeout: CONFIG.timeout,
    redirects: 5,
  });

  return loginRes;
}

/**
 * Make Odoo JSON-RPC call
 * @param {string} url - Full URL endpoint
 * @param {object} params - JSON-RPC params
 * @param {object} tags - k6 tags for the request
 * @returns {object} - HTTP response
 */
export function odooJsonRpc(url, params, tags = {}) {
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    method: "call",
    id: Math.floor(Math.random() * 1000000),
    params: params,
  });

  return http.post(url, payload, {
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    tags: tags,
    timeout: CONFIG.timeout,
  });
}

/**
 * Odoo search_read via JSON-RPC (most common read operation)
 * @param {string} model - Odoo model name (e.g., 'account.move')
 * @param {array} domain - Search domain filters
 * @param {array} fields - Fields to read
 * @param {number} limit - Max records
 * @param {object} tags - k6 tags
 * @returns {object} - HTTP response
 */
export function odooSearchRead(
  model,
  domain = [],
  fields = [],
  limit = 80,
  tags = {},
) {
  const url = `${CONFIG.urls.odoo}/web/dataset/call_kw`;
  const params = {
    model: model,
    method: "search_read",
    args: [domain],
    kwargs: {
      fields: fields,
      limit: limit,
      offset: 0,
      context: { lang: "en_US", tz: "Asia/Jakarta" },
    },
  };

  return odooJsonRpc(url, params, tags);
}

/**
 * Load an Odoo action by ID (simulates browser navigation)
 * This is what the browser calls when you click a menu item
 * @param {number|string} actionId - Odoo action ID
 * @param {object} tags - k6 tags
 * @returns {object} - HTTP response
 */
export function odooLoadAction(actionId, tags = {}) {
  const url = `${CONFIG.urls.odoo}/web/action/load`;
  const params = { action_id: actionId };
  return odooJsonRpc(url, params, tags);
}

/**
 * Read specific records by ID (simulates opening a form/detail view)
 * @param {string} model - Odoo model name
 * @param {array} ids - Record IDs to read
 * @param {array} fields - Fields to read
 * @param {object} tags - k6 tags
 * @returns {object} - HTTP response
 */
export function odooRead(model, ids, fields = [], tags = {}) {
  const url = `${CONFIG.urls.odoo}/web/dataset/call_kw`;
  const params = {
    model: model,
    method: 'read',
    args: [ids],
    kwargs: {
      fields: fields,
      context: { lang: 'en_US', tz: 'Asia/Jakarta' },
    },
  };
  return odooJsonRpc(url, params, tags);
}

/**
 * Standard HTTP headers for browser-like requests
 */
export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
  "Accept-Encoding": "gzip, deflate, br",
  Connection: "keep-alive",
};
