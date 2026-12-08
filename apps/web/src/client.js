import { escapeHtml } from './escape.js';
import { renderTimeSeriesChart } from './chart.js';

const state = {
  authenticated: false,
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
  loading: false,
  refreshTimer: null,
};

const loginView = document.getElementById('login-view');
const appView = document.getElementById('app-view');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const sessionUser = document.getElementById('session-user');
const globalStatus = document.getElementById('global-status');
const hostsList = document.getElementById('hosts-list');
const hostSelect = document.getElementById('host-select');
const metricSelect = document.getElementById('metric-select');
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

function panelKey(panel) {
  return `${panel.hostId}\u0000${panel.metricName}`;
}

function formatTimestamp(ms) {
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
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

  if (response.status === 401 && url !== '/auth/login') {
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
  loginView.hidden = state.authenticated;
  appView.hidden = !state.authenticated;
  sessionUser.textContent = state.authenticated ? `Signed in as ${state.username}` : '';
}

function renderHosts() {
  if (state.hosts.length === 0) {
    hostsList.innerHTML = '<div class="empty-state">No hosts have ingested metrics yet.</div>';
    return;
  }

  hostsList.innerHTML = state.hosts
    .map((host) => {
      const badgeClass = host.status === 'healthy' ? 'badge-healthy' : 'badge-stale';
      return `
        <article class="host-card">
          <div class="host-top">
            <strong>${escapeHtml(host.hostId)}</strong>
            <span class="badge ${badgeClass}">${escapeHtml(host.status)}</span>
          </div>
          <div class="host-meta">Last heartbeat: ${escapeHtml(formatTimestamp(host.lastHeartbeat))}</div>
          <div class="host-meta">Last sample: ${escapeHtml(formatTimestamp(host.lastSampleAt))}</div>
        </article>
      `;
    })
    .join('');
}

function populateCatalogSelectors() {
  const previousHost = hostSelect.value;
  const previousMetric = metricSelect.value;

  const hosts = [...new Set(state.catalog.map((item) => item.hostId))];
  if (hosts.length === 0) {
    hostSelect.innerHTML = '<option value="">No hosts available</option>';
    metricSelect.innerHTML = '<option value="">No metrics discovered</option>';
    hostSelect.disabled = true;
    metricSelect.disabled = true;
    return;
  }

  hostSelect.disabled = false;
  metricSelect.disabled = false;

  hostSelect.innerHTML = hosts
    .map((host) => `<option value="${escapeHtml(host)}">${escapeHtml(host)}</option>`)
    .join('');

  if (hosts.includes(previousHost)) {
    hostSelect.value = previousHost;
  }

  updateMetricOptions(previousMetric);
}

function updateMetricOptions(preferredMetric = '') {
  const selectedHost = hostSelect.value;
  const metricsForHost = state.catalog.filter((item) => item.hostId === selectedHost);
  if (metricsForHost.length === 0) {
    metricSelect.innerHTML = '<option value="">No metrics for host</option>';
    metricSelect.disabled = true;
    return;
  }
  metricSelect.disabled = false;
  metricSelect.innerHTML = metricsForHost
    .map(
      (item) =>
        `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)} (${escapeHtml(item.unit)})</option>`,
    )
    .join('');
  if (metricsForHost.some((item) => item.name === preferredMetric)) {
    metricSelect.value = preferredMetric;
  }
}

function getMetricUnit(hostId, metricName) {
  const found = state.catalog.find((item) => item.hostId === hostId && item.name === metricName);
  return found ? found.unit : '';
}

function renderPanels() {
  rangeSelect.value = String(state.config.timeRangeMs);

  if (state.config.panels.length === 0) {
    panelsGrid.innerHTML =
      '<div class="empty-state">No panels configured yet. Select a discovered host and metric above, then click Add Panel.</div>';
    return;
  }

  panelsGrid.innerHTML = state.config.panels
    .map((panel, index) => {
      const key = panelKey(panel);
      const entry = state.seriesByKey.get(key);
      const unit = getMetricUnit(panel.hostId, panel.metricName);

      let bodyHtml;
      if (!entry || entry.loading) {
        bodyHtml = '<div class="empty-state">Loading metric samples...</div>';
      } else if (entry.error) {
        bodyHtml = `<div class="status-banner error">${escapeHtml(entry.error)}</div>`;
      } else {
        bodyHtml = renderTimeSeriesChart({
          hostId: panel.hostId,
          metricName: panel.metricName,
          unit,
          samples: entry.samples,
        });
      }

      return `
        <article class="panel-card" data-panel-index="${index}">
          <div class="panel-header">
            <div>
              <div class="panel-title">${escapeHtml(panel.metricName)}</div>
              <div class="panel-sub">Host: ${escapeHtml(panel.hostId)}${unit ? ` · Unit: ${escapeHtml(unit)}` : ''}</div>
            </div>
            <div class="panel-actions">
              <button type="button" class="btn" data-action="up" data-index="${index}" ${index === 0 ? 'disabled' : ''} aria-label="Move panel up">↑</button>
              <button type="button" class="btn" data-action="down" data-index="${index}" ${index === state.config.panels.length - 1 ? 'disabled' : ''} aria-label="Move panel down">↓</button>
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
  if (state.alerts.length === 0) {
    alertsList.innerHTML = '<div class="empty-state">No persisted alerts recorded yet.</div>';
    return;
  }

  alertsList.innerHTML = state.alerts
    .map((alert) => {
      const badgeClass = alert.status === 'open' ? 'badge-open' : 'badge-resolved';
      return `
        <article class="record-item">
          <div class="record-top">
            <strong>${escapeHtml(alert.alertType)} — ${escapeHtml(alert.hostId)}</strong>
            <span class="badge ${badgeClass}">${escapeHtml(alert.status)}</span>
          </div>
          <div class="record-meta">Opened: ${escapeHtml(formatTimestamp(alert.openedAt))}</div>
          ${alert.resolvedAt ? `<div class="record-meta">Resolved: ${escapeHtml(formatTimestamp(alert.resolvedAt))}</div>` : ''}
          <div class="record-actions">
            <button type="button" class="btn" data-analyze-alert="${escapeHtml(alert.id)}">Analyze with Hermes</button>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderHermesAnalyses() {
  if (state.hermesAnalyses.length === 0) {
    hermesList.innerHTML = '<div class="empty-state">No Hermes analyses generated yet. Click "Analyze with Hermes" on an alert.</div>';
    return;
  }

  hermesList.innerHTML = state.hermesAnalyses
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
            <strong>${escapeHtml(analysis.alertType)} — ${escapeHtml(analysis.hostId)}</strong>
            <span class="badge ${confClass}">${escapeHtml(analysis.confidence)}</span>
          </div>
          <div>${escapeHtml(analysis.diagnosis)}</div>
          <div class="record-meta">Action: <strong>${escapeHtml(actionText)}</strong>${analysis.targetService ? ` · Service: ${escapeHtml(analysis.targetService)}` : ''}</div>
          <div class="record-meta">Analyzed: ${escapeHtml(formatTimestamp(analysis.createdAt))}</div>
          ${analysis.recommendedAction ? `<div class="record-actions"><button type="button" class="btn" data-request-approval="${escapeHtml(analysis.id)}">Request Approval</button></div>` : ''}
        </article>
      `;
    })
    .join('');
}

function renderApprovals() {
  if (state.approvals.length === 0) {
    approvalsList.innerHTML = '<div class="empty-state">No approval requests created yet.</div>';
    return;
  }

  approvalsList.innerHTML = state.approvals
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
            <button type="button" class="btn btn-primary" data-execute-approval="${escapeHtml(req.id)}">Queue Execution</button>
          </div>
        `;
      }
      return `
        <article class="record-item">
          <div class="record-top">
            <strong>#${escapeHtml(req.id)} · ${escapeHtml(req.action)} — ${escapeHtml(req.hostId)}</strong>
            <span class="badge ${statusClass}">${escapeHtml(req.status)}</span>
          </div>
          <div>${escapeHtml(req.diagnosis)}</div>
          <div class="record-meta">Requested by: ${escapeHtml(req.requestedBy)} · Channel: ${escapeHtml(req.channel)}${req.targetService ? ` · Service: ${escapeHtml(req.targetService)}` : ''}</div>
          ${req.decidedBy ? `<div class="record-meta">Decided by: ${escapeHtml(req.decidedBy)}${req.decisionNote ? ` (${escapeHtml(req.decisionNote)})` : ''}</div>` : ''}
          ${actionsHtml}
        </article>
      `;
    })
    .join('');
}

function renderRemediations() {
  if (state.remediations.length === 0) {
    remediationsList.innerHTML = '<div class="empty-state">No remediation executions recorded yet.</div>';
    return;
  }

  remediationsList.innerHTML = state.remediations
    .map((exec) => {
      const statusClass = `badge-${exec.status}`;
      const output = exec.errorMessage || exec.stderr || exec.stdout || '';
      return `
        <article class="record-item">
          <div class="record-top">
            <strong>#${escapeHtml(exec.id)} · ${escapeHtml(exec.commandSummary)}</strong>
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
  if (state.auditEvents.length === 0) {
    auditList.innerHTML = '<div class="empty-state">No audit events recorded yet.</div>';
    return;
  }

  auditList.innerHTML = state.auditEvents
    .map((event) => `
      <article class="record-item">
        <div class="record-top">
          <strong>${escapeHtml(event.eventType)}</strong>
          <span class="record-meta">${escapeHtml(formatTimestamp(event.createdAt))}</span>
        </div>
        <div>${escapeHtml(event.summary)}</div>
        <div class="record-meta">Actor: ${escapeHtml(event.actor)}${event.hostId ? ` · Host: ${escapeHtml(event.hostId)}` : ''}</div>
      </article>
    `)
    .join('');
}

async function fetchPanelSeries(panel) {
  const key = panelKey(panel);
  const to = Date.now() + 1;
  const from = to - state.config.timeRangeMs;
  try {
    const params = new URLSearchParams({
      hostId: panel.hostId,
      name: panel.metricName,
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
  await Promise.all(state.config.panels.map((panel) => fetchPanelSeries(panel)));
  renderPanels();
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

    renderHosts();
    populateCatalogSelectors();
    renderPanels();
    renderAlerts();
    renderHermesAnalyses();
    renderApprovals();
    renderRemediations();
    renderAudit();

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

    renderHosts();
    populateCatalogSelectors();
    renderAlerts();
    renderHermesAnalyses();
    renderApprovals();
    renderRemediations();
    renderAudit();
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

hostSelect.addEventListener('change', () => {
  updateMetricOptions();
});

rangeSelect.addEventListener('change', async () => {
  state.config.timeRangeMs = Number(rangeSelect.value);
  await refreshAllSeries();
});

addPanelForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const hostId = hostSelect.value;
  const metricName = metricSelect.value;
  if (!hostId || !metricName) return;

  if (state.config.panels.some((p) => p.hostId === hostId && p.metricName === metricName)) {
    showStatus(`Panel for ${metricName} on ${hostId} is already added.`, 'error');
    return;
  }
  if (state.config.panels.length >= 12) {
    showStatus('Maximum of 12 panels reached.', 'error');
    return;
  }

  const newPanel = { hostId, metricName, order: state.config.panels.length };
  state.config.panels.push(newPanel);
  state.seriesByKey.set(panelKey(newPanel), { loading: true, samples: [], error: null });
  renderPanels();
  showStatus('');
  await fetchPanelSeries(newPanel);
  renderPanels();
});

panelsGrid.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const index = Number(button.dataset.index);
  const action = button.dataset.action;
  if (!Number.isInteger(index) || index < 0 || index >= state.config.panels.length) return;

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

saveViewBtn.addEventListener('click', async () => {
  try {
    const payload = {
      timeRangeMs: state.config.timeRangeMs,
      panels: state.config.panels.map((panel, index) => ({
        hostId: panel.hostId,
        metricName: panel.metricName,
        order: index,
      })),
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
    state.username = session.username ?? '';
  } catch {
    state.authenticated = false;
  }
  renderAuthVisibility();
  if (state.authenticated) {
    await loadInitialDashboard();
    startAutoRefresh();
  }
}

bootstrap();
