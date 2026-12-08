# Keputusan Phase 3 — Otomasi Pipeline Insiden, LLM Hermes, & Kesiapan Produksi

Tanggal: 2026-12-08

Dokumen ini mencatat keputusan lanjutan setelah seluruh target Phase 2 (Sprint 1–7) selesai, serta menutup celah hasil audit terhadap `docs/decisions/2026-12-08-observability-platform-decisions.md` dan `docs/decisions/2026-12-08-observability-platform-architecture.md` agar setiap pekerjaan di Phase 3 tetap dapat diaudit dan di-trace.

## 1. Konteks & Hasil Audit Phase 2
Phase 2 sudah memenuhi seluruh exit criteria MVP (collector Linux, ingest terautentikasi, PostgreSQL, dashboard engineer tanpa Grafana, Hermes context-aware, approval Telegram, eksekusi whitelist non-shell, audit trail, dan E2E flow). Namun audit dokumen arsitektur menemukan 4 peningkatan yang perlu diselesaikan agar sistem siap dipakai operasional harian:

1. **Pemicu alur insiden masih manual di beberapa transisi:** saat `alert.opened` muncul, engineer masih harus memicu analisis Hermes, permintaan approval Telegram, dan antrean eksekusi satu per satu.
2. **Hermes masih rule-based murni:** belum memiliki adapter LLM yang bisa memberikan diagnosis lebih kontekstual saat diaktifkan, sementara fallback deterministik tetap dibutuhkan.
3. **Pemetaan aksi `scale_service` / `clear_queue` / `toggle_mode` masih statis ke `systemctl`:** di VM nyata, setiap service kadang membutuhkan perintah whitelist yang berbeda (mis. clear cache queue atau reload worker) tanpa membuka celah command bebas.
4. **Packaging deploy & pemeliharaan DB belum ada:** belum tersedia `Dockerfile`, `docker-compose.yml` dengan TLS reverse proxy, endpoint readiness `/healthz` & `/readyz`, maupun pruning retensi metrik PostgreSQL.

## 2. Keputusan Teknis Phase 3
- **Pipeline Insiden Otomatis sampai Gerbang Approval (Sprint 8):**
  - Saat alert baru dibuka (`alert.opened`), backend dapat menjalankan analisis Hermes dan mengirim permintaan approval ke Telegram secara otomatis (dengan deduplikasi per alert/analysis agar tidak spam).
  - Setelah manusia mengirim `approve`, eksekusi whitelist otomatis masuk antrean (`remediation_executions`) untuk diambil collector.
  - Tetap dapat dimatikan/diatur lewat flag konfigurasi (`AUTO_ANALYZE_ON_ALERT`, `AUTO_EXECUTE_ON_APPROVAL`) agar perilaku aman dan terprediksi.
- **Adapter LLM Pluggable + Fallback Deterministik (Sprint 9):**
  - `hermes.js` mendukung provider LLM eksternal (berbasis `HERMES_LLM_API_KEY` / endpoint konfigurabel) untuk menyusun diagnosis dari `buildHermesContext`.
  - Output LLM **wajib** divalidasi secara ketat: `recommendedAction` harus `null` atau anggota `WHITELIST_ACTIONS`. Output di luar whitelist atau kegagalan jaringan LLM otomatis jatuh kembali ke analyzer deterministik yang sudah ada.
- **Pemetaan Aksi Whitelist Terkonfigurasi per Service (Sprint 10):**
  - Collector tetap melarang eksekusi shell (`shell: false`, hanya `execFile`).
  - Pemetaan `action -> (binary, args)` dapat dikonfigurasi via file konfigurasi read-only milik root/operator di VM target (`REMEDIATION_MAP_PATH`), tetap melalui validasi strict binary allowlist dan nama service.
- **Hardening Produksi & Retensi Data (Sprint 11):**
  - Menyediakan `Dockerfile` backend, `docker-compose.yml` (PostgreSQL + Backend + Caddy TLS reverse proxy dengan `DASHBOARD_SECURE_COOKIE=true`), endpoint `/healthz` (liveness) & `/readyz` (PostgreSQL check), serta job pruning terukur untuk tabel `metrics` berdasarkan `METRICS_RETENTION_DAYS`.

## 3. Batasan Keamanan (Invariants — Tidak Boleh Dilanggar)
- **Tidak ada eksekusi command bebas / shell:** `execFile` tanpa shell adalah satu-satunya jalur eksekusi.
- **Tidak ada auto-remediation tanpa approval manusia:** semua eksekusi tetap wajib melewati `canExecuteRemediation(approval)` (`status === 'approved'`).
- **Kredensial terpisah:** `METRICS_TOKEN` tidak pernah dikirim ke browser maupun dipakai pada `/api/*`.
- **Audit trail lengkap:** setiap pemicu otomatis (`hermes.analyzed`, `approval.requested`, `remediation.queued`, dll.) dan kegagalan LLM/notifikasi wajib dicatat di `audit_events`.
- **Single-VM metrics-first tetap dijaga:** multi-tenant, traces, dan logs correlation masih tetap di luar lingkup Phase 3 kecuali ada keputusan baru yang eksplisit.

## 4. Matriks Traceability Phase 3

| ID Keputusan | Masalah / Gap dari Audit | Target Sprint | Kriteria Verifikasi |
|---|---|---|---|
| P3-01 | Transisi `Alert -> Hermes -> Approval -> Queue` masih klik manual | Sprint 8 | Tes integrasi PG + E2E membuktikan `alert.opened` memicu Hermes + Telegram tanpa duplikasi, dan `approve` langsung mengantrekan eksekusi |
| P3-02 | Hermes belum terhubung ke LLM opsional | Sprint 9 | Tes unit & PG memverifikasi LLM adapter, penolakan aksi non-whitelist dari output LLM, dan fallback ke rule-based |
| P3-03 | Pemetaan aksi `scale_service` / `clear_queue` / `toggle_mode` masih fixed | Sprint 10 | Tes collector memverifikasi config map read-only, penolakan binary/metakarakter tidak sah, dan `execFile` tanpa shell |
| P3-04 | Belum ada packaging produksi, `/readyz`, TLS compose, & retensi metrik | Sprint 11 | Endpoint `/healthz` & `/readyz` teruji, pruning menghapus metrik kedaluwarsa tanpa menyentuh `alerts`/`audit_events`, dan stack Compose tervalidasi |
