import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const WHITELIST_ACTIONS = [
  'restart_service',
  'scale_service',
  'clear_queue',
  'toggle_mode',
];

const WHITELIST_SET = new Set(WHITELIST_ACTIONS);
const SERVICE_NAME_RE = /^[a-zA-Z0-9@._-]{1,128}$/;
const MAX_OUTPUT_CHARS = 4096;

function truncateOutput(text) {
  if (typeof text !== 'string') return '';
  return text.length > MAX_OUTPUT_CHARS ? text.slice(0, MAX_OUTPUT_CHARS) : text;
}

/**
 * Validate action and targetService and map them to a fixed execFile command without a shell.
 */
export function resolveWhitelistedCommand({ action, targetService } = {}) {
  if (!WHITELIST_SET.has(action)) {
    return { ok: false, error: `Action "${action}" is not whitelisted` };
  }
  if (
    typeof targetService !== 'string' ||
    !SERVICE_NAME_RE.test(targetService) ||
    targetService.includes('..') ||
    targetService.startsWith('-')
  ) {
    return { ok: false, error: 'Valid targetService is required for whitelisted execution' };
  }

  let args;
  if (action === 'restart_service') args = ['restart', targetService];
  else if (action === 'scale_service') args = ['reload-or-restart', targetService];
  else if (action === 'clear_queue') args = ['kill', '-s', 'HUP', targetService];
  else if (action === 'toggle_mode') args = ['reload', targetService];

  const bin = 'systemctl';
  return {
    ok: true,
    bin,
    args,
    summary: `${bin} ${args.join(' ')}`,
  };
}

async function defaultExecFile(bin, args, options) {
  return execFileAsync(bin, args, {
    ...options,
    maxBuffer: 65536,
    shell: false,
  });
}

/**
 * Execute a whitelisted remediation action directly via execFile (never shell)
 * and capture bounded stdout, stderr, exit code, and failure details.
 */
export async function executeWhitelistedAction(
  { action, targetService },
  { runCommand = defaultExecFile, timeoutMs = 15000 } = {},
) {
  const resolved = resolveWhitelistedCommand({ action, targetService });
  if (!resolved.ok) {
    return {
      status: 'failed',
      commandSummary: '(rejected)',
      exitCode: null,
      stdout: '',
      stderr: '',
      errorMessage: resolved.error,
    };
  }

  try {
    const result = await runCommand(resolved.bin, resolved.args, { timeout: timeoutMs });
    return {
      status: 'succeeded',
      commandSummary: resolved.summary,
      exitCode: 0,
      stdout: truncateOutput(result?.stdout ?? ''),
      stderr: truncateOutput(result?.stderr ?? ''),
      errorMessage: null,
    };
  } catch (error) {
    const exitCode = Number.isInteger(error?.code) ? error.code : null;
    return {
      status: 'failed',
      commandSummary: resolved.summary,
      exitCode,
      stdout: truncateOutput(error?.stdout ?? ''),
      stderr: truncateOutput(error?.stderr ?? ''),
      errorMessage: error?.message ?? 'Execution failed',
    };
  }
}

/**
 * Poll the backend for queued approved remediations assigned to hostId,
 * execute each whitelisted action, and report the outcome back to the backend.
 */
export async function pollAndExecuteRemediations({
  hostId,
  backendUrl,
  token,
  request = fetch,
  execute = executeWhitelistedAction,
}) {
  const pendingUrl = new URL(`/remediations/pending?hostId=${encodeURIComponent(hostId)}`, backendUrl).toString();
  const pendingRes = await request(pendingUrl, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!pendingRes.ok) {
    throw new Error(`Remediation poll failed: HTTP ${pendingRes.status}`);
  }
  const payload = await pendingRes.json();
  const executions = Array.isArray(payload?.executions) ? payload.executions : [];
  const results = [];

  for (const exec of executions) {
    const outcome = await execute({
      action: exec.action,
      targetService: exec.targetService,
    });
    const resultUrl = new URL(`/remediations/${encodeURIComponent(exec.id)}/result`, backendUrl).toString();
    const reportRes = await request(resultUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: outcome.status,
        exitCode: outcome.exitCode,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        errorMessage: outcome.errorMessage,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!reportRes.ok) {
      throw new Error(`Remediation result report failed: HTTP ${reportRes.status}`);
    }
    results.push({ id: exec.id, status: outcome.status });
  }

  return results;
}
