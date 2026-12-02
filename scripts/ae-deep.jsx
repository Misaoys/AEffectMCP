// ExtendScript (ES3). Included inside the normal JSX delivery wrapper.
function deepId(item) {
  return item ? item.id || null : null;
}

function deepEnum(values, value, names) {
  for (var i = 0; i < names.length; i++) if (values[names[i]] === value) return names[i];
  return String(value);
}

var deepPropertyTypes = ['PROPERTY', 'INDEXED_GROUP', 'NAMED_GROUP'];
var deepValueTypes = ['NO_VALUE', 'ThreeD_SPATIAL', 'ThreeD', 'TwoD_SPATIAL', 'TwoD', 'OneD', 'COLOR', 'CUSTOM_VALUE', 'MARKER', 'LAYER_INDEX', 'MASK_INDEX', 'SHAPE', 'TEXT_DOCUMENT'];
var deepInterpolationTypes = ['LINEAR', 'BEZIER', 'HOLD'];

function deepPage(total, args) {
  var offset = Math.min(total, args.offset || 0);
  var end = Math.min(total, offset + (args.limit || 50));
  return { offset: offset, end: end, total: total, nextOffset: end < total ? end : null, rows: [] };
}

function deepLayer(comp, id) {
  if (typeof app.project.layerByID !== 'function') throw new Error('Layer ID lookup requires After Effects 22 or newer');
  var layer = app.project.layerByID(id);
  if (!layer || deepId(layer.containingComp) !== comp.id) throw new Error('Layer ID ' + id + ' not found in composition ' + comp.id);
  return layer;
}

function deepExpression(prop) {
  return prop.canSetExpression
    ? { text: prop.expression, enabled: prop.expressionEnabled, error: prop.expressionError }
    : null;
}

function deepMarker(value) {
  return {
    comment: value.comment, duration: value.duration, chapter: value.chapter, url: value.url,
    frameTarget: value.frameTarget, cuePointName: value.cuePointName, eventCuePoint: value.eventCuePoint,
    label: value.label, protectedRegion: value.protectedRegion
  };
}

function deepValue(prop, value) {
  switch (prop.propertyValueType) {
    case PropertyValueType.SHAPE:
      return { vertices: value.vertices, inTangents: value.inTangents, outTangents: value.outTangents, closed: value.closed };
    case PropertyValueType.TEXT_DOCUMENT:
      return { text: value.text, font: value.font, fontSize: value.fontSize };
    case PropertyValueType.MARKER:
      return deepMarker(value);
    default:
      return value;
  }
}

function deepReadableValue(prop) {
  if (prop.propertyValueType === PropertyValueType.NO_VALUE || prop.propertyValueType === PropertyValueType.CUSTOM_VALUE) {
    throw new Error('After Effects does not expose values for property ' + prop.matchName + ' (' + prop.propertyValueType + ')');
  }
}

function deepResolve(root, parts) {
  var current = root, next, step;
  for (var i = 0; i < parts.length; i++) {
    step = parts[i];
    if (current.propertyType === PropertyType.PROPERTY) throw new Error('Property path continues below a value at step ' + (i + 1));
    if (step.index === undefined && current.propertyType === PropertyType.INDEXED_GROUP) {
      throw new Error('An indexed property group requires the child index at step ' + (i + 1));
    }
    next = current.property(step.index === undefined ? step.matchName : step.index);
    if (!next || next.matchName !== step.matchName || (step.name !== undefined && next.name !== step.name)) {
      throw new Error('Property path no longer matches at step ' + (i + 1) + ': ' + step.matchName);
    }
    current = next;
  }
  return current;
}

function deepLeaf(root, parts) {
  var prop = deepResolve(root, parts);
  if (!prop || prop.propertyType !== PropertyType.PROPERTY) throw new Error('Expected a value property');
  return prop;
}

