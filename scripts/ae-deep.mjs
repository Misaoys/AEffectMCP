import fs from 'node:fs/promises';
import path from 'node:path';

const hostCode = await fs.readFile(new URL('./ae-deep.jsx', import.meta.url), 'utf8');
const string = { type: 'string' };
const text = { ...string, minLength: 1 };
const number = { type: 'number' };
const boolean = { type: 'boolean' };
const count = (minimum, maximum) => ({ type: 'integer', minimum, ...(maximum === undefined ? {} : { maximum }) });
const list = (items, maxItems, minItems = 1) => ({ type: 'array', minItems, maxItems, items });
const object = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required });
const numericValue = { oneOf: [number, list(number, 4)] };
const segment = object({ matchName: text, index: count(1), name: text }, ['matchName']);
const propertyPath = list(segment, 24);
const project = { projectPath: text };
const comp = { ...project, compId: count(1) };
const layer = { ...comp, layerId: count(1) };
const property = { ...layer, propertyPath };
const page = { offset: count(0), limit: count(1, 200) };
const key = object({ time: number, value: numericValue }, ['time', 'value']);
const marker = object({
  time: number, comment: string, duration: { type: 'number', minimum: 0 }, chapter: string,
  url: string, frameTarget: string, cuePointName: string, eventCuePoint: boolean,
}, ['time', 'comment']);
const edit = { oneOf: [
  object({ propertyPath, value: numericValue }, ['propertyPath', 'value']),
  object({ propertyPath, expression: string }, ['propertyPath', 'expression']),
  object({ propertyPath, keys: list(key, 200) }, ['propertyPath', 'keys']),
] };
export const effectParameters = list(object({ propertyPath, value: numericValue }, ['propertyPath', 'value']), 50);

const definitions = [
  ['ae_project_graph', 'Page project items with folder IDs and each composition’s direct layer-source dependencies.', { ...project, ...page, layerLimit: count(1, 100) }, [], 'projectGraph'],
  ['ae_comp_details', 'Get composition settings and a page of timeline layers, including parent, source, matte, timing, and selection.', { ...comp, ...page }, ['compId'], 'compDetails'],
  ['ae_property_tree', 'Explore a layer’s AE property groups and their match-name paths, types, key counts, and expression state.', { ...property, depth: count(0, 8), limit: count(1, 500) }, ['compId', 'layerId'], 'propertyTree'],
  ['ae_keyframe_details', 'Read key values, interpolation, easing, and spatial tangents. Omit layerId and propertyPath for composition markers.', { ...property, ...page }, ['compId'], 'keyframeDetails'],
  ['ae_sample_property', 'Evaluate a property before and after expressions at explicit composition times in seconds.', { ...property, times: list(number, 100) }, ['compId', 'layerId', 'propertyPath', 'times'], 'sampleProperty'],
  ['ae_footage_audit', 'Page project items for missing footage and inspect media, source paths, proxies, interpretation, and usage.', { ...project, ...page, missingOnly: boolean }, [], 'footageAudit'],
  ['ae_render_queue_details', 'Inspect queued compositions, render spans, output modules and files, optionally including settings.', { ...project, ...page, includeSettings: boolean }, [], 'renderQueueDetails'],
  ['ae_edit_properties', 'Set static numbers or vectors, upsert numeric keys, or set expressions in a named saved project open in AE. Uses one undo group and verifies host state.', { ...layer, edits: list(edit, 50) }, ['projectPath', 'compId', 'layerId', 'edits'], 'editProperties', 'AEffectMCP Edit Properties'],
  ['ae_apply_effect', 'Append an effect by AE match name, optionally initialize numeric parameters, and verify the new effect in the host.', { ...layer, effectMatchName: text, parameters: effectParameters }, ['projectPath', 'compId', 'layerId', 'effectMatchName'], 'applyEffect', 'AEffectMCP Add Effect'],
  ['ae_set_markers', 'Upsert and verify composition or layer markers by time in a named saved project open in AE.', { ...layer, markers: list(marker, 200) }, ['projectPath', 'compId', 'markers'], 'setMarkers', 'AEffectMCP Set Markers'],
];

export const deepTools = transport => definitions.map(([name, description, properties, required, , undoGroup]) => {
  const { launchMode, ...runningHost } = transport;
  return { name, description, properties: { ...(undoGroup ? runningHost : transport), ...properties }, required, readOnly: !undoGroup };
});

export async function callDeepTool(name, args, executeJsx) {
  const definition = definitions.find(entry => entry[0] === name);
  const [, , , , operation, undoGroup] = definition;
  if (operation === 'keyframeDetails' && ((args.layerId === undefined) !== (args.propertyPath === undefined))) {
    throw new Error('Supply both layerId and propertyPath, or omit both for composition markers');
  }
  const { transport, afterfxPath, targetId, port, launchMode, continueAfterCrash, workDir, timeoutMs, ...input } = args;
  if (launchMode === 'isolated' && !input.projectPath) throw new Error('An isolated read requires projectPath');
  if (input.projectPath) {
    if (!path.isAbsolute(input.projectPath) || !/\.aepx?$/i.test(input.projectPath)) {
      throw new Error('projectPath must be an absolute .aep or .aepx path');
    }
    input.projectPath = path.normalize(input.projectPath);
    if (launchMode === 'isolated' && !(await fs.stat(input.projectPath)).isFile()) {
      throw new Error('projectPath must name a saved project file');
    }
  }
  // Keep generated JSX ASCII even in CLI hosts that read scripts with a legacy code page.
  const encoded = jsxLiteral(input);
  const code = `${hostCode}\nreturn runDeep(${JSON.stringify(operation)}, ${encoded}, ${launchMode === 'isolated'});`;
  // Mutation operations set verified only after reading their postconditions from AE.
  const verifyCode = undoGroup ? 'return result.data.verified === true;' : undefined;
  return executeJsx({ transport, afterfxPath, targetId, port, launchMode, continueAfterCrash, workDir, timeoutMs, code, undoGroup, verifyCode, readOnly: !undoGroup });
}

function jsxLiteral(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

export async function effectFixture(args, createTestSession, executeJsx) {
  const session = await createTestSession();
  const { afterfxPath, continueAfterCrash, timeoutMs, ...input } = args;
  const code = hostCode + '\nvar input=' + jsxLiteral(input) + ',file=new File(' + jsxLiteral(session.projectPath) + ');' +
    'return buildEffectFixture(input,file);';
  try {
    const result = await executeJsx({
      launchMode: 'isolated', workDir: session.sessionDir, afterfxPath, continueAfterCrash, timeoutMs, code,
      verifyCode: 'return !!app.project.file && result.data.verified === true && app.project.renderQueue.numItems === 2;'
    });
    return { ...result, ...session };
  } catch (e) {
    throw new Error(e.message + '; fixtureSession=' + session.sessionId);
  }
}
