# Decisions

Folder ini menyimpan keputusan, arsitektur, dan catatan yang terkait dengan platform observability + Hermes.

## Files
- `2026-12-08-observability-platform-decisions.md` — keputusan produk dan batasan MVP
- `2026-12-08-observability-platform-architecture.md` — arsitektur komponen dan diagram
- `2026-12-08-phase-3-decisions.md` — keputusan Phase 3 (otomasi pipeline, LLM Hermes, action mapping, packaging produksi) dan matriks traceability
- `2026-12-11-first-run-engineer-setup.md` — desain fitur onboarding akun engineer pertama (Pola 2: one-time `SETUP_TOKEN`, PostgreSQL `engineer_users`, dan hashing `scrypt`)
- `2026-12-11-collector-installer-script.md` — desain installer 1-baris native Linux collector (`scripts/install-collector.sh`) dan endpoint distribusi aman `/collector/*`