function projectGraph(args) {
  var project = app.project;
  var page = deepPage(project.numItems, args);
  page.activeItemId = deepId(project.activeItem);
  page.layerLimit = args.layerLimit || 50;
  for (var i = page.offset + 1; i <= page.end; i++) {
    var item = project.item(i);
    var isComp = item instanceof CompItem;
    var kind = 'other';
    if (isComp) kind = 'composition';
    else if (item instanceof FolderItem) kind = 'folder';
    else if (item instanceof FootageItem) kind = 'footage';
    var row = { id: item.id, name: item.name, parentFolderId: deepId(item.parentFolder), kind: kind };
    if (isComp) {
      row.layerCount = item.numLayers;
      row.layersScanned = Math.min(item.numLayers, page.layerLimit);
      row.sources = [];
      var seen = {};
      for (var j = 1; j <= row.layersScanned; j++) {
        var layer = item.layer(j);
        var source = typeof layer.threeDLayer === 'boolean' ? layer.source : null;
        if (!source || seen[source.id]) continue;
        seen[source.id] = true;
        row.sources.push({ id: source.id, kind: source instanceof CompItem ? 'composition' : 'footage' });
      }
    }
    page.rows.push(row);
  }
  return page;
}

function compDetails(args, comp) {
  var page = deepPage(comp.numLayers, args);
  page.composition = {
    id: comp.id, name: comp.name, width: comp.width, height: comp.height, pixelAspect: comp.pixelAspect,
    duration: comp.duration, frameRate: comp.frameRate, frameDuration: comp.frameDuration,
    displayStartTime: comp.displayStartTime, time: comp.time, workAreaStart: comp.workAreaStart,
    workAreaDuration: comp.workAreaDuration, renderer: comp.renderer, markerCount: comp.markerProperty.numKeys
  };
  for (var i = page.offset + 1; i <= page.end; i++) {
    var layer = comp.layer(i), isAV = typeof layer.threeDLayer === 'boolean';
    page.rows.push({
      id: deepId(layer), index: layer.index, name: layer.name, matchName: layer.matchName,
      parentId: deepId(layer.parent), sourceId: isAV ? deepId(layer.source) : null,
      trackMatteLayerId: isAV ? deepId(layer.trackMatteLayer) : null,
      trackMatteType: isAV ? deepEnum(TrackMatteType, layer.trackMatteType, ['NO_TRACK_MATTE', 'ALPHA', 'ALPHA_INVERTED', 'LUMA', 'LUMA_INVERTED']) : null,
      locked: layer.locked, selected: layer.selected, enabled: layer.enabled, solo: layer.solo,
      threeDLayer: isAV ? layer.threeDLayer : null, inPoint: layer.inPoint, outPoint: layer.outPoint,
      startTime: layer.startTime, stretch: layer.stretch
    });
  }
  return page;
}

function propertyTree(args, comp, layer) {
  var rootPath = args.propertyPath || [];
  var root = rootPath.length ? deepResolve(layer, rootPath) : layer;
  var depth = args.depth === undefined ? 2 : args.depth;
  var limit = args.limit || 120;
  var rows = [], truncated = false;
  // Layer.numProperties enumerates the indexed roots only. Read AE's named layer roots explicitly.
  var layerRoots = [
    'ADBE Marker', 'ADBE Time Remapping', 'ADBE Transform Group', 'ADBE Audio Group',
    'ADBE Text Properties', 'ADBE Root Vectors Group', 'ADBE Camera Options Group',
    'ADBE Light Options Group', 'ADBE Material Options Group', 'ADBE Plane Options Group',
    'ADBE Extrsn Options Group', 'ADBE Layer Styles', 'ADBE Layer Overrides',
    'ADBE MTrackers', 'ADBE Compositing Options'
  ];
  function children(parent, parentPath, level) {
    var indexed = parent.propertyType === PropertyType.INDEXED_GROUP;
    var seen = {};
    var candidates = parent.numProperties || 0;
    var named = parent === layer ? layerRoots : [];
    for (var i = 0; i < candidates + named.length && !truncated; i++) {
      var child = parent.property(i < candidates ? i + 1 : named[i - candidates]);
      if (!child || !child.matchName) continue;
      var match = child.matchName;
      if (seen['$' + match] && i >= candidates) continue;
      seen['$' + match] = true;
      var step = { matchName: match };
      if (indexed) { step.index = child.propertyIndex; step.name = child.name; }
      visit(child, parentPath.concat([step]), level);
    }
  }
  function visit(prop, parts, level) {
    if (rows.length >= limit) { truncated = true; return; }
    var leaf = prop.propertyType === PropertyType.PROPERTY;
    var row = { path: parts, name: prop.name, matchName: prop.matchName, type: deepEnum(PropertyType, prop.propertyType, deepPropertyTypes) };
    if (leaf) {
      row.valueType = deepEnum(PropertyValueType, prop.propertyValueType, deepValueTypes);
      row.numKeys = prop.numKeys;
      row.expression = prop.canSetExpression ? { enabled: prop.expressionEnabled, error: prop.expressionError } : null;
      if (prop.isSeparationLeader) row.dimensionsSeparated = prop.dimensionsSeparated;
    } else {
      row.numProperties = prop.numProperties;
    }
    rows.push(row);
    if (!leaf && level < depth) children(prop, parts, level + 1);
  }
  if (root === layer) children(layer, [], 0);
  else visit(root, rootPath, 0);
  return { compId: comp.id, layerId: layer.id, depth: depth, rows: rows, truncated: truncated };
}

