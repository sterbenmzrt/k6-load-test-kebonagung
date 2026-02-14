# K6 Load Testing Scripts — PT. Kebonagung

> Benchmark & Load Testing Services untuk `ptkebonagung.com` dan `odoo.ptkebonagung.com`
> (Odoo Community v10 — Accounting & Inventory Modules)

---

## 📋 Prerequisites

### 1. Install k6

```powershell
# Windows (via winget)
winget install k6 --source winget

# ATAU via Chocolatey
choco install k6

# Verifikasi instalasi
k6 version
```

### 2. Pastikan Akses Network

- **IP whitelisting** sudah dilakukan di firewall/WAF target
- **Koneksi ke target** sudah diverifikasi:
  - `https://ptkebonagung.com` (public website)
  - `https://odoo.ptkebonagung.com` (Odoo)

### 3. Server Monitoring (opsional, untuk monitoring selama test)

SSH access ke server untuk monitoring CPU/Memory/Disk:

```bash
# Server Odoo Service
ssh sitespirit@192.168.30.11

# Server DB Odoo
ssh sitespirit@192.168.30.23

# Monitor CPU/Memory real-time
htop
# atau
vmstat 1
# atau
top -bn1 | head -20
```

---

## 📁 Project Structure

```
k6-tests/
├── config.js                      # Shared config, credentials, thresholds
├── 01-public-website-test.js      # Homepage Lighthouse-style audit
├── 02-odoo-accounting-test.js     # Odoo Accounting module
├── 03-odoo-inventory-test.js      # Odoo Inventory module
├── 04-combined-load-test.js       # All modules combined (35 min)
├── 05-endurance-test.js           # Soak test (2-8 hours)
└── README.md                      # This file
```

---

## 🚀 Step-by-Step Execution Guide

### ⚡ STEP 0: Smoke Test (Verifikasi Konektivitas)

Jalankan dulu dengan 1 VU selama 10 detik untuk pastikan semua koneksi OK:

```powershell
cd d:\Kebonagung\k6-tests

# Test 1: Public website reachable?
k6 run --vus 1 --duration 10s 01-public-website-test.js

# Test 2: Odoo login works?
k6 run --vus 1 --duration 10s 02-odoo-accounting-test.js

# Test 3: Odoo inventory accessible?
k6 run --vus 1 --duration 10s 03-odoo-inventory-test.js
```

> ✅ Jika semua smoke test **PASSED**, lanjut ke Step 1.
> ❌ Jika ada yang **FAILED**, periksa output error dan sesuaikan config.

---

### 📊 STEP 1: Baseline Performance Test (Day 2)

Tujuan: Ukur performa dasar dengan 1-5 concurrent users.

```powershell
# 1a. Homepage baseline (~10 menit)
k6 run -e TEST_PHASE=baseline 01-public-website-test.js

# 1b. Accounting module baseline (~10 menit)
k6 run -e TEST_PHASE=baseline 02-odoo-accounting-test.js

# 1c. Inventory module baseline (~10 menit)
k6 run -e TEST_PHASE=baseline 03-odoo-inventory-test.js
```

**Output yang diperhatikan:**

- Response time p50, p95, p99
- Error rate (harus < 1%)
- TTFB untuk homepage
- Catat sebagai benchmark awal

---

### 📈 STEP 2: Incremental Load Test (Day 2-3)

Tujuan: Naikkan beban bertahap 10 → 25 → 50 → 100 → 150 → 200 VUs.

```powershell
# 2a. Homepage load test (~35 menit)
k6 run -e TEST_PHASE=load 01-public-website-test.js

# 2b. Accounting load test (~35 menit)
k6 run -e TEST_PHASE=load 02-odoo-accounting-test.js

# 2c. Inventory load test (~35 menit)
k6 run -e TEST_PHASE=load 03-odoo-inventory-test.js
```

**Yang dicari:**

- Di berapa VU performa mulai degradasi?
- Error rate naik di titik mana?
- Response time trend dari 10 → 200 VUs

---

### 🔥 STEP 3: Stress Test (Day 3)

