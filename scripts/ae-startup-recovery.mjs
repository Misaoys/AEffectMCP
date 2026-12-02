import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hostLockStatus, withBlockedHost, withIdleRecovery } from './ae-host-lock.mjs';

const terminal = result => ['complete', 'failed'].includes(result?.state);
const cleared = result => ['continued', 'not_present'].includes(result.state);
const uncertainDialog = result => ['dispatched_waiting', 'dispatch_unknown', 'attempt_host_changed'].includes(result.state);

function afterfxExe(file) {
  if (!file) return undefined;
  if (!path.isAbsolute(file) || !/^AfterFX\.(?:exe|com)$/i.test(path.basename(file))) {
    throw new Error('afterfxPath must be an absolute path to AfterFX.exe or AfterFX.com');
  }
  return path.join(path.dirname(file), 'AfterFX.exe');
}

async function previousStatus(owner, jsxStatus, deadline) {
  if (!owner?.resultPath) return { runId: owner?.runId || null, state: 'unknown', reason: 'No correlated JSX receipt for this command' };
  const result = await jsxStatus({
    resultPath: owner.resultPath, checkCdp: true, cdpTimeoutMs: Math.min(1000, Math.max(100, deadline - Date.now()))
  });
  if (result.runId && result.runId !== owner.runId) throw new Error('The host receipt belongs to a different run');
  return { ...result, runId: owner.runId };
}

export async function recoverStartup(args, { inspectDialog, jsxStatus }) {
  const deadline = Date.now() + (args.timeoutMs || 45000);
  const configuredLauncher = afterfxExe(args.afterfxPath || process.env.AE_MCP_AFTERFX);
  let observedOwner = null;
  let status;
  for (;;) {
    status = await hostLockStatus();
    if (status.state === 'acquiring_or_releasing') {
      if (Date.now() + 250 >= deadline) return { success: false, state: 'busy', previous: null, lockReleased: false };
      await delay(100);
      continue;
    }
    const expected = args.runId || observedOwner?.runId;
    if (expected && status.owner && status.owner.runId !== expected) {
      throw new Error('The AE host lock belongs to a different command');
    }
    if (status.state !== 'running') break;
    observedOwner = status.owner;
    if (Date.now() + 250 >= deadline) {
      return { success: false, state: 'previous_still_running', previous: { runId: observedOwner.runId, state: 'running' }, lockReleased: false };
    }
    await delay(100);
  }

  async function recover(owner, attemptPath) {
    const original = owner?.transport === 'win32-recovery' ? owner.previousOwner : owner;
    const knownLauncher = afterfxExe(original?.launcher);
    if (knownLauncher && configuredLauncher && knownLauncher.toLowerCase() !== configuredLauncher.toLowerCase()) {
      throw new Error('afterfxPath does not match the launcher of the blocked command');
    }
    if (original?.launchMode === 'isolated') throw new Error('An isolated JSX helper cannot be resumed through a regular AE startup dialog');
    const inspect = () => inspectDialog({
      afterfxPath: knownLauncher || configuredLauncher, afterfxPid: args.afterfxPid || owner?.afterfxPid, attemptPath,
      timeoutMs: Math.min(9000, Math.max(100, deadline - Date.now()))
    });
    let dialog = await inspect();
    while (dialog.state === 'dispatched_waiting' && Date.now() + 1800 < deadline) {
      await delay(250);
      const check = await inspect();
      dialog = { ...check, clickedThisCall: dialog.clickedThisCall || check.clickedThisCall };
    }
    let previous = null;
    if (original) {
      do {
        previous = await previousStatus(original, jsxStatus, deadline);
        if (terminal(previous) || !original.resultPath || !['continued', 'dispatched_waiting', 'not_present'].includes(dialog.state) ||
            Date.now() + 200 >= deadline) break;
        await delay(125);
      } while (Date.now() < deadline);
    }
    const release = cleared(dialog) && (!original || terminal(previous));
    return {
      release,
      reason: 'The startup Continue action is unconfirmed',
      value: {
        success: release, state: release ? (!original && dialog.state === 'not_present' ? 'no_repair_dialog' : 'ready_for_next_command') : 'blocked',
        dialog, previous, lockReleased: release
      }
    };
  }

  if (status.state === 'idle') {
    if (args.runId && observedOwner?.runId !== args.runId) throw new Error('No tracked command matches runId');
    const meta = { runId: 'startup-recovery-' + randomUUID(), transport: 'win32-recovery', afterfxPid: args.afterfxPid, previousOwner: observedOwner };
    return withIdleRecovery(meta, async attemptPath => {
      const outcome = await recover(observedOwner, attemptPath);
      if (!uncertainDialog(outcome.value.dialog) && (!observedOwner || terminal(outcome.value.previous))) {
        // No outstanding owner exists on this path. Only an uncertain click can extend the lease.
        outcome.release = true;
        outcome.value.lockReleased = true;
        if (!outcome.value.success) outcome.value.state = 'not_recovered';
      }
      return outcome;
    });
  }
  return withBlockedHost(status.owner.runId, recover);
}
