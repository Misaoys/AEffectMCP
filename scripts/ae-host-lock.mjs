import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const lockDir = path.join(os.tmpdir(), 'AEffectMCP-host-control-v1');
const ownerPath = path.join(lockDir, 'owner.json');
const uncertainPath = path.join(lockDir, 'uncertain.json');
const startupAttemptPath = path.join(lockDir, 'startup-attempt.json');

async function removeFile(file) {
  await fs.unlink(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { if (e.code === 'ESRCH') return false; throw e; }
}

export async function hostLockStatus() {
  const info = await fs.lstat(lockDir).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!info) return { state: 'idle' };
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid AE host lock directory');
  const owner = await readJson(ownerPath);
  const uncertain = await readJson(uncertainPath);
  if (!owner) return { state: 'acquiring_or_releasing' };
  return { state: uncertain ? 'unknown' : isAlive(owner.pid) ? 'running' : 'owner_exited', owner, uncertain };
}

export async function withHostLock(meta, run, mayMutate = true) {
  try { await fs.mkdir(lockDir); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const status = await hostLockStatus();
    throw new Error('AE host busy or blocked; no command was dispatched. Inspect ae_host_lock_status. Run: ' + (status.owner?.runId || status.state));
  }
  let dispatched = false, terminal = false, retain = false;
  const controls = {
    dispatched() { dispatched = true; },
    terminal() { terminal = true; },
    async defer(reason) {
      retain = true;
      await fs.writeFile(uncertainPath, JSON.stringify({ time: new Date().toISOString(), error: reason }), { flag: 'wx' });
    }
  };
  try {
    await fs.writeFile(ownerPath, JSON.stringify({ ...meta, pid: process.pid, startedAt: new Date().toISOString() }), { flag: 'wx' });
    return await run(controls);
  } catch (e) {
    if (mayMutate && dispatched && !terminal && !retain) {
      await controls.defer(e.message);
      throw new Error(e.message + '; AE host lock kept for run ' + meta.runId + '. Inspect ae_host_lock_status.');
    }
    throw e;
  } finally {
    if (!retain) {
      await removeFile(startupAttemptPath);
      await removeFile(ownerPath);
      await fs.rmdir(lockDir);
    }
  }
}

export async function withBlockedHost(runId, recover) {
  function match(status) {
    if (!['unknown', 'owner_exited'].includes(status.state) || status.owner.runId !== runId) {
      throw new Error('Expected the exact blocked run from ae_host_lock_status');
    }
  }
  const status = await hostLockStatus();
  match(status);
  const recovery = path.join(lockDir, 'recovery');
  try { await fs.mkdir(recovery); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('AE startup recovery or lock resolution is already running'); throw error; }
  let outcome;
  try {
    const current = await hostLockStatus();
    match(current);
    outcome = await recover(current.owner, startupAttemptPath);
    if (outcome.release) {
      await removeFile(startupAttemptPath);
      await removeFile(uncertainPath);
      await fs.unlink(ownerPath);
    }
  } finally {
    await fs.rmdir(recovery);
  }
  if (outcome.release) await fs.rmdir(lockDir);
  return outcome.value;
}

export async function withIdleRecovery(meta, recover) {
  return withHostLock(meta, async controls => {
    // A helper timeout can happen after it has queued a click. Keep its marker and block subsequent work.
    controls.dispatched();
    const outcome = await recover(startupAttemptPath);
    if (!outcome.release) await controls.defer(outcome.reason);
    else controls.terminal();
    return outcome.value;
  });
}

export async function hostLockResolve(args, jsxStatus) {
  return withBlockedHost(args.runId, async owner => {
    const late = owner.resultPath ? await jsxStatus({ resultPath: owner.resultPath, checkCdp: true }) : null;
    if (!['complete', 'failed'].includes(late?.state) && args.confirmStopped !== true) {
      throw new Error('No terminal host result. Confirm the previous command and any helper have stopped before resolving.');
    }
    return { release: true, value: { releasedRunId: args.runId, resultState: late?.state || null, operatorConfirmed: args.confirmStopped === true } };
  });
}