function keyframeDetails(args, comp, layer) {
  var prop = layer ? deepLeaf(layer, args.propertyPath) : comp.markerProperty;
  deepReadableValue(prop);
  var page = deepPage(prop.numKeys, args);
  var isMarker = prop.propertyValueType === PropertyValueType.MARKER;
  function ease(values) {
    var result = [];
    for (var j = 0; j < values.length; j++) result.push({ speed: values[j].speed, influence: values[j].influence });
    return result;
  }
  for (var i = page.offset + 1; i <= page.end; i++) {
    var row = { index: i, time: prop.keyTime(i), value: deepValue(prop, prop.keyValue(i)) };
    if (!isMarker) {
      row.inInterpolation = deepEnum(KeyframeInterpolationType, prop.keyInInterpolationType(i), deepInterpolationTypes);
      row.outInterpolation = deepEnum(KeyframeInterpolationType, prop.keyOutInterpolationType(i), deepInterpolationTypes);
      row.inEase = ease(prop.keyInTemporalEase(i));
      row.outEase = ease(prop.keyOutTemporalEase(i));
      if (prop.isSpatial) row.spatial = {
        inTangent: prop.keyInSpatialTangent(i), outTangent: prop.keyOutSpatialTangent(i),
        continuous: prop.keySpatialContinuous(i), autoBezier: prop.keySpatialAutoBezier(i), roving: prop.keyRoving(i)
      };
    }
    page.rows.push(row);
  }
  page.expression = deepExpression(prop);
  page.valueType = deepEnum(PropertyValueType, prop.propertyValueType, deepValueTypes);
  return page;
}

function sampleProperty(args, comp, layer) {
  var prop = deepLeaf(layer, args.propertyPath);
  deepReadableValue(prop);
  var samples = [];
  for (var i = 0; i < args.times.length; i++) {
    var time = args.times[i];
    var before = deepValue(prop, prop.valueAtTime(time, true));
    var after = deepValue(prop, prop.valueAtTime(time, false));
    samples.push({ time: time, before: before, after: after, expressionError: prop.canSetExpression ? prop.expressionError : null });
  }
  return { valueType: deepEnum(PropertyValueType, prop.propertyValueType, deepValueTypes), expression: deepExpression(prop), samples: samples };
}