Tujuan: Push beyond 200 VUs, cari breaking point.

```powershell
# 3a. Homepage stress (~23 menit)
k6 run -e TEST_PHASE=stress 01-public-website-test.js

# 3b. Accounting stress (~23 menit)
k6 run -e TEST_PHASE=stress 02-odoo-accounting-test.js

# 3c. Inventory stress (~23 menit)
k6 run -e TEST_PHASE=stress 03-odoo-inventory-test.js
```

> ⚠️ **MONITOR SERVER** selama stress test! SSH ke server dan pantau CPU/Memory.
> Script akan auto-abort jika p99 > 30s atau error rate > 50%.

---

### 🔄 STEP 4: Combined Full Load Test (Day 3)

Tujuan: Simulasi semua module bersamaan dengan full load pattern.

```powershell
# Combined test (~35 menit)
# 30% Public | 35% Accounting | 35% Inventory
k6 run 04-combined-load-test.js
```

---

### ⏳ STEP 5: Endurance / Soak Test (Day 4)

Tujuan: Deteksi memory leak, resource exhaustion, degradasi jangka panjang.

```powershell
# Endurance 2 jam
k6 run -e DURATION=short 05-endurance-test.js

# Endurance 4 jam (jika waktu tersedia)
k6 run -e DURATION=medium 05-endurance-test.js

# Custom VU count (misal 30 VUs selama 2 jam)
k6 run -e DURATION=short -e VU_COUNT=30 05-endurance-test.js
```

> 💡 Jalankan di window off-peak yang sudah disepakati.

---

### 📥 STEP 6: Export Results ke JSON (Day 5 — Analysis)

```powershell
# Buat folder results
mkdir d:\Kebonagung\k6-tests\results

# Re-run dengan JSON output untuk analysis
k6 run --out json=results\baseline-public.json -e TEST_PHASE=baseline 01-public-website-test.js
k6 run --out json=results\baseline-accounting.json -e TEST_PHASE=baseline 02-odoo-accounting-test.js
k6 run --out json=results\baseline-inventory.json -e TEST_PHASE=baseline 03-odoo-inventory-test.js
k6 run --out json=results\combined-load.json 04-combined-load-test.js
```

---

## 📊 Performance KPIs (Target Benchmarks)

| Metric            | Target      | Notes              |
| ----------------- | ----------- | ------------------ |
| Response Time p50 | < 1s        | Median response    |
| Response Time p95 | < 3s        | 95th percentile    |
| Response Time p99 | < 5s        | 99th percentile    |
| Error Rate        | < 1%        | HTTP failures      |
| Throughput        | > 100 req/s | Sustained requests |
| TTFB (homepage)   | < 600ms     | Time to first byte |
| Full page load    | < 3s        | All assets loaded  |

---

## ⚠️ Safety Guardrails

### Auto-Abort

Scripts otomatis berhenti jika:

- **p99 > 30 seconds** (system unresponsive)
- **Error rate > 50%** (system failing)

### Manual Abort

Tekan `Ctrl+C` kapan saja untuk stop test.

### Server Monitoring Selama Test

```bash
# SSH ke Odoo Service Server
ssh sitespirit@192.168.30.11
htop  # atau: vmstat 1

# SSH ke DB Server
ssh sitespirit@192.168.30.23
htop  # atau: watch -n 1 'pg_stat_activity | wc -l'
```

Abort manual jika:

- CPU > 95%
- Memory > 95%
- DB connections > 95%
- Network > 90%

---

## 🔧 Troubleshooting

| Issue                     | Solution                                                          |
| ------------------------- | ----------------------------------------------------------------- |
| `ERRO[0000] login failed` | Cek credentials di `config.js`, pastikan email/password benar     |
| `WARN: TTFB > 5s`         | Server mungkin overhead, kurangi VU count                         |
| `connection refused`      | Pastikan IP whitelisting sudah dilakukan                          |
| `CSRF token not found`    | Odoo mungkin pakai custom login page, adjust regex di `config.js` |
| Script auto-abort         | Cek server resources (CPU/Memory), turunkan max VU                |
