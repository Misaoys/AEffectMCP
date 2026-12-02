import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { collabCreate, collabStatus, collabClaim, collabRelease, collabNote, collabRun, collabClose, collabResolve } from './ae-collab.mjs';
import { deepTools, callDeepTool, effectParameters, effectFixture } from './ae-deep.mjs';
import { hostLockStatus, hostLockResolve, withHostLock } from './ae-host-lock.mjs';
import { recoverStartup } from './ae-startup-recovery.mjs';
import { cepBridgeStatus, cepCallHost, callNative, nativeStatus } from './ae-bridge.mjs';
import { inspectAex } from './ae-aex.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const executeFile = promisify(execFile);
const ICONS = [{
  src: 'data:image/png;base64,' + (await fs.readFile(new URL('../assets/icon.png', import.meta.url))).toString('base64'),
  mimeType: 'image/png', sizes: ['256x256']
}];
const SUPPORTED = ['2025-11-25', '2025-06-18', '2024-11-05'];
const str = { type: 'string', minLength: 1 };
const integer = { type: 'integer' };
const transport = {
  transport: { type: 'string', enum: ['cli', 'cdp'] },
  launchMode: { type: 'string', enum: ['existing', 'isolated'] },
  continueAfterCrash: { type: 'boolean' },
  afterfxPath: str, port: { type: 'integer', minimum: 1024, maximum: 65534 },
  targetId: str, workDir: str,
  timeoutMs: { type: 'integer', minimum: 100, maximum: 55000 }
};
const cepBridge = { port: transport.port, targetId: str, expectedExtensionId: str, workDir: str, timeoutMs: transport.timeoutMs };
function tool(name, description, properties, required = [], readOnly = false) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: false } };
}
export const TOOLS = [
  tool('ae_discover', 'Find AE executables, running Windows hosts and installed CEP roots. No host is started.', { roots: { type: 'array', items: str } }, [], true),
  tool('ae_cep_targets', 'List targets on an explicit loopback CEP debug port. Select the installed extension target before evaluating.', { port: transport.port }, ['port'], true),
  tool('ae_inspect_host', 'Read real AE version, project, active comp/layers, render queue and optional effect registry; writes a fresh probe result.', { ...transport, includeEffects: { type: 'boolean' }, maxItems: { type: 'integer', minimum: 1, maximum: 500 } }, [], true),
  tool('ae_execute_jsx', 'Execute authorized JSX in AE via AfterFX -r or a real CEP evalScript bridge. Supply exactly one of code or scriptPath. Code is a function body returning JSON-compatible data. Timeout does not cancel execution; never blindly retry mutations.', { ...transport, code: str, scriptPath: str, undoGroup: str, verifyCode: str }, []),
  tool('ae_evaluate_panel', 'Evaluate authorized panel JavaScript through CEP CDP without computer use. Can inspect DOM, call panel APIs or drive DOM events. Does not prove AE behavior without a host result.', { port: transport.port, targetId: str, expression: str, timeoutMs: transport.timeoutMs }, ['port', 'targetId', 'expression']),
  tool('ae_collect_diagnostics', 'Run the bundled read-only Windows CEP/manifest/install/log collector and retain its JSON evidence.', { repoPath: str, extensionRoot: str, extensionId: str, workDir: str, since: str }, [] , true),
  tool('ae_render_start', 'Start aerender on an explicit saved project and comp in a separate owned process. Output goes into a unique run directory. Returns immediately; poll ae_render_status. Does not reuse the user host.', {
    aerenderPath: str, projectPath: str, comp: str, workDir: str, outputName: str, outputModule: str, renderSettings: str,
    startFrame: integer, endFrame: integer, mfr: { type: 'string', enum: ['ON', 'OFF'] }, maxCpuPercent: { type: 'integer', minimum: 1, maximum: 100 }
  }, ['projectPath', 'comp', 'outputName']),
  tool('ae_test_session_create', 'Create a managed temporary test session for JSX/AEX fixtures; save the isolated test project at projectPath and use sessionDir as workDir. Never use this for user projects.', {}, []),
  tool('ae_test_cleanup', 'Delete managed temporary test sessions using PowerShell on Windows. Defaults to preview. Set delete=true to delete eligible sessions; sessions with pending or unknown execution are skipped.', { delete: { type: 'boolean' }, sessionId: str }, []),
  tool('ae_collab_create', 'Create a disposable shared project; optionally snapshot an existing saved AEP/AEPX to a separate temporary copy and inventory its comps. Never opens the original. Agents coordinate by sessionId.', { sourceProjectPath: str, afterfxPath: str, timeoutMs: transport.timeoutMs }, []),
  tool('ae_collab_status', 'Read shared project, composition claims, coordination notes and lock status.', { sessionId: str }, ['sessionId'], true),
  tool('ae_collab_claim', 'Claim a named composition exclusively for an agent in a shared test project. Claims are cooperative, not a JSX sandbox.', { sessionId: str, agentId: str, compName: str, compId: { type: 'integer', minimum: 1 } }, ['sessionId', 'agentId', 'compName']),
  tool('ae_collab_release', 'Release an agent composition claim for handoff.', { sessionId: str, agentId: str, compName: str, compId: { type: 'integer', minimum: 1 } }, ['sessionId', 'agentId', 'compName']),
  tool('ae_collab_note', 'Share a short coordination note with the other agents in this test session.', { sessionId: str, agentId: str, message: str }, ['sessionId', 'agentId', 'message']),
  tool('ae_collab_run', 'Execute code against the claimed comp in the shared AEP via an isolated helper. Saves only after verifyCode returns true. Cross-process lock stays on failures or timeouts. Code can access comp and is not sandboxed.', { sessionId: str, agentId: str, compName: str, compId: { type: 'integer', minimum: 1 }, code: str, verifyCode: str, afterfxPath: str, timeoutMs: transport.timeoutMs, width: { type: 'integer', minimum: 1, maximum: 30000 }, height: { type: 'integer', minimum: 1, maximum: 30000 }, duration: { type: 'number', minimum: 0.1, maximum: 10800 }, frameRate: { type: 'number', minimum: 1, maximum: 99 } }, ['sessionId', 'agentId', 'compName', 'code', 'verifyCode']),
  tool('ae_collab_resolve', 'Operator recovery for a blocked AE operation only after independently confirming ALL helpers stopped and inspecting the saved project. Never use automatically or to break an active lock.', { sessionId: str, agentId: str, reason: str, confirmHelperStopped: { type: 'boolean' }, acceptSavedProject: { type: 'boolean' } }, ['sessionId', 'agentId', 'reason', 'confirmHelperStopped', 'acceptSavedProject']),
  tool('ae_collab_close', 'Close an idle shared session after all claims are released; then it becomes eligible for managed cleanup.', { sessionId: str }, ['sessionId']),
  tool('ae_jsx_status', 'Inspect a previous JSX result after timeout; timeout never means the operation was cancelled. Supply resultPath from the timeout. This does not execute or retry JSX.', { resultPath: str }, ['resultPath'], true),
  tool('ae_render_status', 'Read a render job result and output inventory. Exit zero and nonempty outputs prove delivery only; compare pixels/frames for behavior assertions.', { jobPath: str }, ['jobPath'], true),
  tool('ae_host_lock_status', 'Inspect the cross-process AE command lock and its owning run.', {}, [], true),
  tool('ae_host_lock_resolve', 'Resolve the exact blocked AE run after terminal evidence or confirmed stop. Does not replay any command.', { runId: str, confirmStopped: { type: 'boolean' } }, ['runId']),
  tool('ae_recover_startup', 'On Windows click Continue once on the verified existing AE repair dialog and reconcile the previous command. Never replays it and keeps an unknown run locked.', {
    afterfxPid: { type: 'integer', minimum: 1, maximum: 2147483647 }, afterfxPath: str, runId: str, timeoutMs: transport.timeoutMs
  }),
  tool('ae_start_host', 'Start or verify an AE CLI host and return a fresh AE readiness result. Opt in to the Windows -noerr startup switch with continueAfterCrash.', {
    afterfxPath: str, launchMode: transport.launchMode, continueAfterCrash: transport.continueAfterCrash, workDir: str, timeoutMs: transport.timeoutMs
  }, []),
  tool('ae_cep_bridge_status', 'Verify the selected real CEP extension and check its registered ExtendScript methods in the AE host.', {
    ...cepBridge, entryPoints: { type: 'array', items: str, maxItems: 100 }
  }, ['port', 'targetId', 'expectedExtensionId'], true),
  tool('ae_cep_call_host', 'Invoke one registered ExtendScript method through an exact CEP extension and verify the host result. argsJson encodes positional arguments.', {
    ...cepBridge, entryPoint: str, argsJson: { type: 'string' }, undoGroup: str, verifyCode: str
  }, ['port', 'targetId', 'expectedExtensionId', 'entryPoint']),
  tool('ae_native_call', 'Dispatch a project-owned native bridge command through JSX and read its correlated result.', {
    ...transport, expectedExtensionId: str, projectPath: str, commandName: str, method: str, argsJson: { type: 'string' }
  }, ['commandName', 'method']),
  tool('ae_native_status', 'Read the correlated result of a native bridge request without replaying it.', {
    nativeResultPath: str
  }, ['nativeResultPath'], true),
  tool('ae_effect_registry', 'Read exact effect match names, versions and categories reported by the live AE plug-in registry.', {
    ...transport, matchNames: { type: 'array', items: str, minItems: 1, maxItems: 100 }
  }, ['matchNames'], true),
  tool('ae_aex_inspect', 'Read a Windows AEX PE architecture, PiPL resource presence, exports and SHA-256; optionally compare installed bytes.', {
    binaryPath: str, installedPath: str
  }, ['binaryPath'], true),
  tool('ae_create_effect_fixture', 'Build a disposable AEP with control and effect candidate comps from the same animated input. Verify the effect in an isolated Windows AE host.', {
    afterfxPath: str, continueAfterCrash: transport.continueAfterCrash, timeoutMs: transport.timeoutMs,
    effectMatchName: str, parameters: effectParameters, outputModule: str,
    bitsPerChannel: { type: 'integer', enum: [8, 16, 32] },
    width: { type: 'integer', minimum: 16, maximum: 4096 }, height: { type: 'integer', minimum: 16, maximum: 4096 },
    frameRate: { type: 'number', minimum: 1, maximum: 99 }, duration: { type: 'number', minimum: 1, maximum: 600 }
  }, ['effectMatchName']),
  tool('ae_compare_render_frames', 'Compare decoded 8-bit PNG or TIFF RGBA frames using Python with Pillow. Report per-channel maxima and the count of pixels beyond tolerance.', {
    referencePath: str, candidatePath: str, pythonPath: str, tolerance: { type: 'integer', minimum: 0, maximum: 255 },
    ignoreTransparentRgb: { type: 'boolean' }, expect: { type: 'string', enum: ['match', 'different'] }
  }, ['referencePath', 'candidatePath'], true),
  ...deepTools(transport).map(t => tool(t.name, t.description, t.properties, t.required, t.readOnly))
];
function argumentError(schema, value, label = '') {
  const subject = label || 'arguments';
  if (schema.oneOf) {
    const errors = schema.oneOf.map(choice => argumentError(choice, value, label));
    return errors.filter(error => error === null).length === 1 ? null : 'Invalid argument: ' + subject + ' (' + errors.filter(Boolean).join('; ') + ')';
  }
  const valid = schema.type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) :
    schema.type === 'array' ? Array.isArray(value) : schema.type === 'integer' ? Number.isSafeInteger(value) :
    schema.type === 'number' ? Number.isFinite(value) : typeof value === schema.type;
  if (!valid) return label ? 'Invalid argument: ' + label : 'Arguments must be an object';
  const limits = schema.type === 'array' || schema.type === 'string' ? value.length : value;
  if (limits < (schema.minimum ?? schema.minItems ?? schema.minLength) ||
      limits > (schema.maximum ?? schema.maxItems) || (schema.enum && !schema.enum.includes(value))) {
    return 'Invalid argument: ' + subject;
  }
  if (schema.type === 'object') {
    const prefix = label ? label + '.' : '';
    for (const key of schema.required) if (!Object.hasOwn(value, key)) return 'Missing argument: ' + prefix + key;
    for (const [key, child] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) return 'Unknown argument: ' + prefix + key;
      const error = argumentError(schema.properties[key], child, prefix + key);
      if (error) return error;
    }
  }
  if (schema.type === 'array') {
    for (let index = 0; index < value.length; index++) {
      const error = argumentError(schema.items, value[index], label + '[' + index + ']');
      if (error) return error;
    }
  }
  return null;
}
function validate(name, args) {
  const t = TOOLS.find(x => x.name === name);
  if (!t) throw new Error('Unknown tool: ' + name);
  const error = argumentError(t.inputSchema, args);
  if (error) throw new Error(error);
}
function absolute(p, label) {
  if (!p || !path.isAbsolute(p)) throw new Error(label + ' must be an absolute path');
  return path.resolve(p);
}
async function executable(p, base) {
  p = absolute(p, base);
  if (!base.test(path.basename(p))) throw new Error('Unexpected executable name');
  if (!(await fs.stat(p)).isFile()) throw new Error('Executable is not a file');
  return p;
}
async function runDirectory(a) {
  const root = absolute(a.workDir || process.env.AE_MCP_WORK_DIR || path.join(process.cwd(), 'work', 'ae-mcp'), 'workDir');
  await fs.mkdir(root, { recursive: true });
  return fs.mkdtemp(path.join(root, 'ae-mcp-'));
}
async function jsonWrite(p, data) {
  const temporary = p + '.' + process.pid + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(temporary, p);
}
function capture(command, args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false });
    let stdout = '', stderr = '', done = false;
    const timer = setTimeout(() => finish(new Error('Helper timeout; execution may still be active. No automatic retry or process kill.')), timeoutMs);
    function finish(error, code) {
      if (done) return; done = true; clearTimeout(timer);
      if (error) { child.unref(); reject(error); } else resolve({ exitCode: code, stdout, stderr });
    }
    child.stdout.on('data', d => { if (stdout.length < 4_000_000) stdout += d; });
    child.stderr.on('data', d => { if (stderr.length < 1_000_000) stderr += d; });
    child.on('error', e => finish(e)); child.on('close', code => finish(null, code));
  });
}
export function macBundleAerenderCandidates(root, entries) {
  const paths = entries.filter(entry => entry.isDirectory() && /^Adobe After Effects.*\.app$/i.test(entry.name))
    .map(entry => path.join(root, entry.name, 'Contents/MacOS/aerender'));
  if (/\.app$/i.test(root)) paths.push(path.join(root, 'Contents/MacOS/aerender'));
  return paths;
}
async function discover(a) {
  const roots = a.roots || (process.platform === 'win32' ? ['C:/Program Files/Adobe', 'D:/Program Files/Adobe', 'E:/Program Files/Adobe'] : ['/Applications']);
  const installations = [];
  // Configured executables can live outside the standard Adobe install roots.
  // Keep an explicit roots query scoped to those roots.
  if (!a.roots) {
    for (const [candidate, name] of [[process.env.AE_MCP_AFTERFX, /^AfterFX\.(exe|com)$/i], [process.env.AE_MCP_AERENDER, /^aerender(\.exe)?$/i]]) {
      if (candidate && path.isAbsolute(candidate) && name.test(path.basename(candidate)) && (await fs.stat(candidate).catch(() => null))?.isFile()) installations.push(path.resolve(candidate));
    }
  }
  for (const root of roots) {
    absolute(root, 'root');
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const candidates = [root, ...entries.filter(x => x.isDirectory() && /after effects/i.test(x.name)).map(x => path.join(root, x.name))];
    for (const c of candidates) {
      const paths = ['Support Files/AfterFX.exe', 'Support Files/AfterFX.com', 'AfterFX.exe', 'AfterFX.com', 'aerender', 'Support Files/aerender.exe'].map(rel => path.join(c, rel));
      if (process.platform === 'darwin') {
        paths.push(...macBundleAerenderCandidates(c, await fs.readdir(c, { withFileTypes: true }).catch(() => [])));
      }
      for (const p of paths) if ((await fs.stat(p).catch(() => null))?.isFile()) installations.push(p);
    }
  }
  let processes = null, processError = null;
  if (process.platform === 'win32') {
    try {
      const r = await capture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(AfterFX|AfterFX.com|aerender|CEPHtmlEngine)$' } | Select-Object ProcessName,Id,Path) | ConvertTo-Json -Compress" ]);
      if (r.exitCode !== 0) throw new Error(r.stderr || 'Process discovery failed');
      processes = JSON.parse(r.stdout.trim() || '[]');
    } catch (e) { processError = e.message; }
  }
  const cepRoots = process.platform === 'win32' ? [path.join(os.homedir(), 'AppData/Roaming/Adobe/CEP/extensions'), 'C:/Program Files/Common Files/Adobe/CEP/extensions', 'C:/Program Files (x86)/Common Files/Adobe/CEP/extensions'] : [path.join(os.homedir(), 'Library/Application Support/Adobe/CEP/extensions'), '/Library/Application Support/Adobe/CEP/extensions'];
  const extensions = [];
  for (const root of cepRoots) for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const p = path.join(root, entry.name);
    extensions.push({ root: p, manifestPath: path.join(p, 'CSXS/manifest.xml'), debugFile: await fs.readFile(path.join(p, '.debug'), 'utf8').catch(() => null) });
  }
  return { platform: process.platform, installations: [...new Set(installations)],
    configuredExecutables: { afterfxPath: process.env.AE_MCP_AFTERFX || null, aerenderPath: process.env.AE_MCP_AERENDER || null },
    processes, processError, extensions, nodeVersion: process.version };
}
async function targets(port) {
  const res = await fetch('http://127.0.0.1:' + port + '/json/list', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error('CEP target discovery HTTP ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('CEP target discovery returned a non-array');
  return data;
}
export async function cdpEvaluate(a) {
  const list = await targets(a.port);
  const selected = list.find(t => String(t.id) === a.targetId);
  if (!selected?.webSocketDebuggerUrl) throw new Error('Exact targetId not found; list CEP targets again');
  const url = new URL(selected.webSocketDebuggerUrl);
  if (url.protocol !== 'ws:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || Number(url.port) !== a.port) throw new Error('Debug websocket must remain on the selected loopback port');
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let done = false;
    const timer = setTimeout(() => finish(new Error('CEP/CDP timeout; host or panel operation may still execute. Do not retry mutations.')), a.timeoutMs || 30000);
    function finish(error, value) { if (done) return; done = true; clearTimeout(timer); socket.close(); error ? reject(error) : resolve(value); }
    socket.addEventListener('open', () => {
      try {
        socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: a.expression, awaitPromise: true, returnByValue: true } }));
        a.onDispatch?.();
      } catch (e) { finish(e); }
    });
    socket.addEventListener('error', () => finish(new Error('CEP debug websocket error')));
    socket.addEventListener('close', () => { if (!done) finish(new Error('CEP debug websocket closed before response')); });
    socket.addEventListener('message', e => {
      let data; try { data = JSON.parse(e.data); } catch { return; }
      if (data.id !== 1) return;
      a.onResponse?.();
      if (data.error || data.result?.exceptionDetails) return finish(new Error(JSON.stringify(data.error || data.result.exceptionDetails)));
      const remote = data.result?.result;
      if (!remote) return finish(new Error('CDP response missing result'));
      finish(null, { target: { id: selected.id, title: selected.title, url: selected.url }, value: remote.value, type: remote.type });
    });
  });
}
// ES3-compatible local serializer; do not depend on JSON being present in ExtendScript.
const SERIALIZER = String.raw`
function encode(v) {
  function quote(s) { return '"' + String(s).replace(/[\\"\u0000-\u001f\u2028\u2029]/g, function(c) {
    if (c === '"') return '\\"'; if (c === '\\') return '\\\\';
    var h = c.charCodeAt(0).toString(16); return '\\u' + ('0000' + h).slice(-4);
  }) + '"'; }
  if (v === null || typeof v === 'undefined') return 'null';
  if (typeof v === 'string') return quote(v);
  if (typeof v === 'number') return isFinite(v) ? String(v) : 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  var parts = [], k;
  if (v instanceof Array) { for (k = 0; k < v.length; k++) parts.push(encode(v[k])); return '[' + parts.join(',') + ']'; }
  for (k in v) if (v.hasOwnProperty(k)) parts.push(quote(k) + ':' + encode(v[k]));
  return '{' + parts.join(',') + '}';
}`;
export function hostWrapper({ runId, code, resultPath, undoGroup, isolated = false, verifyCode }) {
  return `(function(){\n${SERIALIZER}\n` +
    `var result={schemaVersion:1,runId:${JSON.stringify(runId)},success:false,stage:'starting',startedAt:(new Date()).getTime(),aeVersion:null,aeName:null,data:null,errors:[]};\n` +
    `var output=${JSON.stringify(resultPath || null)}, undo=false;\n` +
    `function persist(){if(!output)return;var f=new File(output);f.encoding='UTF-8';if(!f.open('w'))throw new Error('Result file open failed: '+f.error);try{if(!f.write(encode(result)))throw new Error('Result file write failed: '+f.error);}finally{f.close();}}\n` +
    `try{if(typeof app==='undefined'||!app.project||typeof CompItem==='undefined')throw new Error('Target is not After Effects');result.aeVersion=app.version;result.aeName=app.name||'Adobe After Effects';persist();` +
    (isolated ? `if(app.project.file||app.project.numItems!==0)throw new Error('Isolated helper must start with an empty project');app.exitAfterLaunchAndEval=true;` : '') +
    (undoGroup ? `app.beginUndoGroup(${JSON.stringify(undoGroup)});undo=true;` : '') +
    `result.stage='executing';persist();result.data=(function(){\n${code}\n})();` +
    (verifyCode ? `result.stage='verifying';persist();result.verification=(function(){\n${verifyCode}\n})();if(result.verification!==true)throw new Error('Postcondition verification must return true');result.verificationStatus='passed';` : `result.verificationStatus='not_requested';`) +
    `result.success=true;result.stage='complete';}\n` +
    `catch(e){result.success=false;result.stage='failed';result.errors.push({message:String(e),line:e.line||null,file:e.fileName||null});}\n` +
    `finally{if(undo){try{app.endUndoGroup();}catch(e2){result.success=false;result.stage='failed';result.errors.push({message:String(e2)});}}result.finishedAt=(new Date()).getTime();try{persist();}catch(e3){result.success=false;result.stage='failed';result.errors.push({message:String(e3)});}}\nreturn encode(result);\n})()`;
}
const INSPECT = `var out={projectFile:app.project.file?app.project.file.fsName:null,numItems:app.project.numItems,activeItem:null,items:[],renderQueue:[],effects:null};
var limit=__LIMIT__, i, j, x, l, active=app.project.activeItem;
for(i=1;i<=Math.min(app.project.numItems,limit);i++){x=app.project.item(i);out.items.push({id:x.id,name:x.name,type:x.typeName,isComp:x instanceof CompItem});}
if(active instanceof CompItem){out.activeItem={id:active.id,name:active.name,width:active.width,height:active.height,frameRate:active.frameRate,duration:active.duration,time:active.time,numLayers:active.numLayers,layers:[]};
for(i=1;i<=Math.min(active.numLayers,limit);i++){l=active.layer(i);x={id:l.id||null,index:l.index,name:l.name,selected:l.selected,enabled:l.enabled,effects:[]};var fx=l.property('ADBE Effect Parade');if(fx){for(j=1;j<=Math.min(fx.numProperties,limit);j++){var p=fx.property(j);x.effects.push({name:p.name,matchName:p.matchName});}}out.activeItem.layers.push(x);}}
for(i=1;i<=Math.min(app.project.renderQueue.numItems,limit);i++){x=app.project.renderQueue.item(i);out.renderQueue.push({index:i,comp:x.comp.name,status:String(x.status)});}
if(__EFFECTS__){out.effects=[];var all=app.effects;for(i=0;i<all.length;i++)out.effects.push({displayName:all[i].displayName,matchName:all[i].matchName,version:all[i].version});}
return out;`;
async function executeJsx(a) {
  if ((!!a.code) === (!!a.scriptPath)) throw new Error('Supply exactly one of code or scriptPath');
  const mode = a.transport || 'cli';
  const isolated = a.launchMode === 'isolated';
  if (isolated && mode !== 'cli') throw new Error('launchMode isolated requires CLI transport');
  if (a.continueAfterCrash && mode !== 'cli') throw new Error('continueAfterCrash requires Windows CLI startup');
  let launcher;
  if (mode === 'cli') {
    if (process.platform !== 'win32') throw new Error('Bundled CLI delivery currently supports Windows. Use CEP CDP on other hosts.');
    launcher = await executable(a.afterfxPath || process.env.AE_MCP_AFTERFX, /^AfterFX\.(exe|com)$/i);
    if (a.continueAfterCrash && /\.com$/i.test(launcher)) {
      launcher = await executable(path.join(path.dirname(launcher), 'AfterFX.exe'), /^AfterFX\.exe$/i);
    }
  } else if (!Number.isSafeInteger(a.port) || !a.targetId) throw new Error('CDP requires port and exact targetId');
  let code = a.code;
  if (a.scriptPath) { const p = absolute(a.scriptPath, 'scriptPath'); await fs.access(p); code = 'return $.evalFile(new File(' + JSON.stringify(p.replace(/\\/g, '/')) + '));'; }
  const dir = await runDirectory(a), runId = path.basename(dir), resultPath = path.join(dir, 'host-result.json'), scriptPath = path.join(dir, 'probe.jsx');
  const wrapper = hostWrapper({ runId, code, resultPath: mode === 'cli' ? resultPath.replace(/\\/g, '/') : null, undoGroup: a.undoGroup, isolated, verifyCode: a.verifyCode });
  const launchArgs = mode === 'cli' ? jsxLaunchArgs(scriptPath, isolated, a.continueAfterCrash) : null;
  await fs.writeFile(scriptPath, wrapper, 'utf8');
  const startedAt = Date.now();
  await jsonWrite(path.join(dir, 'request.json'), { runId, transport: mode, launchMode: a.launchMode || 'existing', startedAt, scriptPath, resultPath, launcher, launchArgs, port: a.port, targetId: a.targetId });
  return withHostLock({ runId, transport: mode, resultPath, port: a.port, targetId: a.targetId, launcher, launchMode: a.launchMode || 'existing' }, lock =>
    deliverJsx(a, { mode, launcher, launchArgs, wrapper, dir, runId, scriptPath, resultPath, startedAt: Date.now() }, lock),
  !a.readOnly);
}

