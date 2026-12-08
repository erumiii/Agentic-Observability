# Keputusan Platform Observability + Hermes

Tanggal: 2026-12-08

Dokumen ini menyimpan keputusan yang sudah disepakati agar tetap bisa dilihat, diaudit, dan di-trace.

## 1. Tujuan MVP
- Membangun platform observability sendiri, bukan memakai Grafana.
- Fokus awal hanya pada **metrics**.
- Hermes menjadi AI agent pusat yang menganalisis insiden dan mengusulkan remediation.
- Remediation harus **semi-otomatis** dan **wajib approval manusia**.

## 2. Lingkup MVP
- Target awal: **1 Linux VM / single server**.
- Tidak memasukkan logs, traces, atau multi-tenant pada tahap awal.
- Tidak membuat AI agent berjalan di setiap server.

## 3. Keputusan tentang agent di server
- Agent di server adalah **lightweight collector**, bukan AI.
- Tugas agent:
  - mengambil metrics
  - mengirim metrics ke backend
  - menjalankan aksi remediation yang di-whitelist
  - melaporkan health agent
- Hermes tetap berada di platform pusat.

## 4. Keputusan tentang dashboard
- Engineer harus bisa membuat dashboard sendiri seperti Grafana/CloudWatch.
- Engineer dapat memilih metrics yang ingin dilihat.
- Dashboard yang dipilih engineer tidak membatasi data yang bisa dibaca Hermes.

## 5. Keputusan tentang akses data Hermes
- Hermes dapat mengakses seluruh raw metrics di backend.
- UI engineer hanya menampilkan metrics yang dipilih untuk dashboard tertentu.
- Akses Hermes tetap dibatasi oleh whitelist aksi remediation.

## 6. Keputusan remediation
- Hermes tidak boleh menjalankan command bebas.
- Aksi awal yang diizinkan:
  - restart service
  - scale service
  - clear cache / queue
  - disable / enable mode tertentu
- Semua aksi wajib tercatat di audit trail.

## 7. Keputusan approval
- Semua remediation yang berisiko membutuhkan approval manusia.
- Approval diterima melalui channel komunikasi seperti Discord / Telegram / Slack / WhatsApp.
- Untuk MVP, satu channel integrasi bisa dipilih terlebih dahulu.

## 8. Keputusan penyimpanan data
- Storage utama untuk MVP: PostgreSQL.
- Time-series data disimpan di backend platform.
- Semua keputusan AI, approval, dan eksekusi remediation harus tercatat.

## 9. Urutan build yang disepakati
1. collector agent
2. telemetry API
3. storage metrics
4. dashboard web
5. threshold alerting
6. Hermes analysis
7. approval workflow
8. audit trail
9. dashboard builder yang lebih fleksibel

## 10. Batasan MVP
- Tidak ada tracing.
- Tidak ada logs correlation.
- Tidak ada auto root-cause yang kompleks.
- Tidak ada policy engine fleksibel.
- Tidak ada multi-tenant enterprise controls.
