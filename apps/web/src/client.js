import { escapeHtml } from './escape.js';
import { CHART_TYPES, renderMetricWidget } from './chart.js';

const MAX_PANELS = 12;
const MAX_PANEL_METRICS = 6;

const state = {
  authenticated: false,
  needsSetup: false,
  username: '',
  hosts: [],
  catalog: [],
  config: {
    timeRangeMs: 900000,
    panels: [],
  },
  seriesByKey: new Map(),
  alerts: [],
  hermesAnalyses: [],
  approvals: [],
  remediations: [],
  auditEvents: [],
  selectedHostId: null,
  selectedChartType: 'line',
  selectedMetrics: new Set(),
  editingTitleIndex: null,
  draggingPanelIndex: null,
  activeDetailTab: 'alerts',
  filterQuery: '',
  loading: false,
  refreshTimer: null,
};

const setupView = document.getElementById('setup-view');
const setupForm = document.getElementById('setup-form');
const setupError = document.getElementById('setup-error');
const loginView = document.getElementById('login-view');
const appView = document.getElementById('app-view');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const sessionUser = document.getElementById('session-user');
const globalStatus = document.getElementById('global-status');
const globalSearch = document.getElementById('global-search');
const openAlertsBadge = document.getElementById('open-alerts-badge');
const hostsCount = document.getElementById('hosts-count');
const hostsList = document.getElementById('hosts-list');
const hostSelect = document.getElementById('host-select');
const panelTitleInput = document.getElementById('panel-title-input');
const chartTypePicker = document.getElementById('chart-type-picker');
const gaugeOptions = document.getElementById('gauge-options');
const gaugeMinInput = document.getElementById('gauge-min');
const gaugeMaxInput = document.getElementById('gauge-max');
const gaugeWarnInput = document.getElementById('gauge-warn');
const gaugeCriticalInput = document.getElementById('gauge-critical');
const metricComponentsList = document.getElementById('metric-components-list');
const selectedMetricsCount = document.getElementById('selected-metrics-count');
const clearMetricsBtn = document.getElementById('clear-metrics-btn');
const rangeSelect = document.getElementById('range-select');
const addPanelForm = document.getElementById('add-panel-form');
const saveViewBtn = document.getElementById('save-view-btn');
const refreshBtn = document.getElementById('refresh-btn');
const autoRefreshSelect = document.getElementById('auto-refresh-select');
const logoutBtn = document.getElementById('logout-btn');
const panelsGrid = document.getElementById('panels-grid');
const alertsList = document.getElementById('alerts-list');
const hermesList = document.getElementById('hermes-list');
const approvalsList = document.getElementById('approvals-list');
const remediationsList = document.getElementById('remediations-list');
const auditList = document.getElementById('audit-list');
const tabCountAlerts = document.getElementById('tab-count-alerts');
const tabCountHermes = document.getElementById('tab-count-hermes');
const tabCountApprovals = document.getElementById('tab-count-approvals');
const tabCountRemediations = document.getElementById('tab-count-remediations');
const tabCountAudit = document.getElementById('tab-count-audit');
const detailTabs = document.querySelectorAll('[data-detail-tab]');
const tabPanes = document.querySelectorAll('[data-tab-pane]');

const HEALTHY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>';
const STALE_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

function seriesKey(hostId, metricName) {
  return `${hostId}\u0000${metricName}`;
}

function getPanelMetrics(panel) {
  if (Array.isArray(panel.metricNames) && panel.metricNames.length > 0) {
    return panel.metricNames;
  }
  return panel.metricName ? [panel.metricName] : [];
}

function panelDedupeSignature(hostId, chartType, metricNames) {
  return `${hostId}\u0000${chartType}\u0000${[...metricNames].sort().join('\u0001')}`;
}

function chartTypeLabel(chartType) {
  return CHART_TYPES.find((c) => c.id === chartType)?.label ?? 'Line';
}

function parseOptionalNumber(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : NaN;
}

