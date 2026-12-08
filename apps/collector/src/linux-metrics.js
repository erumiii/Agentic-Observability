import { readFile as readHostFile } from 'node:fs/promises';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { loadavg } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildMetricPayload } from './protocol.js';

const execFile = promisify(execFileCallback);

function cpuTimes(text) {
  const fields = text.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  return { total: fields.reduce((sum, n) => sum + n, 0), idle: fields[3] + fields[4] };
}

export function parseCpu(before, after) {
  const previous = cpuTimes(before);
  const current = cpuTimes(after);
  const total = current.total - previous.total;
  return total > 0 ? Math.round((1 - (current.idle - previous.idle) / total) * 10000) / 100 : 0;
}

export function parseMemory(text) {
  const totalKb = Number(text.match(/^MemTotal:\s+(\d+) kB/m)?.[1]);
  const availableKb = Number(text.match(/^MemAvailable:\s+(\d+) kB/m)?.[1]);
  if (!Number.isFinite(totalKb) || !Number.isFinite(availableKb)) throw new Error('Invalid /proc/meminfo');
  return { usedMb: (totalKb - availableKb) / 1024, totalMb: totalKb / 1024 };
}

export function parseNetwork(text) {
  let receivedBytes = 0;
  let transmittedBytes = 0;
  for (const line of text.split('\n')) {
    if (!line.includes(':')) continue;
    const [device, counters] = line.split(':', 2);
    if (device.trim() === 'lo') continue;
    const fields = counters.trim().split(/\s+/).map(Number);
    receivedBytes += fields[0];
    transmittedBytes += fields[8];
  }
  return { receivedBytes, transmittedBytes };
}

async function isServiceActive(unit) {
  try {
    await execFile('systemctl', ['is-active', '--quiet', unit]);
    return true;
  } catch (error) {
    if (error.code === 3) return false;
    throw error;
  }
}

export async function readLinuxMetrics({ hostId, timestamp = Date.now(), serviceName, serviceActive = isServiceActive, readFile = readHostFile, disk = async () => (await execFile('df', ['-B1', '--output=size,used,avail', '/'])).stdout, wait = () => sleep(250), load = loadavg }) {
  const before = await readFile('/proc/stat', 'utf8');
  await wait();
  const after = await readFile('/proc/stat', 'utf8');
  const memory = parseMemory(await readFile('/proc/meminfo', 'utf8'));
  const network = parseNetwork(await readFile('/proc/net/dev', 'utf8'));
  const [size, used] = (await disk()).trim().split('\n').at(-1).trim().split(/\s+/).map(Number);
  const values = [
    ['cpu.utilization', parseCpu(before, after), 'percent'],
    ['memory.used', memory.usedMb, 'mb'], ['memory.total', memory.totalMb, 'mb'],
    ['disk.used', used / 1073741824, 'gb'], ['disk.total', size / 1073741824, 'gb'],
    ['network.rx_bytes', network.receivedBytes, 'bytes'], ['network.tx_bytes', network.transmittedBytes, 'bytes'],
    ['load.1m', load()[0], 'count'], ['host.heartbeat', 1, 'count'],
  ];
  if (serviceName) values.push(['service.active', Number(await serviceActive(serviceName)), 'boolean']);
  if (values.some(([, value]) => !Number.isFinite(value))) throw new Error('Invalid Linux host metrics');
  return values.map(([name, value, unit]) => buildMetricPayload({ hostId, name, value, unit, timestamp }));
}
