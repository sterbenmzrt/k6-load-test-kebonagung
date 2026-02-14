/**
 * ============================================================================
 * SCRIPT 01: PUBLIC WEBSITE PERFORMANCE TEST
 * PT. Kebonagung - https://ptkebonagung.com
 * ============================================================================
 *
 * Fokus pada 5 halaman utama:
 *   1. Homepage        — https://ptkebonagung.com/
 *   2. Produk          — https://ptkebonagung.com/produk/
 *   3. Tentang PG KA   — https://ptkebonagung.com/tentang-pg-kebon-agung/
 *   4. Tentang PG T    — https://ptkebonagung.com/tentang-pg-trangkil/
 *   5. GCG             — https://ptkebonagung.com/gcg/
 *
 * Metrics: TTFB, page load time, static asset delivery, page weight
 *
 * Usage:
 *   k6 run -e TEST_PHASE=baseline 01-public-website-test.js
 *   k6 run -e TEST_PHASE=load    01-public-website-test.js
 *   k6 run -e TEST_PHASE=stress  01-public-website-test.js
 * ============================================================================
 */

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import {
  CONFIG, STAGES, PUBLIC_PAGES,
  thinkTime, shortThinkTime, BROWSER_HEADERS,
} from './config.js';

// =============================================================================
// CUSTOM METRICS
// =============================================================================

const ttfb             = new Trend('page_ttfb',           true);
const pageLoadTime     = new Trend('page_load_time',      true);
const assetLoadTime    = new Trend('asset_load_time',      true);
const totalPageWeight  = new Trend('total_page_weight',    false);
const pageErrors       = new Rate('page_error_rate');
const successfulLoads  = new Counter('successful_page_loads');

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
    'page_ttfb':           ['p(50)<600', 'p(95)<1500'],
    'page_load_time':      ['p(50)<1000', 'p(95)<3000'],
    'page_error_rate':     ['rate<0.01'],
    'http_req_duration':   ['p(50)<1000', 'p(95)<3000', 'p(99)<5000'],
    'http_req_failed':     ['rate<0.01'],

    // Abort if unresponsive
    'http_req_duration': [{ threshold: 'p(99)<30000', abortOnFail: true, delayAbortEval: '30s' }],
  },

  tags: {
    testType: 'public-website',
    phase: testPhase,
  },
};

// =============================================================================
// CONSTANTS
// =============================================================================

const BASE_URL = CONFIG.urls.publicSite;

// =============================================================================
// MAIN TEST FUNCTION
// =============================================================================

export default function () {
  const roll = Math.random();

  if (roll < 0.40) {
    fullPageAudit();          // 40% — pick a page, load HTML + assets
  } else if (roll < 0.70) {
    multiPageBrowsing();      // 30% — visit 2-3 pages sequentially
  } else {
    concurrentPageHits();     // 30% — rapid HTML-only hits on all 5 pages
  }
}

// =============================================================================
// SCENARIO 1: FULL PAGE AUDIT (40%)
// Load HTML + CSS + JS + Images for one random page
// =============================================================================