function formatTimestamp(ms) {
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function matchesFilter(fields) {
  const query = state.filterQuery.trim().toLowerCase();
  if (!query) return true;
  return fields.some((field) => field != null && String(field).toLowerCase().includes(query));
}

function setActiveDetailTab(tabName) {
  state.activeDetailTab = tabName;
  detailTabs.forEach((btn) => {
    const isActive = btn.dataset.detailTab === tabName;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  tabPanes.forEach((pane) => {
    pane.hidden = pane.dataset.tabPane !== tabName;
  });
}

function setSelectedChartType(chartType) {
  state.selectedChartType = chartType;
  chartTypePicker.querySelectorAll('[data-chart-type]').forEach((btn) => {
    const active = btn.dataset.chartType === chartType;
    btn.classList.toggle('is-selected', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  gaugeOptions.hidden = chartType !== 'gauge';
}

function showStatus(message, kind = 'ok') {
  if (!message) {
    globalStatus.hidden = true;
    globalStatus.textContent = '';
    globalStatus.className = 'status-banner';
    return;
  }
  globalStatus.hidden = false;
  globalStatus.textContent = message;
  globalStatus.className = `status-banner ${kind}`;
}

async function apiFetch(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  });

  if (response.status === 401 && url !== '/auth/login' && url !== '/auth/setup') {
    stopAutoRefresh();
    state.authenticated = false;
    renderAuthVisibility();
    throw new Error('Session expired. Please sign in again.');
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function renderAuthVisibility() {
  setupView.hidden = state.authenticated || !state.needsSetup;
  loginView.hidden = state.authenticated || state.needsSetup;
  appView.hidden = !state.authenticated;
  sessionUser.textContent = state.authenticated ? state.username : '';
}

function renderHosts() {
  const filtered = state.hosts.filter((host) => matchesFilter([host.hostId, host.status]));
  hostsCount.textContent = state.filterQuery.trim()
    ? `(${filtered.length}/${state.hosts.length})`
    : `(${state.hosts.length})`;

  if (state.hosts.length === 0) {
    hostsList.innerHTML = '<div class="empty-state">No hosts have ingested metrics yet.</div>';
    return;
  }

  if (filtered.length === 0) {
    hostsList.innerHTML = '<div class="empty-state">No hosts match the current filter.</div>';
    return;
  }

  const rowsHtml = filtered
    .map((host) => {
      const isHealthy = host.status === 'healthy';
      const statusClass = isHealthy ? 'status-healthy' : 'badge-stale';
      const statusIcon = isHealthy ? HEALTHY_ICON : STALE_ICON;
      const isSelected = state.selectedHostId === host.hostId;
      return `
        <tr class="table-row${isSelected ? ' is-selected' : ''}" data-host-id="${escapeHtml(host.hostId)}">
          <td><span class="link-text">${escapeHtml(host.hostId)}</span></td>
          <td><span class="status-pill ${statusClass}">${statusIcon}<span>${escapeHtml(host.status)}</span></span></td>
          <td>${escapeHtml(formatTimestamp(host.lastHeartbeat))}</td>
          <td>${escapeHtml(formatTimestamp(host.lastSampleAt))}</td>
        </tr>
      `;
    })
    .join('');

  hostsList.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th scope="col">Host ID</th>
          <th scope="col">Status</th>
          <th scope="col">Last Heartbeat</th>
          <th scope="col">Last Sample</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function renderMetricComponents() {
  const selectedHost = hostSelect.value;
  const metricsForHost = state.catalog.filter((item) => item.hostId === selectedHost);
  const validSet = new Set(metricsForHost.map((item) => item.name));

  for (const name of [...state.selectedMetrics]) {
    if (!validSet.has(name)) {
      state.selectedMetrics.delete(name);
    }
  }

  selectedMetricsCount.textContent = `(${state.selectedMetrics.size} selected · max ${MAX_PANEL_METRICS})`;

  if (metricsForHost.length === 0) {
    metricComponentsList.innerHTML = '<div class="empty-state">No discovered metrics for this instance yet.</div>';
    return;
  }

  metricComponentsList.innerHTML = metricsForHost
    .map((item) => {
      const checked = state.selectedMetrics.has(item.name);
      return `
        <label class="metric-chip${checked ? ' is-checked' : ''}">
          <input type="checkbox" value="${escapeHtml(item.name)}"${checked ? ' checked' : ''}>
          <span>${escapeHtml(item.name)}</span>
          ${item.unit ? `<span class="metric-chip-unit">(${escapeHtml(item.unit)})</span>` : ''}
        </label>
      `;
    })
    .join('');
}

function populateCatalogSelectors() {
  const previousHost = hostSelect.value;
  const hosts = [...new Set(state.catalog.map((item) => item.hostId))];

  if (hosts.length === 0) {
    hostSelect.innerHTML = '<option value="">No hosts available</option>';
    hostSelect.disabled = true;
    renderMetricComponents();
    return;
  }

  hostSelect.disabled = false;
  hostSelect.innerHTML = hosts
    .map((host) => `<option value="${escapeHtml(host)}">${escapeHtml(host)}</option>`)
    .join('');

  if (state.selectedHostId && hosts.includes(state.selectedHostId)) {
    hostSelect.value = state.selectedHostId;
  } else if (hosts.includes(previousHost)) {
    hostSelect.value = previousHost;
  }

  renderMetricComponents();
}

function getMetricUnit(hostId, metricName) {
  const found = state.catalog.find((item) => item.hostId === hostId && item.name === metricName);
  return found ? found.unit : '';
}

function renderPanels() {
  rangeSelect.value = String(state.config.timeRangeMs);

  if (state.config.panels.length === 0) {
    panelsGrid.innerHTML =
      '<div class="empty-state">No panels configured yet. Select an instance, chart model, and metric components above, then click Add Panel.</div>';
    return;
  }

  panelsGrid.innerHTML = state.config.panels
    .map((panel, index) => {
      const metrics = getPanelMetrics(panel);
      const chartType = panel.chartType || 'line';
      const entries = metrics.map((metricName) => state.seriesByKey.get(seriesKey(panel.hostId, metricName)));
      const anyLoading = entries.some((entry) => !entry || entry.loading);
      const allErrored = entries.length > 0 && entries.every((entry) => entry && entry.error);

      let bodyHtml;
      if (anyLoading) {
        bodyHtml = '<div class="empty-state">Loading metric samples...</div>';
      } else if (allErrored) {
        bodyHtml = `<div class="status-banner error">${escapeHtml(entries[0].error)}</div>`;
      } else {
        const series = metrics.map((metricName, sIdx) => ({
          metricName,
          unit: getMetricUnit(panel.hostId, metricName),
          samples: entries[sIdx]?.samples ?? [],
          colorIndex: sIdx,
        }));
        bodyHtml = renderMetricWidget({
          hostId: panel.hostId,
          chartType,
          series,
          gauge: {
            gaugeMin: panel.gaugeMin,
            gaugeMax: panel.gaugeMax,
            warnThreshold: panel.warnThreshold,
            criticalThreshold: panel.criticalThreshold,
          },
        });
      }

      const displayTitle = panel.title || metrics.join(' + ');
      const titleHtml =
        state.editingTitleIndex === index
          ? `<input type="text" class="panel-title-input" data-title-index="${index}" maxlength="80" value="${escapeHtml(panel.title ?? '')}" placeholder="${escapeHtml(metrics.join(' + '))}" aria-label="Edit widget title">`
          : `<button type="button" class="panel-widget-title panel-title-btn" data-action="edit-title" data-index="${index}" title="Click to rename widget"><span>${escapeHtml(displayTitle)}</span><svg class="panel-title-edit-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>`;
      const typeOptionsHtml = CHART_TYPES.map(
        (type) =>
          `<option value="${escapeHtml(type.id)}"${type.id === chartType ? ' selected' : ''}>${escapeHtml(type.label)}</option>`,
      ).join('');

      return `
        <article class="panel-card" data-panel-index="${index}" draggable="${state.editingTitleIndex === index ? 'false' : 'true'}">
          <div class="panel-header">
            <div class="panel-header-left">
              <span class="panel-drag-handle" title="Drag to reorder panel" aria-hidden="true">
                <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor">
                  <circle cx="3.5" cy="2.5" r="1.2" /><circle cx="8.5" cy="2.5" r="1.2" />
                  <circle cx="3.5" cy="7" r="1.2" /><circle cx="8.5" cy="7" r="1.2" />
                  <circle cx="3.5" cy="11.5" r="1.2" /><circle cx="8.5" cy="11.5" r="1.2" />
                </svg>
              </span>
              <div class="panel-title-wrap">
                ${titleHtml}
                <div class="panel-sub">Host: ${escapeHtml(panel.hostId)} · ${escapeHtml(chartTypeLabel(chartType))} · ${metrics.length} metric${metrics.length === 1 ? '' : 's'}</div>
              </div>
            </div>
            <div class="panel-actions">
              <select class="panel-type-select" data-action="chartType" data-index="${index}" aria-label="Change chart model">${typeOptionsHtml}</select>
              <button type="button" class="btn btn-secondary" data-action="up" data-index="${index}" ${index === 0 ? 'disabled' : ''} aria-label="Move panel up">↑</button>
              <button type="button" class="btn btn-secondary" data-action="down" data-index="${index}" ${index === state.config.panels.length - 1 ? 'disabled' : ''} aria-label="Move panel down">↓</button>
              <button type="button" class="btn btn-danger" data-action="remove" data-index="${index}">Remove</button>
            </div>
          </div>
          ${bodyHtml}
        </article>
      `;
    })
    .join('');
}

function renderAlerts() {
  const openCount = state.alerts.filter((alert) => alert.status === 'open').length;
  openAlertsBadge.hidden = openCount === 0;
  openAlertsBadge.textContent = String(openCount);

  const filtered = state.alerts.filter((alert) =>
    matchesFilter([alert.alertType, alert.hostId, alert.status]),
  );
  tabCountAlerts.textContent = `(${filtered.length})`;

  if (state.alerts.length === 0) {
    alertsList.innerHTML = '<div class="empty-state">No persisted alerts recorded yet.</div>';
    return;
  }

  if (filtered.length === 0) {
    alertsList.innerHTML = '<div class="empty-state">No alerts match the current filter.</div>';
    return;
  }

  alertsList.innerHTML = filtered
    .map((alert) => {
      const badgeClass = alert.status === 'open' ? 'badge-open' : 'badge-resolved';
      return `
        <article class="record-item">
          <div class="record-top">
            <strong class="record-title">${escapeHtml(alert.alertType)} — ${escapeHtml(alert.hostId)}</strong>
            <span class="badge ${badgeClass}">${escapeHtml(alert.status)}</span>
          </div>
          <div class="record-meta">Opened: ${escapeHtml(formatTimestamp(alert.openedAt))}${alert.resolvedAt ? ` · Resolved: ${escapeHtml(formatTimestamp(alert.resolvedAt))}` : ''}</div>
          <div class="record-actions">
            <button type="button" class="btn btn-secondary" data-analyze-alert="${escapeHtml(alert.id)}">Analyze with Hermes</button>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderHermesAnalyses() {
  const filtered = state.hermesAnalyses.filter((analysis) =>
    matchesFilter([
      analysis.alertType,
      analysis.hostId,
      analysis.confidence,
      analysis.diagnosis,
      analysis.recommendedAction,
      analysis.targetService,
    ]),
  );
  tabCountHermes.textContent = `(${filtered.length})`;

  if (state.hermesAnalyses.length === 0) {
    hermesList.innerHTML = '<div class="empty-state">No Hermes analyses generated yet. Click "Analyze with Hermes" on an alert.</div>';
    return;
  }

  if (filtered.length === 0) {
    hermesList.innerHTML = '<div class="empty-state">No Hermes analyses match the current filter.</div>';
    return;
  }

  hermesList.innerHTML = filtered
    .map((analysis) => {
      const confClass =
        analysis.confidence === 'high'
          ? 'badge-high'
          : analysis.confidence === 'medium'
            ? 'badge-medium'
            : 'badge-low';
      const actionText = analysis.recommendedAction
        ? `${analysis.recommendedAction} (approval required)`
        : 'Manual check required';
      return `
        <article class="record-item">
          <div class="record-top">
            <strong class="record-title">${escapeHtml(analysis.alertType)} — ${escapeHtml(analysis.hostId)}</strong>
            <span class="badge ${confClass}">${escapeHtml(analysis.confidence)}</span>
          </div>
          <div class="record-body">${escapeHtml(analysis.diagnosis)}</div>
          <div class="record-meta">Action: <strong>${escapeHtml(actionText)}</strong>${analysis.targetService ? ` · Service: ${escapeHtml(analysis.targetService)}` : ''} · Analyzed: ${escapeHtml(formatTimestamp(analysis.createdAt))}</div>
          ${analysis.recommendedAction ? `<div class="record-actions"><button type="button" class="btn btn-secondary" data-request-approval="${escapeHtml(analysis.id)}">Request Approval</button></div>` : ''}
        </article>
      `;
    })
    .join('');
}

function renderApprovals() {
  const filtered = state.approvals.filter((req) =>
    matchesFilter([
      req.id,
      req.action,
      req.hostId,
      req.status,
      req.diagnosis,
      req.requestedBy,
      req.channel,
      req.targetService,
      req.decidedBy,
    ]),
  );
  tabCountApprovals.textContent = `(${filtered.length})`;

  if (state.approvals.length === 0) {
    approvalsList.innerHTML = '<div class="empty-state">No approval requests created yet.</div>';
    return;
  }

  if (filtered.length === 0) {
    approvalsList.innerHTML = '<div class="empty-state">No approval requests match the current filter.</div>';
    return;
  }

  approvalsList.innerHTML = filtered
    .map((req) => {
      const statusClass = `badge-${req.status}`;
      let actionsHtml = '';
      if (req.status === 'pending') {
        actionsHtml = `
          <div class="record-actions">
            <button type="button" class="btn btn-primary" data-decide-approval="${escapeHtml(req.id)}" data-decision="approve">Approve</button>
            <button type="button" class="btn btn-danger" data-decide-approval="${escapeHtml(req.id)}" data-decision="reject">Reject</button>
          </div>
        `;
      } else if (req.status === 'approved') {
        actionsHtml = `
          <div class="record-actions">
            <button type="button" class="btn btn-secondary" data-execute-approval="${escapeHtml(req.id)}">Queue Execution</button>
          </div>
        `;
      }
      return `
        <article class="record-item">
          <div class="record-top">
            <strong class="record-title">#${escapeHtml(req.id)} · ${escapeHtml(req.action)} — ${escapeHtml(req.hostId)}</strong>
            <span class="badge ${statusClass}">${escapeHtml(req.status)}</span>
          </div>
          <div class="record-body">${escapeHtml(req.diagnosis)}</div>
          <div class="record-meta">Requested by: ${escapeHtml(req.requestedBy)} · Channel: ${escapeHtml(req.channel)}${req.targetService ? ` · Service: ${escapeHtml(req.targetService)}` : ''}</div>
          ${req.decidedBy ? `<div class="record-meta">Decided by: ${escapeHtml(req.decidedBy)}${req.decisionNote ? ` (${escapeHtml(req.decisionNote)})` : ''}</div>` : ''}
          ${actionsHtml}
        </article>
      `;
    })
    .join('');
}

function renderRemediations() {
  const filtered = state.remediations.filter((exec) =>
    matchesFilter([
      exec.id,
      exec.commandSummary,
      exec.status,
      exec.hostId,
      exec.approvalId,
      exec.errorMessage,
      exec.stdout,
      exec.stderr,
    ]),
  );
  tabCountRemediations.textContent = `(${filtered.length})`;

  if (state.remediations.length === 0) {
    remediationsList.innerHTML = '<div class="empty-state">No remediation executions recorded yet.</div>';
    return;
  }

  if (filtered.length === 0) {
    remediationsList.innerHTML = '<div class="empty-state">No remediation executions match the current filter.</div>';
    return;
  }

  remediationsList.innerHTML = filtered
    .map((exec) => {
      const statusClass = `badge-${exec.status}`;
      const output = exec.errorMessage || exec.stderr || exec.stdout || '';
      return `
        <article class="record-item">
          <div class="record-top">
            <strong class="record-title">#${escapeHtml(exec.id)} · ${escapeHtml(exec.commandSummary)}</strong>
            <span class="badge ${statusClass}">${escapeHtml(exec.status)}</span>
          </div>
          <div class="record-meta">Host: ${escapeHtml(exec.hostId)} · Approval: #${escapeHtml(exec.approvalId)}${exec.exitCode !== null ? ` · Exit: ${escapeHtml(exec.exitCode)}` : ''}</div>
          ${output ? `<div class="record-meta">${escapeHtml(output)}</div>` : ''}
          <div class="record-meta">Created: ${escapeHtml(formatTimestamp(exec.createdAt))}${exec.finishedAt ? ` · Finished: ${escapeHtml(formatTimestamp(exec.finishedAt))}` : ''}</div>
        </article>
      `;
    })
    .join('');
}

function renderAudit() {
  const filtered = state.auditEvents.filter((event) =>
    matchesFilter([event.eventType, event.summary, event.actor, event.hostId]),
  );
  tabCountAudit.textContent = `(${filtered.length})`;

  if (state.auditEvents.length === 0) {
    auditList.innerHTML = '<div class="empty-state">No audit events recorded yet.</div>';
    return;
  }

  if (filtered.length === 0) {
    auditList.innerHTML = '<div class="empty-state">No audit events match the current filter.</div>';
    return;
  }

  auditList.innerHTML = filtered
    .map((event) => `
      <article class="record-item">
        <div class="record-top">
          <strong class="record-title">${escapeHtml(event.eventType)}</strong>
          <span class="record-meta">${escapeHtml(formatTimestamp(event.createdAt))}</span>
        </div>
        <div class="record-body">${escapeHtml(event.summary)}</div>
        <div class="record-meta">Actor: ${escapeHtml(event.actor)}${event.hostId ? ` · Host: ${escapeHtml(event.hostId)}` : ''}</div>
      </article>
    `)
    .join('');
}

function renderFilteredViews() {
  renderHosts();
  renderAlerts();
  renderHermesAnalyses();
  renderApprovals();
  renderRemediations();
  renderAudit();
}

async function fetchMetricSeries(hostId, metricName) {
  const key = seriesKey(hostId, metricName);
  const to = Date.now() + 1;
  const from = to - state.config.timeRangeMs;
  try {
    const params = new URLSearchParams({
      hostId,
      name: metricName,
      from: String(from),
      to: String(to),
      limit: '300',
    });
    const data = await apiFetch(`/api/metrics/query?${params.toString()}`);
    state.seriesByKey.set(key, { loading: false, samples: data.samples ?? [], error: null });
  } catch (error) {
    state.seriesByKey.set(key, { loading: false, samples: [], error: error.message });
  }
}

async function refreshAllSeries() {
  const uniquePairs = new Map();
  for (const panel of state.config.panels) {
    for (const metricName of getPanelMetrics(panel)) {
      const key = seriesKey(panel.hostId, metricName);
      if (!uniquePairs.has(key)) {
        uniquePairs.set(key, { hostId: panel.hostId, metricName });
      }
    }
  }
  await Promise.all(
    [...uniquePairs.values()].map(({ hostId, metricName }) => fetchMetricSeries(hostId, metricName)),
  );
  if (state.editingTitleIndex === null && state.draggingPanelIndex === null) {
    renderPanels();
  }
}

async function loadInitialDashboard() {
  try {
    const [hostsRes, catalogRes, dashRes, alertsRes, hermesRes, approvalsRes, remediationsRes, auditRes] = await Promise.all([
      apiFetch('/api/hosts'),
      apiFetch('/api/metrics/catalog'),
      apiFetch('/api/dashboard'),
      apiFetch('/api/alerts'),
      apiFetch('/api/hermes/analyses'),
      apiFetch('/api/approvals'),
      apiFetch('/api/remediations'),
      apiFetch('/api/audit'),
    ]);
    state.hosts = hostsRes.hosts ?? [];
    state.catalog = catalogRes.metrics ?? [];
    state.config = {
      timeRangeMs: dashRes.timeRangeMs ?? 900000,
      panels: Array.isArray(dashRes.panels) ? dashRes.panels : [],
    };
    state.alerts = alertsRes.alerts ?? [];
    state.hermesAnalyses = hermesRes.analyses ?? [];
    state.approvals = approvalsRes.approvals ?? [];
    state.remediations = remediationsRes.executions ?? [];
    state.auditEvents = auditRes.events ?? [];

    populateCatalogSelectors();
    renderPanels();
    renderFilteredViews();

    await refreshAllSeries();
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

async function refreshLiveData() {
  try {
    const [hostsRes, catalogRes, alertsRes, hermesRes, approvalsRes, remediationsRes, auditRes] = await Promise.all([
      apiFetch('/api/hosts'),
      apiFetch('/api/metrics/catalog'),
      apiFetch('/api/alerts'),
      apiFetch('/api/hermes/analyses'),
      apiFetch('/api/approvals'),
      apiFetch('/api/remediations'),
      apiFetch('/api/audit'),
    ]);
    state.hosts = hostsRes.hosts ?? [];
    state.catalog = catalogRes.metrics ?? [];
    state.alerts = alertsRes.alerts ?? [];
    state.hermesAnalyses = hermesRes.analyses ?? [];
    state.approvals = approvalsRes.approvals ?? [];
    state.remediations = remediationsRes.executions ?? [];
    state.auditEvents = auditRes.events ?? [];

    populateCatalogSelectors();
    renderFilteredViews();
    await refreshAllSeries();
  } catch (error) {
    showStatus(error.message, 'error');
  }
}

function startAutoRefresh() {
  stopAutoRefresh();
  const intervalMs = Number(autoRefreshSelect.value);
  if (!state.authenticated || !Number.isFinite(intervalMs) || intervalMs <= 0) return;
  state.refreshTimer = setInterval(() => {
    refreshLiveData();
  }, intervalMs);
}

function stopAutoRefresh() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
}

setupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setupError.hidden = true;
  const formData = new FormData(setupForm);
  const setupToken = String(formData.get('setupToken') ?? '');
  const username = String(formData.get('username') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const confirmPassword = String(formData.get('confirmPassword') ?? '');

  if (password !== confirmPassword) {
    setupError.hidden = false;
    setupError.textContent = 'Passwords do not match.';
    return;
  }

  try {
    const result = await apiFetch('/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ setupToken, username, password }),
    });
    setupForm.reset();
    document.getElementById('login-username').value = result.username || 'engineer';
    state.needsSetup = false;
    state.authenticated = true;
    state.username = result.username;
    renderAuthVisibility();
    await loadInitialDashboard();
    showStatus('Initial engineer account created. First-run setup is now locked.', 'ok');
    startAutoRefresh();
  } catch (error) {
    setupError.hidden = false;
    setupError.textContent = error.message;
  }
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const formData = new FormData(loginForm);
  const username = String(formData.get('username') ?? '');
  const password = String(formData.get('password') ?? '');

  try {
    const result = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    loginForm.reset();
    document.getElementById('login-username').value = result.username || 'engineer';
    state.authenticated = true;
    state.username = result.username;
    renderAuthVisibility();
    showStatus('');
    await loadInitialDashboard();
    startAutoRefresh();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = error.message;
  }
});

logoutBtn.addEventListener('click', async () => {
  stopAutoRefresh();
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  state.authenticated = false;
  state.username = '';
  renderAuthVisibility();
});

detailTabs.forEach((button) => {
  button.addEventListener('click', () => {
    setActiveDetailTab(button.dataset.detailTab);
  });
});

globalSearch.addEventListener('input', () => {
  state.filterQuery = globalSearch.value;
  renderFilteredViews();
});

hostsList.addEventListener('click', (event) => {
  const row = event.target.closest('tr[data-host-id]');
  if (!row) return;
  const hostId = row.dataset.hostId;
  state.selectedHostId = state.selectedHostId === hostId ? null : hostId;
  renderHosts();

  if (state.selectedHostId) {
    const hasOption = [...hostSelect.options].some((opt) => opt.value === state.selectedHostId);
    if (hasOption) {
      hostSelect.value = state.selectedHostId;
      state.selectedMetrics.clear();
      renderMetricComponents();
    }
  }
});

hostSelect.addEventListener('change', () => {
  state.selectedMetrics.clear();
  renderMetricComponents();
});

chartTypePicker.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-chart-type]');
  if (!btn) return;
  setSelectedChartType(btn.dataset.chartType);
});

metricComponentsList.addEventListener('change', (event) => {
  const checkbox = event.target.closest('input[type="checkbox"]');
  if (!checkbox) return;
  const name = checkbox.value;
  if (checkbox.checked) {
    if (state.selectedMetrics.size >= MAX_PANEL_METRICS) {
      checkbox.checked = false;
      showStatus(`Maximum of ${MAX_PANEL_METRICS} metric components per widget.`, 'error');
      return;
    }
    state.selectedMetrics.add(name);
  } else {
    state.selectedMetrics.delete(name);
  }
  showStatus('');
  renderMetricComponents();
});

clearMetricsBtn.addEventListener('click', () => {
  state.selectedMetrics.clear();
  renderMetricComponents();
});

rangeSelect.addEventListener('change', async () => {
  state.config.timeRangeMs = Number(rangeSelect.value);
  await refreshAllSeries();
});

addPanelForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const hostId = hostSelect.value;
  const metricNames = [...state.selectedMetrics];
  const chartType = state.selectedChartType || 'line';
  const title = panelTitleInput.value.trim();

  if (!hostId) {
    showStatus('Select an instance first.', 'error');
    return;
  }
  if (metricNames.length === 0) {
    showStatus('Select at least 1 metric component in step 3.', 'error');
    return;
  }

  const candidateSig = panelDedupeSignature(hostId, chartType, metricNames);
  if (
    state.config.panels.some(
      (p) => panelDedupeSignature(p.hostId, p.chartType || 'line', getPanelMetrics(p)) === candidateSig,
    )
  ) {
    showStatus(`A ${chartTypeLabel(chartType)} panel for ${metricNames.join(' + ')} on ${hostId} is already added.`, 'error');
    return;
  }
  if (state.config.panels.length >= MAX_PANELS) {
    showStatus(`Maximum of ${MAX_PANELS} panels reached.`, 'error');
    return;
  }

  const gaugeMin = parseOptionalNumber(gaugeMinInput.value);
  const gaugeMax = parseOptionalNumber(gaugeMaxInput.value);
  const warnThreshold = parseOptionalNumber(gaugeWarnInput.value);
  const criticalThreshold = parseOptionalNumber(gaugeCriticalInput.value);

  if ([gaugeMin, gaugeMax, warnThreshold, criticalThreshold].some((v) => Number.isNaN(v))) {
    showStatus('Gauge bounds and thresholds must be valid numbers.', 'error');
    return;
  }
  if (gaugeMin !== undefined && gaugeMax !== undefined && gaugeMin >= gaugeMax) {
    showStatus('Gauge Min must be less than Max.', 'error');
    return;
  }
  if (warnThreshold !== undefined && criticalThreshold !== undefined && warnThreshold > criticalThreshold) {
    showStatus('Warning Threshold must be <= Critical Threshold.', 'error');
    return;
  }

  const newPanel = {
    hostId,
    metricName: metricNames[0],
    metricNames,
    chartType,
    ...(title ? { title } : {}),
    ...(chartType === 'gauge' && gaugeMin !== undefined ? { gaugeMin } : {}),
    ...(chartType === 'gauge' && gaugeMax !== undefined ? { gaugeMax } : {}),
    ...(chartType === 'gauge' && warnThreshold !== undefined ? { warnThreshold } : {}),
    ...(chartType === 'gauge' && criticalThreshold !== undefined ? { criticalThreshold } : {}),
    order: state.config.panels.length,
  };

  state.config.panels.push(newPanel);
  for (const name of metricNames) {
    const key = seriesKey(hostId, name);
    if (!state.seriesByKey.has(key)) {
      state.seriesByKey.set(key, { loading: true, samples: [], error: null });
    }
  }
  renderPanels();
  showStatus('');
  panelTitleInput.value = '';
  state.selectedMetrics.clear();
  renderMetricComponents();

  await Promise.all(metricNames.map((name) => fetchMetricSeries(hostId, name)));
  renderPanels();
});

function reorderPanels(fromIndex, toIndex) {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.config.panels.length ||
    toIndex >= state.config.panels.length ||
    fromIndex === toIndex
  ) {
    return;
  }
  const [moved] = state.config.panels.splice(fromIndex, 1);
  state.config.panels.splice(toIndex, 0, moved);
  state.config.panels = state.config.panels.map((p, idx) => ({ ...p, order: idx }));
}

function clearDragClasses() {
  panelsGrid.querySelectorAll('.panel-card').forEach((card) => {
    card.classList.remove('is-dragging', 'is-drag-over');
  });
}

function commitPanelTitle(index, rawValue) {
  if (!Number.isInteger(index) || index < 0 || index >= state.config.panels.length) {
    state.editingTitleIndex = null;
    return;
  }
  state.editingTitleIndex = null;
  const trimmed = String(rawValue ?? '').trim().slice(0, 80);
  const updated = { ...state.config.panels[index] };
  if (trimmed) {
    updated.title = trimmed;
  } else {
    delete updated.title;
  }
  state.config.panels[index] = updated;
  renderPanels();
}

panelsGrid.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const index = Number(button.dataset.index);
  const action = button.dataset.action;
  if (!Number.isInteger(index) || index < 0 || index >= state.config.panels.length) return;

  if (action === 'edit-title') {
    state.editingTitleIndex = index;
    renderPanels();
    const input = panelsGrid.querySelector(`.panel-title-input[data-title-index="${index}"]`);
    if (input) {
      input.focus();
      input.select();
    }
    return;
  }

  state.editingTitleIndex = null;
  if (action === 'remove') {
    state.config.panels.splice(index, 1);
  } else if (action === 'up' && index > 0) {
    [state.config.panels[index - 1], state.config.panels[index]] = [state.config.panels[index], state.config.panels[index - 1]];
  } else if (action === 'down' && index < state.config.panels.length - 1) {
    [state.config.panels[index], state.config.panels[index + 1]] = [state.config.panels[index + 1], state.config.panels[index]];
  }

  state.config.panels = state.config.panels.map((p, idx) => ({ ...p, order: idx }));
  renderPanels();
});

panelsGrid.addEventListener('keydown', (event) => {
  const input = event.target.closest('input.panel-title-input');
  if (!input) return;
  const index = Number(input.dataset.titleIndex);
  if (event.key === 'Enter') {
    event.preventDefault();
    commitPanelTitle(index, input.value);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    state.editingTitleIndex = null;
    renderPanels();
  }
});

panelsGrid.addEventListener('focusout', (event) => {
  const input = event.target.closest('input.panel-title-input');
  if (!input) return;
  const index = Number(input.dataset.titleIndex);
  if (state.editingTitleIndex !== index) return;
  commitPanelTitle(index, input.value);
});

panelsGrid.addEventListener('dragstart', (event) => {
  if (event.target.closest('input, select, button, textarea, a')) {
    event.preventDefault();
    return;
  }
  const card = event.target.closest('.panel-card[data-panel-index]');
  if (!card) return;
  const index = Number(card.dataset.panelIndex);
  if (!Number.isInteger(index)) return;

  state.draggingPanelIndex = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
  }
  card.classList.add('is-dragging');
});

panelsGrid.addEventListener('dragover', (event) => {
  if (state.draggingPanelIndex === null) return;
  const card = event.target.closest('.panel-card[data-panel-index]');
  if (!card) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move';
  }
  const targetIndex = Number(card.dataset.panelIndex);
  panelsGrid.querySelectorAll('.panel-card.is-drag-over').forEach((el) => {
    if (el !== card) el.classList.remove('is-drag-over');
  });
  if (targetIndex !== state.draggingPanelIndex) {
    card.classList.add('is-drag-over');
  }
});

panelsGrid.addEventListener('dragleave', (event) => {
  const card = event.target.closest('.panel-card[data-panel-index]');
  if (!card) return;
  if (!event.relatedTarget || !card.contains(event.relatedTarget)) {
    card.classList.remove('is-drag-over');
  }
});

panelsGrid.addEventListener('drop', (event) => {
  if (state.draggingPanelIndex === null) return;
  const card = event.target.closest('.panel-card[data-panel-index]');
  const fromIndex = state.draggingPanelIndex;
  state.draggingPanelIndex = null;
  clearDragClasses();
  if (!card) return;

  event.preventDefault();
  const toIndex = Number(card.dataset.panelIndex);
  if (Number.isInteger(fromIndex) && Number.isInteger(toIndex) && fromIndex !== toIndex) {
    reorderPanels(fromIndex, toIndex);
    renderPanels();
  }
});

panelsGrid.addEventListener('dragend', () => {
  state.draggingPanelIndex = null;
  clearDragClasses();
});

panelsGrid.addEventListener('change', (event) => {
  const select = event.target.closest('select[data-action="chartType"]');
  if (!select) return;
  const index = Number(select.dataset.index);
  if (!Number.isInteger(index) || index < 0 || index >= state.config.panels.length) return;
  state.config.panels[index] = {
    ...state.config.panels[index],
    chartType: select.value,
  };
  renderPanels();
});

saveViewBtn.addEventListener('click', async () => {
  try {
    const payload = {
      timeRangeMs: state.config.timeRangeMs,
      panels: state.config.panels.map((panel, index) => {
        const metricNames = getPanelMetrics(panel);
        const out = {
          hostId: panel.hostId,
          metricName: metricNames[0],
          metricNames,
          chartType: panel.chartType || 'line',
          order: index,
        };
        if (panel.title) out.title = panel.title;
        if (panel.gaugeMin !== undefined) out.gaugeMin = panel.gaugeMin;
        if (panel.gaugeMax !== undefined) out.gaugeMax = panel.gaugeMax;
        if (panel.warnThreshold !== undefined) out.warnThreshold = panel.warnThreshold;
        if (panel.criticalThreshold !== undefined) out.criticalThreshold = panel.criticalThreshold;
        return out;
      }),
    };
    const saved = await apiFetch('/api/dashboard', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    state.config = {
      timeRangeMs: saved.timeRangeMs,
      panels: saved.panels,
    };
    showStatus('Dashboard view saved to PostgreSQL.', 'ok');
    const auditRes = await apiFetch('/api/audit');
    state.auditEvents = auditRes.events ?? [];
    renderAudit();
  } catch (error) {
    showStatus(error.message, 'error');
  }
});

alertsList.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-analyze-alert]');
  if (!button) return;
  const alertId = button.dataset.analyzeAlert;
  if (!alertId) return;

  button.disabled = true;
  try {
    await apiFetch(`/api/alerts/${encodeURIComponent(alertId)}/analyze`, { method: 'POST' });
    showStatus(`Hermes analysis recorded for alert #${alertId}.`, 'ok');
    const [hermesRes, auditRes] = await Promise.all([
      apiFetch('/api/hermes/analyses'),
      apiFetch('/api/audit'),
    ]);
    state.hermesAnalyses = hermesRes.analyses ?? [];
    state.auditEvents = auditRes.events ?? [];
    renderHermesAnalyses();
    renderAudit();
  } catch (error) {
    showStatus(error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

hermesList.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-request-approval]');
  if (!button) return;
  const analysisId = button.dataset.requestApproval;
  if (!analysisId) return;

  button.disabled = true;
  try {
    await apiFetch('/api/approvals', {
      method: 'POST',
      body: JSON.stringify({ analysisId }),
    });
    showStatus(`Approval requested for Hermes analysis #${analysisId}.`, 'ok');
    const [approvalsRes, auditRes] = await Promise.all([
      apiFetch('/api/approvals'),
      apiFetch('/api/audit'),
    ]);
    state.approvals = approvalsRes.approvals ?? [];
    state.auditEvents = auditRes.events ?? [];
    renderApprovals();
    renderAudit();
  } catch (error) {
    showStatus(error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

approvalsList.addEventListener('click', async (event) => {
  const decideBtn = event.target.closest('button[data-decide-approval]');
  if (decideBtn) {
    const approvalId = decideBtn.dataset.decideApproval;
    const decision = decideBtn.dataset.decision;
    if (!approvalId || !decision) return;

    decideBtn.disabled = true;
    try {
      await apiFetch(`/api/approvals/${encodeURIComponent(approvalId)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      showStatus(`Approval #${approvalId} marked as ${decision === 'approve' ? 'approved' : 'rejected'}.`, 'ok');
      const [approvalsRes, auditRes] = await Promise.all([
        apiFetch('/api/approvals'),
        apiFetch('/api/audit'),
      ]);
      state.approvals = approvalsRes.approvals ?? [];
      state.auditEvents = auditRes.events ?? [];
      renderApprovals();
      renderAudit();
    } catch (error) {
      showStatus(error.message, 'error');
    } finally {
      decideBtn.disabled = false;
    }
    return;
  }

  const execBtn = event.target.closest('button[data-execute-approval]');
  if (execBtn) {
    const approvalId = execBtn.dataset.executeApproval;
    if (!approvalId) return;

    execBtn.disabled = true;
    try {
      await apiFetch(`/api/approvals/${encodeURIComponent(approvalId)}/execute`, { method: 'POST' });
      showStatus(`Queued whitelisted remediation execution for approval #${approvalId}.`, 'ok');
      const [remediationsRes, auditRes] = await Promise.all([
        apiFetch('/api/remediations'),
        apiFetch('/api/audit'),
      ]);
      state.remediations = remediationsRes.executions ?? [];
      state.auditEvents = auditRes.events ?? [];
      renderRemediations();
      renderAudit();
    } catch (error) {
      showStatus(error.message, 'error');
    } finally {
      execBtn.disabled = false;
    }
  }
});

refreshBtn.addEventListener('click', () => {
  refreshLiveData();
});

autoRefreshSelect.addEventListener('change', () => {
  startAutoRefresh();
});

async function bootstrap() {
  try {
    const session = await apiFetch('/auth/session');
    state.authenticated = Boolean(session.authenticated);
    state.needsSetup = Boolean(session.needsSetup);
    state.username = session.username ?? '';
  } catch {
    state.authenticated = false;
    state.needsSetup = false;
  }
  renderAuthVisibility();
  if (state.authenticated) {
    await loadInitialDashboard();
    startAutoRefresh();
  }
}

bootstrap();
