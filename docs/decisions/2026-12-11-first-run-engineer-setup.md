# Desain Fitur: First-Run Engineer Account Setup (Pola 2 — One-Time `SETUP_TOKEN`)

Tanggal: 2026-12-11

## 1. Konteks & Tujuan
Sebelumnya, autentikasi engineer pada dashboard hanya mendukung satu pasangan kredensial statis berbasis variabel environment (`DASHBOARD_USERNAME` dan `DASHBOARD_PASSWORD` plaintext di `.env`). Pendekatan ini memiliki keterbatasan saat deployment "tinggal pakai":
- Operator harus menuliskan password plaintext di `.env` sebelum aplikasi dijalankan.
- Belum ada tabel user ter-hash di PostgreSQL (`engineer_users`) sebagai fondasi identitas engineer di `audit_events` dan `approval_requests`.

Fitur **First-Run Engineer Setup** memperkenalkan alur onboarding sekali pakai (mirip pengalaman instalasi awal Grafana) ketika tabel `engineer_users` masih kosong dan `DASHBOARD_PASSWORD` belum diset di `.env`.

## 2. Threat Model & Keputusan Arsitektural (Pola 2)
Pendaftaran akun pertama berisiko terkena **first-come takeover** apabila server langsung terekspos ke publik sebelum operator membuka browser. Karena dashboard terhubung langsung ke gerbang approval dan eksekusi remediasi VM, kita memilih **Pola 2 (One-Time `SETUP_TOKEN`)**:

1. **Verifikasi Kepemilikan via `SETUP_TOKEN`:**
   - Saat backend menyala dalam kondisi `userCount === 0` dan `DASHBOARD_PASSWORD` kosong, backend membaca `SETUP_TOKEN` dari environment, atau men-generate token acak 32 karakter hex (128-bit) secara otomatis jika kosong lalu mencetaknya **satu kali** ke log startup container (`[FIRST-RUN SETUP REQUIRED]`).
   - Endpoint `POST /auth/setup` wajib memvalidasi `setupToken` memakai `timingSafeEqual` sebelum mengizinkan pembuatan akun.
2. **Penguncian Otomatis & Bebas Race Condition:**
   - Pembuatan akun pertama dilakukan di dalam transaksi PostgreSQL yang mengunci baris menggunakan `pg_advisory_xact_lock(72839104)`.
   - Jika dua request datang bersamaan, hanya satu request yang berhasil membuat akun pertama (`201 Created`); request kedua atau request setelah akun terbuat otomatis ditolak permanen (`403 Forbidden`).
   - Status setup (`needsSetup`) dihitung dinamis dari `userCount === 0 && !DASHBOARD_PASSWORD`.
3. **Hashing & Signing Secret Tanpa Dependency Baru:**
   - Password engineer di-hash memakai `crypto.scrypt` bawaan Node.js (`N=16384, r=8, p=1`, random 16-byte salt, derived key 64-byte) dengan format `scrypt$16384$8$1$<saltHex>$<hashHex>` dan diverifikasi memakai `crypto.timingSafeEqual`.
   - Signing key untuk cookie `obs_session` (`HttpOnly; SameSite=Strict`) diambil dari `DASHBOARD_SESSION_SECRET` jika diset, atau disimpan persisten di tabel `auth_settings` (`session_secret`, 32-byte random hex) agar sesi tetap valid setelah restart container meskipun `DASHBOARD_PASSWORD` tidak diset.
4. **Kompatibilitas Mundur (`DASHBOARD_PASSWORD`):**
   - Jika `DASHBOARD_PASSWORD` tetap diset di `.env` dan tabel `engineer_users` kosong, server langsung masuk mode **Sign In** (compatible dengan instalasi lama, CI, dan test suite eksisting).
   - `METRICS_TOKEN` tetap terisolasi penuh: tidak pernah diterima pada `/auth/*` maupun `/api/*`.

## 3. Perubahan Skema & Komponen

### Database (`apps/backend/sql/migrations/006_engineer_users.sql`)
- **`engineer_users`:** `id` (`BIGSERIAL PRIMARY KEY`), `username` (`TEXT NOT NULL UNIQUE`), `password_hash` (`TEXT NOT NULL`), `role` (`TEXT NOT NULL DEFAULT 'admin'`), `created_at`, `updated_at`, serta unique index `LOWER(username)` agar username bersifat case-insensitive unik.
- **`auth_settings`:** `key` (`TEXT PRIMARY KEY`), `value` (`TEXT NOT NULL`), `updated_at`, menyimpan `session_secret` hasil auto-generate secara persisten.

### Backend (`auth.js`, `user-store.js`, `server.js`, `main.js`)
- `GET /auth/session` mengembalikan `{ authenticated, username?, needsSetup }`.
- `POST /auth/setup` memvalidasi `setupToken`, `username` (3–32 karakter `[a-zA-Z0-9._-]`), dan `password` (8–128 karakter), membuat akun pertama secara atomic, mencatat audit event `auth.setup_completed`, lalu langsung menerbitkan cookie `obs_session`.
- `POST /auth/login` menolak dengan `403` saat `needsSetup === true`; setelah akun pertama ada, memverifikasi password terhadap `engineer_users.password_hash` menggunakan `scrypt`.

### Web UI (`apps/web/src/index.html`, `styles.css`, `client.js`)
- Menambahkan `#setup-view` dengan gaya Warm Monochrome Dark (`DESIGN.md`: card `#161512`, `1px solid #2d2b27`, tombol utama `#e3e1de`).
- Saat `bootstrap()` menerima `needsSetup: true` dari `GET /auth/session`, UI otomatis menampilkan formulir **Create Engineer Account** (Setup Token, Username, Password, Confirm Password). Setelah berhasil, setup terkunci dan UI langsung masuk ke dashboard terautentikasi.

## 4. Kriteria Verifikasi
1. `hashPassword` & `verifyPassword` lulus uji salting acak, password valid/invalid, dan penolakan hash rusak.
2. `POST /auth/setup` gagal pada `setupToken` salah (`401`), username/password invalid (`400`), dan setelah 1 akun dibuat (`403` permanen); `POST /auth/login` gagal sebelum setup (`403`) dan berhasil setelah setup (`200`).
3. Uji integrasi PostgreSQL (`TEST_DATABASE_URL`) membuktikan race condition dua request paralel hanya menghasilkan 1 user, `session_secret` bertahan lintas koneksi, dan alur `setup -> logout -> login -> /api/dashboard` bekerja end-to-end.
4. `docker compose config --quiet` valid tanpa mewajibkan `DASHBOARD_PASSWORD`.
