# Desain Fitur: Installer 1-Baris Linux Collector (`install-collector.sh` + Distribusi Aman)

Tanggal: 2026-12-11

## 1. Konteks & Keputusan Arsitektural
Sebelumnya, memasang collector pada VM Linux atau WSL baru mengharuskan operator menyalin/meng-clone seluruh repositori hanya untuk mengambil 7 file collector (`apps/collector/`). Untuk mengatasi hal tersebut, kami mengevaluasi dua pendekatan: `Dockerfile.collector` vs. native `systemd` installer script (`scripts/install-collector.sh`).

Kami memutuskan **native `systemd` installer (`scripts/install-collector.sh`)** sebagai distribusi utama produksi dengan alasan:
1. **Metrik host akurat:** membaca langsung `/proc/stat`, `/proc/meminfo`, `/proc/net/dev`, dan `df /` milik VM target, bukan namespace container.
2. **Kompatibel penuh dengan `systemctl` & remediasi whitelist:** monitoring unit `SERVICE_NAME` dan eksekusi `execFile` terhadap layanan host (`systemctl`, `nginx`, `redis-cli`, `service`, dll.) berjalan alami tanpa harus membuka socket/D-Bus ke container.
3. **Tanpa ketergantungan Docker di VM target:** VM kecil atau server database cukup memiliki Node.js (`>= 20`) dan `systemd` (atau dijalankan manual di WSL tanpa systemd).

## 2. Mekanisme Distribusi Dual-Mode
1. **Mode Remote (1-Baris, Tanpa Clone Repo):**
   - Backend menyediakan `GET /collector/install.sh` (tanpa secret, berisi script installer murni).
   - File collector disajikan lewat `GET /collector/files/<name>` dengan proteksi **Bearer token (`METRICS_TOKEN`)** dan **static filename allowlist** (hanya 7 file exact milik collector).
   - Contoh di server target:
     ```bash
     curl -fsSL https://obs.example.com/collector/install.sh | sudo BACKEND_URL=https://obs.example.com METRICS_TOKEN=<token> bash
     ```
2. **Mode Lokal (Checkout Repo / WSL):**
   - Jika dijalankan dari repositori lokal (`sudo BACKEND_URL=... METRICS_TOKEN=... bash scripts/install-collector.sh`), script otomatis menyalin 7 file langsung tanpa perlu mengunduh ulang.

## 3. Kontrol Keamanan & Operasi
- **Static Allowlist & Anti Path-Traversal:** `COLLECTOR_DIST_FILES` di `apps/backend/src/server.js` membatasi unduhan hanya pada 7 nama file eksplisit (`collector.js`, `host-metrics.js`, `linux-metrics.js`, `main.js`, `protocol.js`, `remediation-executor.js`, `observability-collector.service`). Setiap percobaan traversal (`../`, URL-encoded, atau file backend) otomatis mendapat `404` setelah pemeriksaan auth `METRICS_TOKEN`.
- **Isolasi Hak Akses:** script membuat user non-root `observability`, memasang file read-only di `/opt/agentic-observability`, menulis `/etc/agentic-observability/collector.env` dengan kepemilikan `root:root` mode `0600`, dan tidak pernah mencetak `METRICS_TOKEN` ke stdout.
- **Line Ending LF Murni:** `scripts/install-collector.sh` wajib menggunakan LF (`\n`) agar tidak gagal saat dipipe ke `bash` di Linux meskipun diedit di Windows.
- **Dukungan Siklus Hidup (`--uninstall` & `--purge`):** menyediakan pelepasan service yang bersih (`--uninstall` menghapus unit systemd & `/opt/agentic-observability`; `--purge` sekaligus menghapus `/etc/agentic-observability/collector.env`).
- **Opsi TLS Dev (`INSECURE_TLS=true`):** khusus uji lokal dengan self-signed cert Caddy (`localhost`), meneruskan `-k` ke `curl` dan menulis `NODE_TLS_REJECT_UNAUTHORIZED=0` ke `collector.env` (tidak pernah aktif secara default).

## 4. Kriteria Verifikasi
1. `scripts/install-collector.sh` berformat LF murni (tanpa `\r`), lolos `bash -n`, mendukung `--uninstall`/`--purge`, dan bebas hardcoded secret.
2. `GET /collector/install.sh` mengembalikan `200` (`text/x-shellscript`) tanpa membocorkan `METRICS_TOKEN` atau `DASHBOARD_PASSWORD`.
3. `GET /collector/files/main.js` menolak request tanpa `METRICS_TOKEN` (`401`) maupun dengan cookie engineer (`401`), berhasil (`200`) dengan Bearer `METRICS_TOKEN`, dan mengembalikan `404` untuk path di luar allowlist atau path traversal.
