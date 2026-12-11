#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="${INSTALL_DIR:-/opt/agentic-observability}"
CONFIG_DIR="${CONFIG_DIR:-/etc/agentic-observability}"
ENV_FILE="${CONFIG_DIR}/collector.env"
UNIT_NAME="observability-collector.service"
UNIT_PATH="/etc/systemd/system/${UNIT_NAME}"
SERVICE_USER="observability"

usage() {
  cat <<'EOF'
Observability Platform + Hermes — Linux Collector Installer

Install (remote from your observability backend):
  curl -fsSL https://<domain>/collector/install.sh | sudo BACKEND_URL=https://<domain> METRICS_TOKEN=<token> bash

Install (from a local repository checkout):
  sudo BACKEND_URL=http://127.0.0.1:8080 METRICS_TOKEN=<token> bash scripts/install-collector.sh

Optional environment variables:
  HOST_ID               Custom host identifier (defaults to machine hostname)
  SERVICE_NAME          systemd unit to monitor via service.active (e.g. nginx.service)
  ENABLE_REMEDIATION    Set to true to allow human-approved whitelisted remediation
  REMEDIATION_MAP_PATH  Path to root-owned JSON action map
  INSECURE_TLS          Set to true only for local self-signed TLS certs
  SOURCE_DIR            Local repo path override

Options:
  --uninstall           Stop service and remove collector files (preserves collector.env)
  --purge               Stop service and remove both collector files and collector.env
  -h, --help            Show this help
EOF
}

require_linux_root() {
  if [[ "$(uname -s)" != "Linux" ]]; then
    echo "Error: collector requires Linux." >&2
    exit 1
  fi
  if [[ "$(id -u)" -ne 0 ]]; then
    echo "Error: please run as root (for example with sudo)." >&2
    exit 1
  fi
}

has_systemd() {
  command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]
}

do_uninstall() {
  local purge="${1:-false}"
  require_linux_root

  if has_systemd; then
    systemctl stop observability-collector 2>/dev/null || true
    systemctl disable observability-collector 2>/dev/null || true
  fi
  if [[ -f "${UNIT_PATH}" ]]; then
    rm -f "${UNIT_PATH}"
    if has_systemd; then
      systemctl daemon-reload 2>/dev/null || true
    fi
  fi
  rm -rf "${INSTALL_DIR}"

  if [[ "${purge}" == "true" ]]; then
    rm -f "${ENV_FILE}"
    rmdir "${CONFIG_DIR}" 2>/dev/null || true
    echo "Uninstalled observability-collector and purged ${ENV_FILE}."
  else
    echo "Uninstalled observability-collector (kept ${ENV_FILE}; pass --purge to remove it)."
  fi
}

MODE="install"
PURGE="false"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --uninstall)
      MODE="uninstall"
      shift
      ;;
    --purge)
      MODE="uninstall"
      PURGE="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "${MODE}" == "uninstall" ]]; then
  do_uninstall "${PURGE}"
  exit 0
fi

require_linux_root

BACKEND_URL="${BACKEND_URL:-}"
METRICS_TOKEN="${METRICS_TOKEN:-}"
BACKEND_URL="${BACKEND_URL%/}"

if [[ -z "${BACKEND_URL}" || -z "${METRICS_TOKEN}" ]]; then
  echo "Error: BACKEND_URL and METRICS_TOKEN environment variables are required." >&2
  echo "Example: curl -fsSL https://<domain>/collector/install.sh | sudo BACKEND_URL=https://<domain> METRICS_TOKEN=<token> bash" >&2
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: Node.js (>= 20) is required on this host." >&2
  echo "Install Node.js 24 on Ubuntu/Debian with:" >&2
  echo "  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
  exit 1
fi

NODE_MAJOR="$("${NODE_BIN}" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  echo "Error: Node.js ${NODE_MAJOR} found at ${NODE_BIN}; version 20+ (recommended 24) is required." >&2
  exit 1
fi

LOCAL_REPO=""
if [[ -n "${SOURCE_DIR:-}" && -f "${SOURCE_DIR}/apps/collector/src/main.js" ]]; then
  LOCAL_REPO="${SOURCE_DIR}"