function fullPageAudit() {
  const page = PUBLIC_PAGES[Math.floor(Math.random() * PUBLIC_PAGES.length)];
  const pageUrl = `${BASE_URL}${page.path}`;

  group(`01 - Full Audit: ${page.label}`, function () {
    const startTime = Date.now();
    let totalBytes = 0;

    // Load HTML
    const htmlRes = http.get(pageUrl, {
      headers: BROWSER_HEADERS,
      tags: { name: `page_${page.label}`, type: 'document', page: page.label },
      timeout: CONFIG.timeout,
    });

    const htmlOk = check(htmlRes, {
      [`${page.label}: status 200`]:    (r) => r.status === 200,
      [`${page.label}: has body`]:      (r) => r.body && r.body.length > 0,
      [`${page.label}: TTFB < 1.5s`]:  (r) => r.timings.waiting < 1500,
      [`${page.label}: load < 3s`]:    (r) => r.timings.duration < 3000,
    });

    ttfb.add(htmlRes.timings.waiting);
    pageLoadTime.add(htmlRes.timings.duration);
    totalBytes += (htmlRes.body ? htmlRes.body.length : 0);

    if (!htmlOk || !htmlRes.body) {
      pageErrors.add(true);
      return;
    }

    const body = htmlRes.body;

    // Load CSS files
    const cssUrls = extractUrls(body, /href="([^"]*\.css[^"]*)"/gi);
    for (const url of cssUrls.slice(0, 10)) {
      const res = http.get(resolveUrl(url, BASE_URL), {
        headers: BROWSER_HEADERS,
        tags: { name: 'css_asset', type: 'asset', asset: 'css', page: page.label },
        timeout: CONFIG.timeout,
      });
      assetLoadTime.add(res.timings.duration);
      totalBytes += (res.body ? res.body.length : 0);
    }

    // Load JS files
    const jsUrls = extractUrls(body, /src="([^"]*\.js[^"]*)"/gi);
    for (const url of jsUrls.slice(0, 10)) {
      const res = http.get(resolveUrl(url, BASE_URL), {
        headers: BROWSER_HEADERS,
        tags: { name: 'js_asset', type: 'asset', asset: 'js', page: page.label },
        timeout: CONFIG.timeout,
      });
      assetLoadTime.add(res.timings.duration);
      totalBytes += (res.body ? res.body.length : 0);
    }

    // Load Images
    const imgUrls = extractUrls(body, /src="([^"]*\.(png|jpg|jpeg|gif|svg|webp|ico)[^"]*)"/gi);
    for (const url of imgUrls.slice(0, 15)) {
      const res = http.get(resolveUrl(url, BASE_URL), {
        headers: BROWSER_HEADERS,
        tags: { name: 'image_asset', type: 'asset', asset: 'image', page: page.label },
        timeout: CONFIG.timeout,
      });
      assetLoadTime.add(res.timings.duration);
      totalBytes += (res.body ? res.body.length : 0);
    }

    totalPageWeight.add(totalBytes);
    pageErrors.add(false);
    successfulLoads.add(1);

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 2: MULTI-PAGE BROWSING (30%)
// Visit 2-3 pages sequentially (simulates user navigation)
// =============================================================================

function multiPageBrowsing() {
  group('02 - Multi-Page Browsing', function () {
    // Shuffle pages and pick 2-3
    const shuffled = PUBLIC_PAGES.slice().sort(() => 0.5 - Math.random());
    const pagesToVisit = shuffled.slice(0, Math.floor(Math.random() * 2) + 2);

    for (const page of pagesToVisit) {
      const pageUrl = `${BASE_URL}${page.path}`;

      const res = http.get(pageUrl, {
        headers: BROWSER_HEADERS,
        tags: { name: `browse_${page.label}`, type: 'document', page: page.label, scenario: 'browsing' },
        timeout: CONFIG.timeout,
      });

      const success = check(res, {
        [`browse ${page.label}: status 200`]:   (r) => r.status === 200,
        [`browse ${page.label}: TTFB < 1.5s`]:  (r) => r.timings.waiting < 1500,
        [`browse ${page.label}: load < 3s`]:    (r) => r.timings.duration < 3000,
      });

      ttfb.add(res.timings.waiting);
      pageLoadTime.add(res.timings.duration);
      pageErrors.add(!success);
      if (success) successfulLoads.add(1);

      // Think time between pages (user reads content)
      shortThinkTime();
    }

    thinkTime();
  });
}

// =============================================================================
// SCENARIO 3: CONCURRENT PAGE HITS (30%)
// Rapid HTML-only hits on all 5 pages (simulates heavy traffic)
// =============================================================================

function concurrentPageHits() {
  group('03 - Concurrent Page Hits', function () {
    for (const page of PUBLIC_PAGES) {
      const pageUrl = `${BASE_URL}${page.path}`;

      const res = http.get(pageUrl, {
        headers: BROWSER_HEADERS,
        tags: { name: `concurrent_${page.label}`, type: 'document', page: page.label, scenario: 'concurrent' },
        timeout: CONFIG.timeout,
      });

      const success = check(res, {
        [`hit ${page.label}: status 200`]:  (r) => r.status === 200,
        [`hit ${page.label}: TTFB < 1s`]:   (r) => r.timings.waiting < 1000,
      });

      ttfb.add(res.timings.waiting);
      pageLoadTime.add(res.timings.duration);
      pageErrors.add(!success);
      if (success) successfulLoads.add(1);

      // Very short pause between hits
      sleep(0.3);
    }

    thinkTime();
  });
}

// =============================================================================
// HELPERS
// =============================================================================

function extractUrls(body, pattern) {
  const matches = body.match(pattern) || [];
  return matches.map(m => {
    const capture = m.match(/(?:href|src)="([^"]*)"/i);
    return capture ? capture[1] : null;
  }).filter(u => u && !u.startsWith('data:'));
}

function resolveUrl(url, base) {
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('//')) return 'https:' + url;
  if (url.startsWith('/')) return base + url;
  return base + '/' + url;
}

// =============================================================================
// LIFECYCLE HOOKS
// =============================================================================

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  PUBLIC WEBSITE TEST — ${testPhase.toUpperCase()} PHASE`);
  console.log(`  Target: ${BASE_URL}`);
  console.log(`  Pages: ${PUBLIC_PAGES.map(p => p.label).join(', ')}`);
  console.log(`  Started: ${new Date().toISOString()}`);
  console.log(`${'='.repeat(70)}\n`);

  // Health check all 5 pages
  for (const page of PUBLIC_PAGES) {
    const res = http.get(`${BASE_URL}${page.path}`, {
      tags: { name: 'health_check' },
      timeout: '10s',
    });
    const ok = res.status === 200 || res.status === 301 || res.status === 302;
    console.log(`  ${ok ? '✅' : '❌'} ${page.label} (${page.path}) — status: ${res.status}, TTFB: ${res.timings.waiting.toFixed(0)}ms`);
  }

  return { startTime: Date.now() };
}

export function teardown(data) {
  const elapsed = ((Date.now() - data.startTime) / 1000 / 60).toFixed(1);
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  PUBLIC WEBSITE TEST COMPLETED`);
  console.log(`  Duration: ${elapsed} minutes`);
  console.log(`${'='.repeat(70)}\n`);
}