function footageAudit(args) {
  function inspectSource(source) {
    if (!source) return null;
    var row = { kind: 'unknown', still: source.isStill };
    if (source instanceof FileSource) {
      var file = source.file;
      row.kind = 'file';
      row.path = file ? file.fsName : null;
      row.fileExists = !!(file && file.exists);
      if (!row.fileExists) row.missingPath = source.missingFootagePath || row.path;
    } else if (source instanceof SolidSource) row.kind = 'solid';
    else if (source instanceof PlaceholderSource) row.kind = 'placeholder';
    if (!row.still) {
      row.nativeFrameRate = source.nativeFrameRate;
      row.conformFrameRate = source.conformFrameRate;
      row.displayFrameRate = source.displayFrameRate;
    }
    row.hasAlpha = source.hasAlpha;
    if (row.hasAlpha) row.alphaMode = deepEnum(AlphaMode, source.alphaMode, ['IGNORE', 'STRAIGHT', 'PREMULTIPLIED']);
    return row;
  }
  var project = app.project;
  var page = deepPage(project.numItems, args);
  for (var i = page.offset + 1; i <= page.end; i++) {
    var item = project.item(i);
    if (!(item instanceof FootageItem)) continue;
    var main = inspectSource(item.mainSource);
    var proxy = inspectSource(item.proxySource);
    var missing = main.kind === 'file' && (item.footageMissing || !main.fileExists);
    var proxyMissing = proxy !== null && proxy.kind === 'file' && !proxy.fileExists;
    if (args.missingOnly && !missing && !proxyMissing) continue;
    var compIds = [], usedIn = item.usedIn;
    for (var j = 0; j < Math.min(usedIn.length, 50); j++) compIds.push(usedIn[j].id);
    page.rows.push({
      id: item.id, name: item.name, missing: missing, proxyMissing: proxyMissing, aeFootageMissing: item.footageMissing,
      width: item.width, height: item.height, duration: item.duration, hasVideo: item.hasVideo, hasAudio: item.hasAudio,
      mainSource: main, proxySource: proxy, useProxy: item.useProxy, usedInCount: usedIn.length, usedInCompIds: compIds
    });
  }
  return page;
}

function renderQueueDetails(args) {
  var queue = app.project.renderQueue;
  var page = deepPage(queue.numItems, args);
  for (var i = page.offset + 1; i <= page.end; i++) {
    var item = queue.item(i);
    var row = {
      index: i, compId: item.comp.id, compName: item.comp.name,
      status: deepEnum(RQItemStatus, item.status, ['WILL_CONTINUE', 'NEEDS_OUTPUT', 'UNQUEUED', 'QUEUED', 'RENDERING', 'USER_STOPPED', 'ERR_STOPPED', 'DONE']),
      render: item.render, start: item.timeSpanStart, duration: item.timeSpanDuration, skipFrames: item.skipFrames,
      outputModules: []
    };
    if (args.includeSettings) row.settings = item.getSettings(GetSettingsFormat.STRING);
    for (var j = 1; j <= item.numOutputModules; j++) {
      var module = item.outputModule(j), file = module.file;
      var output = {
        index: j, name: module.name, path: file ? file.fsName : null,
        postRenderAction: deepEnum(PostRenderAction, module.postRenderAction, ['NONE', 'IMPORT', 'IMPORT_AND_REPLACE_USAGE', 'SET_PROXY'])
      };
      if (args.includeSettings) output.settings = module.getSettings(GetSettingsFormat.STRING);
      row.outputModules.push(output);
    }
    page.rows.push(row);
  }
  return page;
}

function deepCheckNumber(prop, value) {
  var length;
  switch (prop.propertyValueType) {
    case PropertyValueType.OneD: length = 0; break;
    case PropertyValueType.TwoD:
    case PropertyValueType.TwoD_SPATIAL: length = 2; break;
    case PropertyValueType.ThreeD:
    case PropertyValueType.ThreeD_SPATIAL: length = 3; break;
    case PropertyValueType.COLOR: length = 4; break;
    default: throw new Error('Property does not support numeric writes: ' + prop.matchName);
  }
  if (!((length === 0 && typeof value === 'number') || (length > 0 && value instanceof Array && value.length === length))) {
    throw new Error('Unexpected numeric dimensions for ' + prop.matchName);
  }
  if (prop.isSeparationLeader && prop.dimensionsSeparated) throw new Error('Write the separated dimensions individually');
  if (length === 0 && ((prop.hasMin && value < prop.minValue) || (prop.hasMax && value > prop.maxValue))) {
    throw new Error('Value outside the allowed property range: ' + prop.matchName);
  }
}