export function jsxLaunchArgs(scriptPath, isolated, continueAfterCrash) {
  return [...(isolated ? ['-m', '-noui'] : []), ...(continueAfterCrash ? ['-noerr'] : []), '-r', scriptPath];
}

async function deliverJsx(a, delivery, lock) {
  const { mode, launcher, launchArgs, wrapper, dir, runId, scriptPath, resultPath, startedAt } = delivery;
  let payload;
  if (mode === 'cdp') {
    const expected = JSON.stringify(a.expectedExtensionId || null);
    const expression = `new Promise(function(resolve){var cep=window.__adobe_cep__,expected=${expected};if(!cep||typeof cep.evalScript!=='function'){resolve({refused:'CEP host bridge unavailable'});return;}if(expected&&(typeof cep.getExtensionId!=='function'||cep.getExtensionId()!==expected)){resolve({refused:'CEP extension ID does not match'});return;}var id=${JSON.stringify(runId)};cep.evalScript(${JSON.stringify(wrapper)},function(v){window.__aEffectMcpReceiptV1={runId:id,payload:v};resolve({payload:v});});})`;
    try {
      const r = await cdpEvaluate({ ...a, expression, onDispatch: lock.dispatched });
      if (r.value?.refused) { lock.terminal(); throw new Error(r.value.refused); }
      payload = JSON.parse(r.value?.payload ?? r.value);
      await jsonWrite(resultPath, payload);
    } catch (e) { throw new Error(e.message + '; probe=' + scriptPath + '; execution state may be unknown'); }
  } else {
    const stdout = await fs.open(path.join(dir, 'afterfx.stdout.log'), 'a');
    const stderr = await fs.open(path.join(dir, 'afterfx.stderr.log'), 'a');
    const child = spawn(launcher, launchArgs, { windowsHide: true, shell: false, stdio: ['ignore', stdout.fd, stderr.fd] });
    let launchError, exitCode = null;
    child.on('spawn', lock.dispatched);
    child.on('error', e => { launchError = e; }); child.on('exit', c => { exitCode = c; }); child.unref();
    await stdout.close(); await stderr.close();
    const deadline = startedAt + (a.timeoutMs || 30000);
    while (Date.now() < deadline) {
      if (launchError) throw new Error('AE delivery failed: ' + launchError.message + '; probe=' + scriptPath);
      try {
        const candidate = JSON.parse((await fs.readFile(resultPath, 'utf8')).replace(/^\uFEFF/, ''));
        if (candidate.runId === runId && ['complete', 'failed'].includes(candidate.stage)) { payload = candidate; break; }
      } catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }
      await new Promise(r => setTimeout(r, 100));
    }
    await jsonWrite(path.join(dir, 'delivery.json'), { runId, launcherPid: child.pid, launcherExitCode: exitCode, resultProduced: !!payload });
    if (!payload) throw new Error('AE delivery timeout; execution may still be active. Do not retry mutations. Check AE readiness and file-write preference. result=' + resultPath);
  }
  if (!terminalJsxResult(payload, runId)) throw new Error('Invalid/stale AE result: ' + resultPath);
  lock.terminal();
  return { ...payload, resultPath, scriptPath, evidenceLevel: 'live-host', verifiedScope: payload.success && payload.verificationStatus === 'passed' ? 'Host invocation and supplied postcondition passed; validate its coverage and rendered pixels separately.' : 'Feature correctness is not established; inspect the host result and verification status.' };
}

