# Structured After Effects calls

| Tool | Use |
| --- | --- |
| `ae_project_graph` | Read item kinds, folder hierarchy, and direct composition-to-layer-source references. `layerLimit` covers the leading layers of each composition. Compare `layersScanned` with `layerCount` before claiming the graph is complete. |
| `ae_comp_details` | Read timing, renderer, work area and a page of layers with IDs, parent, source, track matte, selection and timeline flags. |
| `ae_property_tree` | Read property paths, types, key counts, expression state and separated dimensions. Limit depth or focus on a `propertyPath` for large groups. |
| `ae_keyframe_details` | Read key times, values, interpolation, temporal ease and spatial controls. For composition markers omit both `layerId` and `propertyPath`. |
| `ae_sample_property` | At `times` in composition seconds, return each value before and after expression evaluation and the AE expression error. Shapes return vertices and tangents. Text documents return text and first-character font information. |
| `ae_footage_audit` | Inspect main and proxy paths, missing flags, interpretation and composition usage. `missingOnly` filters the current project-item page. Follow `nextOffset` even if a filtered page is empty. |
| `ae_render_queue_details` | Read queued comp IDs, statuses, spans and output modules. Set `includeSettings: true` for AE’s render and output-module setting maps. |
| `ae_edit_properties` | Batch numeric static values, key upserts or expressions on one layer. Each entry targets a different property and specifies exactly one of `value`, `keys`, or `expression`. |
| `ae_apply_effect` | Add a plug-in by its match name. `parameters` takes numeric initial values with property paths relative to the effect. The result verifies insertion and parameter readback. |
| `ae_set_markers` | Upsert markers by time on the composition, or supply `layerId` for layer markers. Omitted fields retain existing values. |

## Targets and transport

- Use `ae_project_graph` or `ae_inspect_host` to get the composition ID, then `ae_comp_details` to get the layer ID. Read IDs from the target project. Layer ID selectors require AE 22 or later. Track matte layer IDs require its API in AE 23 or later.
- The read tools default to the current project. Supply absolute `projectPath` to verify its identity. With Windows CLI `launchMode: "isolated"`, the read tools open the specified saved `.aep` or `.aepx` in an owned helper and inspect the saved state.
- The three write tools require absolute `projectPath` and check the project already open in the host before editing. They group edits for Undo, read back the edited state, and leave the project open for the caller to save. A wrong project, comp, or layer fails before editing. A write or verification failure attempts to restore the values changed by that call and reports any restoration failure.
- Use the path returned by `ae_property_tree`. Each step contains `matchName`. Under an indexed group supply the child’s 1-based `index` as well, and keep the `name` guard returned by the tree. Re-read the path after renaming or reordering effects, masks, or shape groups. Resolve split Position through its individual dimension properties.
- `offset` starts at zero on paged reads. Continue with `nextOffset` until it is `null`. `ae_footage_audit` checks the AE source and its reported file path, including the first path of an image sequence. A full sequence integrity check requires separate file evidence.

## Examples

Sample Position on a composition’s layer. Adapt the three identifiers to the target returned by the read tools.

```json
{
  "projectPath": "E:/work/example.aep",
  "compId": 17,
  "layerId": 29,
  "propertyPath": [{"matchName":"ADBE Transform Group"},{"matchName":"ADBE Position"}],
  "times": [0, 0.5, 1]
}
```

Batch opacity and rotation edits with `ae_edit_properties`. Numeric and vector writes use AE’s native units. `value` requires a property without keyframes. `keys` updates the requested times and keeps other keys. An empty `expression` clears it. Expression validation samples the composition’s current time. Use `ae_sample_property` at other relevant times.

```json
{
  "projectPath": "E:/work/example.aep",
  "compId": 17,
  "layerId": 29,
  "edits": [
    {"propertyPath":[{"matchName":"ADBE Transform Group"},{"matchName":"ADBE Opacity"}],"keys":[{"time":0,"value":100},{"time":1,"value":0}]},
    {"propertyPath":[{"matchName":"ADBE Transform Group"},{"matchName":"ADBE Rotate Z"}],"expression":"time * 30"}
  ]
}
```

See [transport and operations](mcp-control.md) for transport arguments and direct CLI invocation. Two successful concurrent reads do not establish mutation ordering across independent clients. For a shared AEP use the collaboration protocol. For rendered effects, compare pixels separately.