function deepAssertValue(actual, expected) {
  if (expected instanceof Array) {
    if (!(actual instanceof Array) || actual.length !== expected.length) throw new Error('AE returned a different value dimension after editing');
    for (var i = 0; i < expected.length; i++) deepAssertValue(actual[i], expected[i]);
  } else if (typeof actual !== 'number' || !isFinite(actual) || Math.abs(actual - expected) > 1e-6 * Math.max(1, Math.abs(expected))) {
    throw new Error('AE returned a different numeric value after editing');
  }
  return actual;
}

function deepKeyAt(prop, time) {
  if (!prop.numKeys) return 0;
  var index = prop.nearestKeyIndex(time);
  return Math.abs(prop.keyTime(index) - time) <= 1e-7 ? index : 0;
}

function deepCheckTimes(records) {
  var times = [];
  for (var i = 0; i < records.length; i++) times.push(records[i].time);
  times.sort(function(a, b) { return a - b; });
  for (var j = 1; j < times.length; j++) {
    if (times[j] - times[j - 1] <= 2e-7) throw new Error('Keyframe or marker times must be distinct');
  }
}

function deepPropertyIdentity(prop) {
  var parts = [];
  while (prop.propertyDepth > 0) {
    var parent = prop.propertyGroup(1);
    parts.unshift(parent.propertyType === PropertyType.INDEXED_GROUP ? '#' + prop.propertyIndex : prop.matchName);
    prop = parent;
  }
  return parts.join('/');
}

function deepUniqueProperty(prop, seen) {
  var id = deepPropertyIdentity(prop);
  if (seen[id]) throw new Error('Multiple edits target the same property: ' + id);
  seen[id] = true;
}

function deepTransaction(apply) {
  var restores = [];
  try {
    return apply(restores);
  } catch (error) {
    var failures = [];
    for (var i = restores.length - 1; i >= 0; i--) {
      try { restores[i](); } catch (restoreError) { failures.push(String(restoreError)); }
    }
    if (failures.length) throw new Error(String(error) + '; restoring previous values failed: ' + failures.join('; '));
    throw error;
  }
}

function deepWriteKey(restores, prop, time, value) {
  var index = deepKeyAt(prop, time);
  if (index) {
    var previous = prop.keyValue(index);
    var originalTime = prop.keyTime(index);
    restores.push(function() {
      var key = deepKeyAt(prop, originalTime);
      if (!key) throw new Error('Could not locate the original key at ' + originalTime);
      prop.setValueAtKey(key, previous);
    });
  } else {
    var count = prop.numKeys;
    index = prop.addKey(time);
    if (prop.numKeys !== count + 1) throw new Error('AE did not create a distinct key at ' + time);
    var insertedTime = prop.keyTime(index);
    restores.push(function() {
      var key = deepKeyAt(prop, insertedTime);
      if (!key) throw new Error('Could not locate the inserted key at ' + insertedTime);
      prop.removeKey(key);
    });
  }
  prop.setValueAtKey(index, value);
}