elif [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  CANDIDATE_REPO="$(cd "${SCRIPT_DIR}/.." && pwd)"
  if [[ -f "${CANDIDATE_REPO}/apps/collector/src/main.js" ]]; then
    LOCAL_REPO="${CANDIDATE_REPO}"
  fi
fi

if ! id -u "${SERVICE_USER}" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "${SERVICE_USER}"
fi

mkdir -p "${INSTALL_DIR}/apps/collector/src" "${CONFIG_DIR}"

cat >"${INSTALL_DIR}/package.json" <<'EOF'
{
  "name": "observability-collector",
  "private": true,
  "type": "module"
}
EOF

COLLECTOR_SRC_FILES=(
  collector.js
  host-metrics.js
  linux-metrics.js
  main.js
  protocol.js
  remediation-executor.js
)

if [[ -n "${LOCAL_REPO}" ]]; then
  echo "Installing collector files from local repository: ${LOCAL_REPO}"
  for file in "${COLLECTOR_SRC_FILES[@]}"; do
    cp "${LOCAL_REPO}/apps/collector/src/${file}" "${INSTALL_DIR}/apps/collector/src/${file}"
  done
  cp "${LOCAL_REPO}/apps/collector/${UNIT_NAME}" "${INSTALL_DIR}/apps/collector/${UNIT_NAME}"
else
  if ! command -v curl >/dev/null 2>&1; then
    echo "Error: curl is required for remote installation." >&2
    exit 1
  fi
  CURL_FLAGS=(-fsSL)
  if [[ "${INSECURE_TLS:-false}" == "true" ]]; then
    CURL_FLAGS+=(-k)
  fi
  echo "Downloading collector files from ${BACKEND_URL}..."
  for file in "${COLLECTOR_SRC_FILES[@]}"; do
    curl "${CURL_FLAGS[@]}" \
      -H "Authorization: Bearer ${METRICS_TOKEN}" \
      "${BACKEND_URL}/collector/files/${file}" \
      -o "${INSTALL_DIR}/apps/collector/src/${file}"
  done
  curl "${CURL_FLAGS[@]}" \
    -H "Authorization: Bearer ${METRICS_TOKEN}" \
    "${BACKEND_URL}/collector/files/${UNIT_NAME}" \
    -o "${INSTALL_DIR}/apps/collector/${UNIT_NAME}"
fi

chown -R root:root "${INSTALL_DIR}"
chmod -R a+rX "${INSTALL_DIR}"

(
  umask 077
  {
    printf 'BACKEND_URL=%s\n' "${BACKEND_URL}"
    printf 'METRICS_TOKEN=%s\n' "${METRICS_TOKEN}"
    if [[ -n "${HOST_ID:-}" ]]; then
      printf 'HOST_ID=%s\n' "${HOST_ID}"
    fi
    if [[ -n "${SERVICE_NAME:-}" ]]; then
      printf 'SERVICE_NAME=%s\n' "${SERVICE_NAME}"
    fi
    if [[ -n "${ENABLE_REMEDIATION:-}" ]]; then
      printf 'ENABLE_REMEDIATION=%s\n' "${ENABLE_REMEDIATION}"
    fi
    if [[ -n "${REMEDIATION_MAP_PATH:-}" ]]; then
      printf 'REMEDIATION_MAP_PATH=%s\n' "${REMEDIATION_MAP_PATH}"
    fi
    if [[ "${INSECURE_TLS:-false}" == "true" ]]; then
      printf 'NODE_TLS_REJECT_UNAUTHORIZED=0\n'
    fi
  } >"${ENV_FILE}"
)
chown root:root "${ENV_FILE}"
chmod 0600 "${ENV_FILE}"

sed "s|/usr/bin/node /opt/agentic-observability/apps/collector/src/main.js|${NODE_BIN} ${INSTALL_DIR}/apps/collector/src/main.js|g" \
  "${INSTALL_DIR}/apps/collector/${UNIT_NAME}" >"${UNIT_PATH}"
chmod 0644 "${UNIT_PATH}"

if has_systemd; then
  systemctl daemon-reload
  systemctl enable --now observability-collector
  systemctl restart observability-collector
  echo "Installed and started observability-collector via systemd."
  echo "Inspect logs with: journalctl -u observability-collector -f"
else
  echo "Installed collector to ${INSTALL_DIR} and config to ${ENV_FILE}."
  echo "systemd is not active in this environment; run manually with:"
  echo "  sudo bash -c 'set -a && source ${ENV_FILE} && set +a && exec ${NODE_BIN} ${INSTALL_DIR}/apps/collector/src/main.js'"
fi