async function evaluatePanel(a) {
  const runId = 'panel-' + crypto.randomUUID();
  return withHostLock({ runId, transport: 'cdp-panel', port: a.port, targetId: a.targetId }, lock =>
    cdpEvaluate({ ...a, onDispatch: lock.dispatched, onResponse: lock.terminal }));
}
const TEST_ROOT = path.join(os.tmpdir(), 'AEffectMCP-managed-tests');
async function createTestSession(collaboration = false) {
  await fs.mkdir(TEST_ROOT, { recursive: true });
  const rootInfo = await fs.lstat(TEST_ROOT);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Managed test root must be a real directory');
  const sessionDir = await fs.mkdtemp(path.join(TEST_ROOT, 'session-'));
  const sessionId = path.basename(sessionDir);
  if (collaboration) await jsonWrite(path.join(sessionDir, '.ae-mcp-collab.json'), { schemaVersion: 1, sessionId, state: 'initializing', claims: [], notes: [] });
  await jsonWrite(path.join(sessionDir, '.ae-mcp-session.json'), { schemaVersion: 1, sessionId, createdAt: new Date().toISOString() });
  return { sessionId, sessionDir, projectPath: path.join(sessionDir, 'test-project.aep'), cleanupTool: 'ae_test_cleanup', note: 'Use only for disposable test assets. Preserve requested deliverables elsewhere before cleanup.' };
}
async function cleanupTestSessions(a) {
  if (process.platform !== 'win32') throw new Error('Managed test cleanup currently requires Windows PowerShell');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'cleanup-ae-mcp-tests.ps1')];
  if (a.delete) args.push('-Delete');
  if (a.sessionId) { if (!/^session-[A-Za-z0-9]+$/.test(a.sessionId)) throw new Error('Invalid sessionId'); args.push('-SessionId', a.sessionId); }
  const r = await capture('powershell.exe', args, 45000);
  if (r.exitCode !== 0) throw new Error('Cleanup failed: ' + (r.stderr || r.stdout));
  return JSON.parse(r.stdout.replace(/^\uFEFF/, '').trim());
}
async function jsxStatus(a) {
  const resultPath = absolute(a.resultPath, 'resultPath');
  if (path.basename(resultPath) !== 'host-result.json') throw new Error('resultPath must name host-result.json');
  const dir = path.dirname(resultPath);
  const request = JSON.parse(await fs.readFile(path.join(dir, 'request.json'), 'utf8'));
  let result;
  try { result = JSON.parse((await fs.readFile(resultPath, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }
  if (!result && a.checkCdp && request.transport === 'cdp') {
    const expected = JSON.stringify(request.runId);
    const expression = `(function(){var receipt=window.__aEffectMcpReceiptV1;return receipt&&receipt.runId===${expected}?receipt.payload:null;})()`;
    try {
      const response = await cdpEvaluate({ port: request.port, targetId: request.targetId, expression, timeoutMs: a.cdpTimeoutMs || 1000 });
      if (response.value) {
        const candidate = JSON.parse(response.value);
        if (terminalJsxResult(candidate, request.runId)) {
          await jsonWrite(resultPath, candidate);
          result = candidate;
        }
      }
    } catch (error) {
      return { state: 'unknown', resultPath, message: 'The correlated CEP receipt could not be recovered. ' + error.message };
    }
  }
  if (!result) return { state: 'unknown', resultPath, message: 'No complete result; operation may still execute. Do not retry mutations.' };
  if (result.runId !== request.runId) throw new Error('Stale result runId');
  if (!['complete', 'failed'].includes(result.stage)) return { state: 'pending_or_unknown', resultPath, stage: result.stage, message: 'Do not retry mutations.' };
  if (!terminalJsxResult(result, request.runId)) throw new Error('Invalid host result');
  return { ...result, resultPath, state: result.success ? 'complete' : 'failed', evidenceLevel: 'live-host' };
}
function terminalJsxResult(result, runId) {
  return result?.runId === runId && typeof result.aeVersion === 'string' && result.aeVersion.length > 0 &&
    ((result.stage === 'complete' && result.success === true) || (result.stage === 'failed' && result.success === false));
}
async function inspectStartupDialog(a) {
  const args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'ae-startup-recovery.ps1'), '-AttemptPath', a.attemptPath];
  if (a.afterfxPid) args.push('-ProcessId', String(a.afterfxPid));
  if (a.afterfxPath) args.push('-AfterfxPath', a.afterfxPath);
  try {
    const { stdout } = await executeFile('powershell.exe', args, { windowsHide: true, timeout: a.timeoutMs, maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout.trim());
  } catch (error) {
    // execFile stops only the temporary inspection process at its deadline. AE and the one-click marker survive.
    throw new Error('AE repair window inspection failed: ' + (error.stderr?.trim() || error.message));
  }
}
async function diagnostics(a) {
  if (process.platform !== 'win32') throw new Error('Bundled diagnostic collector requires Windows');
  const dir = await runDirectory(a), outputPath = path.join(dir, 'diagnostics.json');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'collect-adobe-debug-state.ps1'), '-OutputPath', outputPath];
  for (const [k, option] of [['repoPath', '-RepoPath'], ['extensionRoot', '-ExtensionRoot'], ['extensionId', '-ExtensionId'], ['since', '-Since']]) if (a[k]) args.push(option, a[k]);
  const r = await capture('powershell.exe', args, 45000);
  await jsonWrite(path.join(dir, 'collector-process.json'), r);
  if (r.exitCode !== 0) throw new Error('Collector failed: ' + r.stderr + '; evidence=' + dir);
  return { outputPath, evidenceLevel: 'diagnostic-inventory', data: JSON.parse((await fs.readFile(outputPath, 'utf8')).replace(/^\uFEFF/, '')) };
}
async function compareFrames(a) {
  const files = [absolute(a.referencePath, 'referencePath'), absolute(a.candidatePath, 'candidatePath')];
  for (const file of files) {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw new Error('Frame must name a regular PNG or TIFF file up to 128 MiB');
  }
  const python = a.pythonPath ? await executable(a.pythonPath, /^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i) : process.platform === 'win32' ? 'python' : 'python3';
  const r = await capture(python, [path.join(HERE, 'compare-render-frames.py'), ...files, String(a.tolerance ?? 0), String(!!a.ignoreTransparentRgb)], 45000);
  if (r.exitCode !== 0) throw new Error('Frame comparison failed: ' + r.stderr.trim());
  const data = JSON.parse(r.stdout.trim());
  const expect = a.expect || 'match';
  return { ...data, success: data.matches === (expect === 'match'), expect, evidenceLevel: 'decoded-pixel-comparison', referencePath: files[0], candidatePath: files[1] };
}
async function renderStart(a) {
  const aerender = await executable(a.aerenderPath || process.env.AE_MCP_AERENDER, /^aerender(\.exe)?$/i);
  const project = absolute(a.projectPath, 'projectPath'); await fs.access(project);
  if (!/\.aepx?$/i.test(project)) throw new Error('projectPath must be a saved .aep or .aepx');
  if (path.basename(a.outputName) !== a.outputName || /[/\\:]/.test(a.outputName) || ['.', '..'].includes(a.outputName)) throw new Error('outputName must be a filename or sequence pattern, without directories');
  if (['render-job.json', 'worker.log', 'aerender.stdout.log', 'aerender.stderr.log'].includes(a.outputName.toLowerCase())) throw new Error('outputName is reserved for render job metadata');
  if ((a.startFrame === undefined) !== (a.endFrame === undefined)) throw new Error('Specify both startFrame and endFrame');
  if (a.startFrame > a.endFrame) throw new Error('startFrame exceeds endFrame');
  const dir = await runDirectory(a), jobPath = path.join(dir, 'render-job.json');
  const args = ['-project', project, '-comp', a.comp, '-output', path.join(dir, a.outputName), '-close', 'DO_NOT_SAVE_CHANGES'];
  if (a.outputModule) args.push('-OMtemplate', a.outputModule);
  if (a.renderSettings) args.push('-RStemplate', a.renderSettings);
  if (a.startFrame !== undefined) args.push('-s', String(a.startFrame), '-e', String(a.endFrame));
  if (a.mfr) args.push('-mfr', a.mfr, String(a.maxCpuPercent || 50));
  await jsonWrite(jobPath, { schemaVersion: 1, runId: path.basename(dir), state: 'starting', startedAt: new Date().toISOString(), executable: aerender, args, outputName: a.outputName, outputDir: dir });
  const workerLog = await fs.open(path.join(dir, 'worker.log'), 'a');
  const worker = spawn(process.execPath, [SELF, '--render-worker', jobPath], { detached: true, windowsHide: true, stdio: ['ignore', workerLog.fd, workerLog.fd], shell: false });
  try { await new Promise((resolve, reject) => { worker.once('spawn', resolve); worker.once('error', reject); }); worker.unref(); }
  finally { await workerLog.close(); }
  return { jobPath, workerPid: worker.pid, state: 'starting', outputDir: dir, nextTool: 'ae_render_status' };
}
async function renderWorker(jobPath) {
  const job = JSON.parse(await fs.readFile(jobPath, 'utf8'));
  const stdout = await fs.open(path.join(job.outputDir, 'aerender.stdout.log'), 'a');
  const stderr = await fs.open(path.join(job.outputDir, 'aerender.stderr.log'), 'a');
  let status;
  try {
    const child = spawn(job.executable, job.args, { windowsHide: true, shell: false, stdio: ['ignore', stdout.fd, stderr.fd] });
    const completion = new Promise(resolve => { child.once('error', e => resolve({ error: e.message, exitCode: null })); child.once('close', (code, signal) => resolve({ exitCode: code, signal })); });
    job.state = 'running'; job.workerPid = process.pid; job.aerenderPid = child.pid;
    await jsonWrite(jobPath, job);
    status = await completion;
  } catch (e) { status = { error: e.message, exitCode: null }; }
  finally { await stdout.close(); await stderr.close(); }
  const names = await fs.readdir(job.outputDir);
  const outputs = [];
  const pattern = new RegExp('^' + job.outputName.split(/(\[#+\])/).map(part => /^\[#+\]$/.test(part) ? '\\d{' + (part.length - 2) + ',}' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$', 'i');
  const reserved = new Set(['render-job.json', 'worker.log', 'aerender.stdout.log', 'aerender.stderr.log']);
  for (const name of names.filter(x => !reserved.has(x.toLowerCase()) && pattern.test(x))) {
    const p = path.join(job.outputDir, name), stat = await fs.stat(p); if (stat.isFile()) outputs.push({ path: p, bytes: stat.size });
  }
  Object.assign(job, status, { outputs, finishedAt: new Date().toISOString(), state: status.exitCode === 0 && outputs.length && outputs.every(x => x.bytes > 0) ? 'complete' : 'failed', evidenceLevel: 'render-delivery', pixelCorrectnessVerified: false });
  await jsonWrite(jobPath, job);
}
export async function callTool(name, args = {}) {
  validate(name, args);
  switch (name) {
    case 'ae_discover': return discover(args);
    case 'ae_cep_targets': return { port: args.port, targets: await targets(args.port) };
    case 'ae_inspect_host': return executeJsx({ ...args, readOnly: true, code: INSPECT.replace('__LIMIT__', String(args.maxItems || 100)).replace('__EFFECTS__', String(!!args.includeEffects)) });
    case 'ae_execute_jsx': return executeJsx(args);
    case 'ae_evaluate_panel': return evaluatePanel(args);
    case 'ae_start_host': return executeJsx({ ...args, code: 'return {ready:true,projectPath:app.project.file?app.project.file.fsName:null};' });
    case 'ae_cep_bridge_status': return cepBridgeStatus(args, executeJsx);
    case 'ae_cep_call_host': return cepCallHost(args, executeJsx);
    case 'ae_native_call': return callNative(args, executeJsx, runDirectory);
    case 'ae_native_status': return nativeStatus(args);
    case 'ae_aex_inspect': return inspectAex(args);
    case 'ae_create_effect_fixture': return effectFixture(args, createTestSession, executeJsx);
    case 'ae_compare_render_frames': return compareFrames(args);
    case 'ae_effect_registry': {
      const matches = JSON.stringify(args.matchNames).replace(/[\u007f-\uffff]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
      return executeJsx({ ...args, readOnly: true, code: 'var names=' + matches +
        ',all=app.effects,result=[];for(var i=0;i<names.length;i++){var hit=null;for(var j=0;j<all.length;j++){var p=all[j];if(p.matchName===names[i]){hit={matchName:p.matchName,displayName:p.displayName,category:p.category,version:p.version};break;}}result.push({requestedMatchName:names[i],effect:hit});}return {rows:result};' });
    }
    case 'ae_host_lock_status': return hostLockStatus();
    case 'ae_host_lock_resolve': return hostLockResolve(args, jsxStatus);
    case 'ae_recover_startup':
      if (process.platform !== 'win32') throw new Error('Existing AE repair-window recovery currently requires Windows');
      return recoverStartup(args, { inspectDialog: inspectStartupDialog, jsxStatus });
    case 'ae_collect_diagnostics': return diagnostics(args);
    case 'ae_render_start': return renderStart(args);
    case 'ae_test_session_create': return createTestSession();
    case 'ae_test_cleanup': return cleanupTestSessions(args);
    case 'ae_jsx_status': return jsxStatus({ ...args, checkCdp: true });
    case 'ae_collab_create': return collabCreate(args, createTestSession, executeJsx);
    case 'ae_collab_status': return collabStatus(args);
    case 'ae_collab_claim': return collabClaim(args);
    case 'ae_collab_release': return collabRelease(args);
    case 'ae_collab_note': return collabNote(args);
    case 'ae_collab_run': return collabRun(args, executeJsx);
    case 'ae_collab_close': return collabClose(args);
    case 'ae_collab_resolve': return collabResolve(args);
    case 'ae_render_status': return JSON.parse(await fs.readFile(absolute(args.jobPath, 'jobPath'), 'utf8'));
    default: return callDeepTool(name, args, executeJsx);
  }
}
async function stdioServer() {
  let initialized = false;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const reply = x => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n');
  let toolQueue = Promise.resolve();
  const pending = new Set();
  async function handle(request) {
    try {
      let result;
      if (request.method === 'initialize') {
        initialized = true;
        const requested = request.params?.protocolVersion;
        result = { protocolVersion: SUPPORTED.includes(requested) ? requested : SUPPORTED[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'AEffectMCP', version: '1.6.0', icons: ICONS },
          instructions: 'Control Adobe After Effects through JSX, CEP CDP and aerender without computer use. Discover exact executables and CEP target first. Preserve user projects and sessions. Timeout does not cancel a mutation; never blindly retry it. For multi-agent test collaboration use ae_collab_create with sourceProjectPath for a snapshot of an existing saved project (never open or save the original), or omit it for a new test project; claim a composition per agent, coordinate through notes, execute verified changes through ae_collab_run, and release claims before closing. All agents must use this cooperative API; locks do not restrict arbitrary JSX or external AE processes. For isolated JSX/AEX tests create a managed temporary test session, save its project at projectPath and use sessionDir as workDir. Cleanup only through ae_test_cleanup; preserve requested deliverables. Use verifyCode for postcondition assertions. Host execution alone does not prove effects. Timeout is unknown, never blindly retry. Report source, installed, loader, live-host and pixel/render proof separately. Execute destructive actions only within user authorization.' };
      } else if (request.method === 'ping') result = {};
      else if (!initialized) { reply({ id: request.id, error: { code: -32002, message: 'Initialize first' } }); return; }
      else if (request.method === 'tools/list') result = { tools: TOOLS };
      else if (request.method === 'tools/call') {
        try { const data = await callTool(request.params?.name, request.params?.arguments || {}); result = { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: data.success === false || data.state === 'failed' }; }
        catch (e) { result = { content: [{ type: 'text', text: JSON.stringify({ success: false, error: e.message }) }], isError: true }; }
      } else { reply({ id: request.id, error: { code: -32601, message: 'Method not found' } }); return; }
      reply({ id: request.id, result });
    } catch (e) { reply({ id: request.id, error: { code: -32603, message: e.message } }); }
  }
  for await (const line of input) {
    let request;
    try { request = JSON.parse(line); } catch { reply({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string' || Array.isArray(request)) { reply({ id: request?.id ?? null, error: { code: -32600, message: 'Invalid request' } }); continue; }
    if (!('id' in request)) continue;
    const queued = initialized && request.method === 'tools/call' && !['ae_render_status', 'ae_collab_status', 'ae_jsx_status', 'ae_host_lock_status', 'ae_native_status', 'ae_recover_startup'].includes(request.params?.name);
    const task = queued ? toolQueue.then(() => handle(request)) : handle(request);
    if (queued) toolQueue = task.catch(() => {});
    pending.add(task);
    task.finally(() => pending.delete(task));
  }
  await Promise.allSettled([...pending]);
}
async function main() {
  if (process.argv[2] === '--render-worker') return renderWorker(process.argv[3]);
  if (process.argv[2] === '--call') {
    const name = process.argv[3], fileArg = process.argv.indexOf('--args-file');
    const args = fileArg === -1 ? {} : JSON.parse(await fs.readFile(process.argv[fileArg + 1], 'utf8'));
    const result = await callTool(name, args); process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.success === false || result.state === 'failed') process.exitCode = 1;
    return;
  }
  if (process.argv[2] && process.argv[2] !== '--stdio') throw new Error('Usage: node ae-mcp.mjs [--stdio | --call TOOL --args-file ABSOLUTE_JSON_PATH]');
  await stdioServer();
}
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) main().catch(e => { process.stderr.write(e.message + '\n'); process.exitCode = 1; });
