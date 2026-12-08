# Arsitektur MVP Observability + Hermes

## Komponen
- **Collector Agent** di Linux VM
  - ambil metrics
  - kirim telemetry
  - jalankan remediation yang di-whitelist
- **Telemetry API**
  - terima ingest metrics
  - validasi payload
  - expose query API
- **Metrics Storage**
  - simpan time-series data
  - sediakan history untuk dashboard dan Hermes
- **Detection Engine**
  - threshold alert
  - deteksi missing heartbeat
  - deteksi kondisi resource kritis
- **Hermes Service**
  - analisis alert
  - buat diagnosis
  - minta approval
  - eksekusi aksi setelah disetujui
- **Approval Service**
  - kirim notifikasi ke engineer
  - terima approve/reject
- **Dashboard Web**
  - visualisasi metrics
  - dashboard builder sederhana
  - alert queue
- **Audit Log**
  - catat semua keputusan, approval, dan aksi

## Diagram

```mermaid
flowchart LR
    A[Collector Agent\nLinux VM] -->|metrics| B[Telemetry API]
    B --> C[Metrics Storage\nPostgreSQL]
    B --> D[Detection Engine]
    C --> D
    D --> E[Hermes Service]
    E -->|approval request| F[Approval Service]
    F -->|approve/reject| E
    E -->|approved remediation| G[Remediation Executor\nWhitelist only]
    G --> H[Target Host / Service]
    E --> I[Audit Log]
    F --> I
    G --> I
    B --> J[Dashboard Web]
    C --> J
    D --> J
    I --> J
```

## Alur data
1. Collector Agent mengirim metrics ke Telemetry API.
2. Telemetry API menyimpan data ke Metrics Storage.
3. Detection Engine membaca data dan membentuk alert.
4. Hermes menganalisis alert dan mengambil konteks tambahan.
5. Hermes meminta approval untuk aksi yang aman.
6. Engineer menyetujui atau menolak melalui Approval Service.
7. Jika disetujui, Remediation Executor menjalankan aksi whitelist.
8. Semua langkah masuk ke Audit Log.
9. Dashboard Web membaca metrics, alert, dan audit trail.

## Prinsip keamanan
- Hermes tidak boleh menjalankan command bebas.
- Aksi hanya berasal dari whitelist.
- Semua keputusan harus punya audit trail.
- Dashboard engineer dan akses Hermes dipisah secara konsep, meski membaca backend yang sama.
