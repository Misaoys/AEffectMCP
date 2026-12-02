import fs from 'node:fs/promises';
import path from 'node:path';

const namePattern = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
const nativeRequest = 'native-request.json';
const nativeResult = 'native-result.json';
const globalRequest = 'AE_MCP_NATIVE_REQUEST';

function entryParts(name) {
  if (!namePattern.test(name)) throw new Error('Expected a dotted ExtendScript identifier');
  const parts = name.split('.');
  if (parts.some(part => reserved.has(part))) throw new Error('Unexpected entry-point segment');
  return parts;
}

function plainJson(input, fallback) {
  if (input === undefined) return fallback;
  if (input.length > 128_000) throw new Error('argsJson is too large');
  return JSON.parse(input, (key, value) => {
    if (reserved.has(key)) throw new Error('Unexpected JSON member: ' + key);
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('argsJson requires finite numbers');
    return value;
  });
}

function literal(v) {
  return JSON.stringify(v).replace(/[\u007f-\uffff]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

const RESOLVE = String.raw`
function resolveEntry(parts) {
  var owner = $.global;
  for (var i = 0; i < parts.length - 1; i++) {
    owner = owner[parts[i]];
    if (!owner || (typeof owner !== 'object' && typeof owner !== 'function')) return null;
  }
  var name = parts[parts.length - 1];
  return typeof owner[name] === 'function' ? {owner: owner, method: owner[name]} : null;
}
`;

export async function cepBridgeStatus(args, executeJsx) {
  const entries = (args.entryPoints || []).map(name => ({ name, parts: entryParts(name) }));
  const code = RESOLVE + 'var entries=' + literal(entries) + ',rows=[];for(var i=0;i<entries.length;i++)rows.push({name:entries[i].name,callable:!!resolveEntry(entries[i].parts)});return {extensionId:' +
    literal(args.expectedExtensionId) + ',projectPath:app.project.file?app.project.file.fsName:null,entryPoints:rows};';
  return executeJsx({ ...args, transport: 'cdp', code, readOnly: true });
}

export async function cepCallHost(args, executeJsx) {
  const parts = entryParts(args.entryPoint);
  const parameters = plainJson(args.argsJson, []);
  if (!Array.isArray(parameters) || parameters.length > 64) throw new Error('argsJson must be a JSON array of up to 64 positional arguments');
  const code = RESOLVE + 'var entry=resolveEntry(' + literal(parts) + ');if(!entry)throw new Error("Registered JSX entry point not found");return entry.method.apply(entry.owner,' +
    literal(parameters) + ');';
  return executeJsx({ ...args, transport: 'cdp', code });
}

export async function callNative(args, executeJsx, runDirectory) {
  if (!namePattern.test(args.method)) throw new Error('Expected a dotted native method name');
  const parameters = plainJson(args.argsJson, {});
  const dir = await runDirectory(args);
  const runId = path.basename(dir);
  const requestPath = path.join(dir, 'native-bridge.request');
  const nativeResultPath = path.join(dir, nativeResult);
  const expectedProject = args.projectPath;
  if (expectedProject && (!path.isAbsolute(expectedProject) || !/\.aepx?$/i.test(expectedProject))) {
    throw new Error('projectPath must be an absolute .aep or .aepx path');
  }
  await fs.writeFile(path.join(dir, nativeRequest), JSON.stringify({ schemaVersion: 1, runId, method: args.method, args: parameters }), { flag: 'wx' });
  await fs.writeFile(requestPath, ['AEffectMCP/1', runId, args.method, JSON.stringify(parameters)].join('\n'), { flag: 'wx' });
  const guard = expectedProject
    ? 'var expected=(new File(' + literal(path.normalize(expectedProject)) + ')).fsName,actual=app.project.file?app.project.file.fsName:"";if(/^Windows/i.test($.os)){expected=expected.toLowerCase();actual=actual.toLowerCase();}if(expected!==actual)throw new Error("The open AE project does not match projectPath");'
    : '';
  const key = literal(globalRequest);
  const code = guard +
    'var id=app.findMenuCommandId(' + literal(args.commandName) + ');if(!id)throw new Error("Native bridge command not found");' +
    'var key=' + key + ',saved=$.getenv(key);try{$.setenv(key,' + literal(requestPath) +
    ');app.executeCommand(id);}finally{$.setenv(key,saved||"");}return {commandId:id};';
  let host;
  try { host = await executeJsx({ ...args, code }); }
  catch (e) { throw new Error(e.message + '; nativeResult=' + nativeResultPath); }
  if (!host.success) return { ...host, nativeResultPath };
  const response = await nativeStatus({ nativeResultPath });
  if (response.state === 'unknown') {
    return { success: false, state: 'unknown', host, nativeResultPath, error: 'The AE command returned without a correlated native response' };
  }
  return { ...response, host, nativeResultPath };
}

export async function nativeStatus({ nativeResultPath }) {
  if (!path.isAbsolute(nativeResultPath) || path.basename(nativeResultPath) !== nativeResult) {
    throw new Error('nativeResultPath must be an absolute native-result.json path');
  }
  const request = JSON.parse(await fs.readFile(path.join(path.dirname(nativeResultPath), nativeRequest), 'utf8'));
  let response;
  try { response = JSON.parse((await fs.readFile(nativeResultPath, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return { state: 'unknown', nativeResultPath }; throw e; }
  if (response.schemaVersion !== 1 || response.runId !== request.runId || response.method !== request.method || typeof response.success !== 'boolean') {
    throw new Error('Uncorrelated or invalid native response: ' + nativeResultPath);
  }
  return { ...response, state: response.success ? 'complete' : 'failed', nativeResultPath };
}