function editProperties(args, comp, layer) {
  var plan = [], seen = {}, i, j, edit, prop;
  if (layer.locked) throw new Error('Target layer is locked');
  for (i = 0; i < args.edits.length; i++) {
    edit = args.edits[i];
    prop = deepLeaf(layer, edit.propertyPath);
    deepUniqueProperty(prop, seen);
    if (edit.keys) {
      if (!prop.canVaryOverTime) throw new Error('Property cannot have keyframes: ' + prop.matchName);
      deepCheckTimes(edit.keys);
      for (j = 0; j < edit.keys.length; j++) deepCheckNumber(prop, edit.keys[j].value);
    } else if (edit.expression !== undefined) {
      if (!prop.canSetExpression) throw new Error('Property cannot have expressions: ' + prop.matchName);
    } else {
      if (prop.numKeys) throw new Error('Property has keyframes; use a keyframe edit: ' + prop.matchName);
      deepCheckNumber(prop, edit.value);
    }
    plan.push({ edit: edit, prop: prop });
  }
  function write(restores, prop, edit) {
    if (edit.keys) {
      for (var i = 0; i < edit.keys.length; i++) deepWriteKey(restores, prop, edit.keys[i].time, edit.keys[i].value);
    } else if (edit.expression !== undefined) {
      var text = prop.expression, enabled = prop.expressionEnabled;
      restores.push(function() {
        prop.expression = text;
        if (prop.expressionEnabled !== enabled) prop.expressionEnabled = enabled;
      });
      prop.expression = edit.expression;
    } else {
      var previous = prop.valueAtTime(comp.time, true);
      restores.push(function() { prop.setValue(previous); });
      prop.setValue(edit.value);
    }
  }
  return deepTransaction(function(restores) {
    for (i = 0; i < plan.length; i++) write(restores, plan[i].prop, plan[i].edit);
    var edits = [];
    for (i = 0; i < plan.length; i++) {
      edit = plan[i].edit;
      prop = plan[i].prop;
      var row = { path: edit.propertyPath };
      if (edit.keys) {
        row.keys = [];
        for (j = 0; j < edit.keys.length; j++) {
          var key = edit.keys[j], index = deepKeyAt(prop, key.time);
          if (!index) throw new Error('AE keyframe missing after edit at ' + key.time);
          row.keys.push({ index: index, time: prop.keyTime(index), value: deepAssertValue(prop.keyValue(index), key.value) });
        }
      } else if (edit.expression !== undefined) {
        if (edit.expression !== '') prop.valueAtTime(comp.time, false);
        row.expression = deepExpression(prop);
        if (row.expression.error || row.expression.text !== edit.expression || row.expression.enabled !== (edit.expression !== '')) {
          throw new Error('AE expression verification failed for ' + prop.matchName + ': ' + row.expression.error);
        }
      } else {
        row.value = deepAssertValue(prop.valueAtTime(comp.time, true), edit.value);
      }
      edits.push(row);
    }
    return { compId: comp.id, layerId: layer.id, edits: edits, verified: true };
  });
}

function applyEffect(args, comp, layer) {
  var group = layer.property('ADBE Effect Parade'), match = args.effectMatchName;
  if (layer.locked) throw new Error('Target layer is locked');
  if (!group || !group.canAddProperty(match)) throw new Error('Effect cannot be added to this layer: ' + match);
  var effect = group.addProperty(match);
  if (!effect) throw new Error('After Effects did not create effect ' + match);
  var index = effect.propertyIndex;
  try {
    if (effect.matchName !== match) throw new Error('Effect must be specified by match name');
    var parameters = args.parameters || [], plan = [], seen = {};
    for (var i = 0; i < parameters.length; i++) {
      var parameter = parameters[i], prop = deepLeaf(effect, parameter.propertyPath);
      deepUniqueProperty(prop, seen);
      if (prop.numKeys) throw new Error('Effect parameter already has keyframes: ' + prop.matchName);
      deepCheckNumber(prop, parameter.value);
      plan.push(prop);
    }
    for (var j = 0; j < plan.length; j++) plan[j].setValue(parameters[j].value);
    var applied = group.property(index);
    if (!applied || applied.matchName !== match) throw new Error('Effect missing after insertion: ' + match);
    var values = [];
    for (var k = 0; k < plan.length; k++) {
      var target = parameters[k];
      var actual = deepLeaf(applied, target.propertyPath).valueAtTime(comp.time, true);
      values.push({ path: target.propertyPath, value: deepAssertValue(actual, target.value) });
    }
    return { compId: comp.id, layerId: layer.id, index: index, name: applied.name, matchName: applied.matchName, parameters: values, verified: true };
  } catch (e) {
    try { effect.remove(); } catch (cleanup) { throw new Error(String(e) + '; removing the inserted effect failed: ' + String(cleanup)); }
    throw e;
  }
}

