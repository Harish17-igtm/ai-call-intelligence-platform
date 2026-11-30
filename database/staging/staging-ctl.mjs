#!/usr/bin/env node
// staging-ctl.mjs - start / stop / status of the local STAGING backend (the staging PostgreSQL, Redis and RustFS containers are only started, never removed).
//   node database/staging/staging-ctl.mjs start | run | stop | status
// The backend reads its environment from the ONE root file <project>/.env (never printed). It never deletes a Docker volume.
//
// Process identity (added): a listener on the API port is NOT assumed to be the staging backend. This controller records the PID and the
// process creation time it started, and it only reports "running", refuses to start over, or stops a process that matches that record.
// A stale PID file (process gone, or the PID reused by another program) is detected and never acted on.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND = join(ROOT, 'backend');
const BASE = 'C:/ai-call-staging'; const SEC = `${BASE}/secrets`; const LOGS = `${BASE}/logs`; const PID = `${BASE}/backend.pid`; const PROC = `${BASE}/backend.proc.json`;
const API_PORT = 4000;
const CONTAINERS = ['aicall-staging-pg', 'aicall-staging-redis', 'aicall-staging-rustfs'];
const cmd = process.argv[2];

const ENV_FILE = join(ROOT, '.env');
const readEnv = () => Object.fromEntries(readFileSync(ENV_FILE, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const healthy = async () => { try { return (await fetch(`http://127.0.0.1:${API_PORT}/health`, { signal: AbortSignal.timeout(3000) })).status === 200; } catch { return false; } };

// ---- process identity helpers (Windows PowerShell; read-only) ----
const ps = (script) => (spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).stdout ?? '').trim();
const procInfo = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const out = ps(`$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if($p){ [pscustomobject]@{pid=[int]$p.ProcessId;name=$p.Name;parent=[int]$p.ParentProcessId;created=$p.CreationDate.ToString('o');cmd=$p.CommandLine} | ConvertTo-Json -Compress }`);
  try { return out ? JSON.parse(out) : null; } catch { return null; }
};
const listenerPid = (port) => { const n = Number(ps(`(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`)); return Number.isInteger(n) && n > 0 ? n : null; };
const redact = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/(password|secret|token|key)=\S+/gi, '$1=<redacted>');
const norm = (s) => String(s ?? '').replace(/\//g, '\\').toLowerCase();
/** The command line this controller starts: node ...\backend\node_modules\tsx\dist\cli.mjs src/server.ts (no --env-file: the environment is injected). */
const looksLikeStagingLauncher = (info) => !!info && norm(info.cmd).includes(norm(BACKEND)) && norm(info.cmd).includes('tsx\\dist\\cli.mjs') && norm(info.cmd).includes('src\\server.ts') && !norm(info.cmd).includes(' watch ');
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

function identity() {
  const recorded = existsSync(PID) ? Number(readFileSync(PID, 'utf8').trim()) : null;
  const meta = existsSync(PROC) ? readJson(PROC) : null;
  const recInfo = recorded ? procInfo(recorded) : null;
  // alive AND (when a creation time was recorded for this PID) the same process, not a reused PID
  const recordedAlive = !!recInfo && (!meta || meta.pid !== recorded || meta.created === recInfo.created);
  const lp = listenerPid(API_PORT);
  const lInfo = lp ? procInfo(lp) : null;
  const owned = !!(lp && recordedAlive && looksLikeStagingLauncher(recInfo) && (lp === recorded || lInfo?.parent === recorded));
  return { recorded, meta, recInfo, recordedAlive, lp, lInfo, owned };
}
function describeForeign(id) {
  const c = redact(id.lInfo?.cmd);
  const envFile = /--env-file=(\S+)/.exec(c)?.[1];
  console.error(`port ${API_PORT} is held by PID ${id.lp} (${id.lInfo?.name ?? 'unknown'}, parent ${id.lInfo?.parent ?? '?'}), which this controller did not start.`);
  console.error(`  command: ${c.slice(0, 220)}`);
  if (envFile) console.error(`  it was started with --env-file=${envFile}${/[\\/]backend[\\/]\.env$|^\.env$/i.test(envFile) ? '  -> that is backend\\.env, the SOURCE scratch database, not staging' : ''}`);
  console.error('  Nothing was started or stopped. Stop it from the terminal that started it (Ctrl+C), then run this command again.');
}
const startContainers = () => { for (const c of CONTAINERS) spawnSync('docker', ['start', c]); };   // no-op when running; never creates or removes

if (cmd === 'start') {
  if (!existsSync(ENV_FILE)) { console.error(`no root environment file: ${ENV_FILE} is missing`); process.exit(2); }
  if (spawnSync('docker', ['info', '--format', '{{.ServerVersion}}']).status !== 0) { console.error('Docker Desktop is not running: the staging database is in a container. Start Docker Desktop, wait for "Engine running", then retry.'); process.exit(2); }
  startContainers();
  const id = identity();
  if (id.lp) {
    if (id.owned && await healthy()) { console.log(`staging backend already running (PID ${id.recorded}, listener ${id.lp})`); process.exit(0); }
    describeForeign(id); process.exit(3);
  }
  if (id.recorded && !id.recordedAlive) console.log(`note: stale PID file (${id.recorded} is not the staging backend any more); it will be replaced`);
  mkdirSync(LOGS, { recursive: true });
  const out = openSync(`${LOGS}/backend.out.log`, 'a'); const err = openSync(`${LOGS}/backend.err.log`, 'a');
  const tsx = join(BACKEND, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsx, 'src/server.ts'], { cwd: BACKEND, env: { ...process.env, ...readEnv() }, stdio: ['ignore', out, err], detached: true });
  child.unref(); closeSync(out); closeSync(err);
  writeFileSync(PID, String(child.pid));
  await new Promise((r) => setTimeout(r, 1500));
  const born = procInfo(child.pid);
  writeFileSync(PROC, JSON.stringify({ pid: child.pid, created: born?.created ?? null, startedAt: new Date().toISOString() }));
  let up = false;
  for (let i = 0; i < 90 && !up; i += 1) { await new Promise((r) => setTimeout(r, 1000)); up = await healthy(); }
  const after = identity();
  console.log(up ? `backend started on http://localhost:${API_PORT} (launcher PID ${child.pid}, listener PID ${after.lp}, owned by this controller: ${after.owned})` : 'backend did not become healthy; see C:/ai-call-staging/logs');
  process.exit(up ? 0 : 1);
} else if (cmd === 'run') {
  // foreground: the backend lives as long as this command (use it where a detached child would be killed with its parent)
  if (!existsSync(ENV_FILE)) { console.error(`no root environment file: ${ENV_FILE} is missing`); process.exit(2); }
  const id = identity(); if (id.lp) { describeForeign(id); process.exit(3); }
  startContainers();
  mkdirSync(LOGS, { recursive: true });
  const out = openSync(`${LOGS}/backend.out.log`, 'a'); const err = openSync(`${LOGS}/backend.err.log`, 'a');
  const tsx = join(BACKEND, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsx, 'src/server.ts'], { cwd: BACKEND, env: { ...process.env, ...readEnv() }, stdio: ['ignore', out, err] });
  child.on('exit', (code) => process.exit(code ?? 1));
} else if (cmd === 'stop') {
  const id = identity();
  if (!id.recorded) { console.log('no backend pid file; nothing stopped'); if (id.lp) describeForeign(id); process.exit(0); }
  if (!id.recInfo) { rmSync(PID, { force: true }); rmSync(PROC, { force: true }); console.log(`stale PID file removed (process ${id.recorded} no longer exists); nothing stopped`); if (id.lp) describeForeign(id); process.exit(0); }
  if (!id.recordedAlive || !looksLikeStagingLauncher(id.recInfo)) {
    console.error(`REFUSED: PID ${id.recorded} is not the staging backend this controller started (${redact(id.recInfo.cmd).slice(0, 160)}). The PID file is stale. Nothing was stopped.`);
    process.exit(3);
  }
  spawnSync('taskkill', ['/PID', String(id.recorded), '/T', '/F']);   // its own launcher and the API child only; Windows offers no graceful signal from outside
  rmSync(PID, { force: true }); rmSync(PROC, { force: true }); console.log(`staging backend stopped (PID ${id.recorded} and its child)`);
} else if (cmd === 'status') {
  const h = await healthy(); const id = identity();
  console.log(`backend healthy: ${h}`);
  const state = !id.lp ? (id.recorded && !id.recordedAlive ? `DOWN (stale PID file: ${id.recorded} is gone or reused)` : 'DOWN') : id.owned ? 'RUNNING - the staging backend started by this controller' : 'FOREIGN - port 4000 is held by a process this controller did not start (NOT the staging backend)';
  console.log(`backend state  : ${state}`);
  if (id.lp) { console.log(`listener PID   : ${id.lp} (parent ${id.lInfo?.parent ?? '?'}, started ${id.lInfo?.created ?? '?'})`); console.log(`listener cmd   : ${redact(id.lInfo?.cmd).slice(0, 200)}`); if (!id.owned) describeForeign(id); }
  const r = spawnSync('docker', ['ps', '--filter', 'label=aicall-staging=1', '--format', '{{.Names}} {{.Status}}']); console.log(r.status === 0 ? r.stdout.toString().trim() : 'docker: not reachable (is Docker Desktop running?)');
} else { console.error('usage: staging-ctl.mjs start|run|stop|status'); process.exit(2); }