function setMarkers(args, comp, layer) {
  if (layer && layer.locked) throw new Error('Target layer is locked');
  var prop = layer ? layer.marker : comp.markerProperty;
  if (!prop) throw new Error('Target does not expose a marker property');
  var fields = ['comment', 'duration', 'chapter', 'url', 'frameTarget', 'cuePointName', 'eventCuePoint'];
  var markers = args.markers, i, j, request, index, value, field;
  deepCheckTimes(markers);
  return deepTransaction(function(restores) {
    for (i = 0; i < markers.length; i++) {
      request = markers[i];
      index = deepKeyAt(prop, request.time);
      value = index ? prop.keyValue(index) : new MarkerValue(request.comment);
      for (j = 0; j < fields.length; j++) {
        field = fields[j];
        if (request[field] !== undefined) value[field] = request[field];
      }
      deepWriteKey(restores, prop, request.time, value);
    }
    var rows = [];
    for (i = 0; i < markers.length; i++) {
      request = markers[i];
      index = deepKeyAt(prop, request.time);
      if (!index) throw new Error('AE marker missing after edit at ' + request.time);
      value = deepMarker(prop.keyValue(index));
      for (j = 0; j < fields.length; j++) {
        field = fields[j];
        if (request[field] === undefined) continue;
        if (field === 'duration') deepAssertValue(value[field], request[field]);
        else if (value[field] !== request[field]) throw new Error('AE marker ' + field + ' differs after edit');
      }
      rows.push({ time: prop.keyTime(index), value: value });
    }
    return { compId: comp.id, layerId: deepId(layer), markers: rows, verified: true };
  });
}

function runDeep(operation, args, isolated) {
  var operations = {
    projectGraph: projectGraph, compDetails: compDetails, propertyTree: propertyTree, keyframeDetails: keyframeDetails,
    sampleProperty: sampleProperty, footageAudit: footageAudit, renderQueueDetails: renderQueueDetails,
    editProperties: editProperties, applyEffect: applyEffect, setMarkers: setMarkers
  };
  if (args.projectPath) {
    var file = new File(args.projectPath);
    if (isolated) app.open(file);
    var actual = app.project.file;
    var expectedPath = file.fsName, actualPath = actual ? actual.fsName : '';
    if (/^Windows/i.test($.os)) {
      expectedPath = expectedPath.toLowerCase();
      actualPath = actualPath.toLowerCase();
    }
    if (actualPath !== expectedPath) throw new Error('The open AE project does not match projectPath');
  }
  var comp = args.compId ? app.project.itemByID(args.compId) : null;
  if (args.compId && !(comp instanceof CompItem)) throw new Error('Composition ID not found: ' + args.compId);
  var layer = args.layerId ? deepLayer(comp, args.layerId) : null;
  var result = operations[operation](args, comp, layer);
  result.projectPath = app.project.file ? app.project.file.fsName : null;
  return result;
}

function buildEffectFixture(args, file) {
  var project = app.project;
  project.bitsPerChannel = args.bitsPerChannel || 8;
  var width = args.width || 128, height = args.height || 128;
  var fps = args.frameRate || 24;
  var control = project.items.addComp('AEffectMCP Control', width, height, 1, args.duration || 1, fps);
  control.layers.addSolid([0.05, 0.1, 0.2], 'Background', width, height, 1);
  var shape = control.layers.addSolid([0.9, 0.45, 0.15], 'Effect target', Math.floor(width / 2), Math.floor(height / 2), 1);
  var position = shape.property('ADBE Transform Group').property('ADBE Position');
  position.setValueAtTime(0, [width / 3, height / 2]);
  position.setValueAtTime(control.duration - control.frameDuration, [width * 2 / 3, height / 2]);
  var candidate = control.duplicate();
  candidate.name = 'AEffectMCP Candidate';
  var applied = applyEffect(args, candidate, candidate.layer(1));
  var controlJob = project.renderQueue.items.add(control);
  var candidateJob = project.renderQueue.items.add(candidate);
  if (args.outputModule) {
    controlJob.outputModule(1).applyTemplate(args.outputModule);
    candidateJob.outputModule(1).applyTemplate(args.outputModule);
  }
  var availableOutputModules = candidateJob.outputModule(1).templates;
  project.save(file);
  return {
    controlComp: control.name, candidateComp: candidate.name, controlCompId: control.id, candidateCompId: candidate.id,
    bitsPerChannel: project.bitsPerChannel, width: width, height: height, frameRate: fps,
    availableOutputModules: availableOutputModules, applied: applied, verified: true
  };
}
