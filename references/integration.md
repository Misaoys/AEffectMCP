# JSX, CEP and AEX integration

| Tool | Use |
| --- | --- |
| `ae_start_host` | Start or check Windows AE and wait for fresh JSX readiness. `continueAfterCrash: true` adds `-noerr`; `launchMode: "isolated"` runs a disposable no-UI host. |
| `ae_recover_startup` | Click Continue once in an existing Windows AE Crash Repair or Startup Repair dialog and reconcile the previous command by its run receipt. |
| `ae_host_lock_status` / `ae_host_lock_resolve` | Inspect a busy or uncertain AE command and resolve the specific run using host evidence. |
| `ae_cep_bridge_status` | Verify the exact live extension and check its registered JSX entry points. |
| `ae_cep_call_host` | Call a registered ExtendScript function with positional JSON arguments through the selected panel. |
| `ae_native_call` / `ae_native_status` | Dispatch a project-owned native method through a registered AEGP command and check its correlated response. |
| `ae_aex_inspect` | Inspect a Windows AEX binary for architecture, PiPL presence, named exports and SHA-256. Specify `installedPath` to compare the deployed file. |
| `ae_effect_registry` | Resolve explicit effect match names against the live `app.effects` registry. |
| `ae_create_effect_fixture` | Make and save control and candidate comps with identical animated input and a verified effect on the candidate. |
| `ae_compare_render_frames` | Compare two decoded 8-bit PNG or TIFF frames with Python and Pillow. Reports RGBA differences and tolerance. |

## Startup and command ownership

Use `continueAfterCrash: true` to launch a new Windows AE process with `-noerr`. When that repair window is already displayed, call `ae_recover_startup`. The tool verifies the AE process, dialog heading and buttons, then sends Continue to that dialog without moving the desktop pointer. It recognizes Simplified Chinese and English via Windows OCR. Supply `afterfxPid` when more than one matching AE process is open. Supply the exact `runId` from `ae_host_lock_status` when already tracking a blocked command. See the [Adobe Community startup report](https://community.adobe.com/questions-529/how-to-supress-crash-repair-options-becuase-i-am-automating-the-rendering-process-via-script-59819).

After Continue, read `previous.state` and `lockReleased` in the result. The tool waits for the original JSX receipt and keeps the lock until that run has a terminal status. `complete` and `failed` report the original outcome. An absent or uncorrelated receipt leaves the command blocked. Calling recovery again for the same block checks the existing attempt and receipt without posting another click. A late CEP JSX callback can be read from the same live panel target. If the panel closed or reloaded before reporting, the result can remain unknown.

All bundled JSX and CEP evaluation calls share a per-user host lock across separate Node processes. A busy response means dispatch did not start. An uncertain mutation or startup retains the lock. Inspect `ae_host_lock_status`, then use `ae_jsx_status` on its `resultPath` if present. Resolve the exact `runId` after terminal evidence. Use `confirmStopped: true` only when independently certain the previous command and any task helpers have stopped. Raw scripts that deliberately schedule later work, other applications, and direct AE actions operate outside this lock. Independent aerender jobs use separate processes and output directories. Collaboration also keeps its per-project write lock.

## Live CEP calls

Read `.debug` and the installed manifest with `ae_collect_diagnostics`, then select the exact installed extension URL and `targetId` from `ae_cep_targets`. Provide `port`, `targetId`, and `expectedExtensionId` to both bridge tools. `ae_cep_bridge_status` can check a list of registered dotted JSX names. `ae_cep_call_host` invokes one name with `argsJson` as a JSON array. The result uses the normal fresh JSX envelope. Provide `verifyCode` when a call changes project state. Prefer the panel’s real handler with `ae_evaluate_panel` when the client-side serialization or UI behavior is itself under test.

## Add a project-owned native operation

The Windows x64 reference adapter in `native/` registers the **AEffectMCP Native Bridge** menu command. Build with `native/build-win.cmd` from an x64 Visual Studio Developer Command Prompt. Pass the Adobe SDK `Examples` directory and a build output directory. Inspect the build and install the resulting `AEffectMCPBridge.aex` with the target project’s install path before starting the intended AE host. Use its actual startup and loader evidence.

Call `ae_native_call` with `commandName: "AEffectMCP Native Bridge"` and `method: "host.suites"` or `method: "project.activeItem"`. Run through Windows CLI or give the CEP target and its extension ID. Include `projectPath` for operations scoped to a particular open project. The reference adapter uses the AEGP Item and Stream suites and accepts an empty arguments object.

To extend it, add an explicit native method and validate its inputs and suite version. The client sets `AE_MCP_NATIVE_REQUEST` only while invoking the registered menu command. The request UTF-8 file contains four lines: `AEffectMCP/1`, the run ID, the dotted method, and one JSON arguments value. Respond synchronously using an atomically published sibling `native-result.json` with `schemaVersion: 1`, the exact `runId` and `method`, a boolean `success`, and `data` or `error`. Use the project’s JSON parser for argument-bearing operations. `ae_native_status` verifies the request/response correlation without replaying a command.

## Effect acceptance

1. Build for the target SDK and architecture, then compare built and installed binaries with `ae_aex_inspect`. Check fresh loader evidence and the exact registration with `ae_effect_registry`.
2. Run `ae_create_effect_fixture` with the effect match name and its initial parameters. It returns the isolated AEP, control/candidate comp names and available output module templates. For project-specific footage or JSX behavior, make an owned fixture using `ae_test_session_create` and `ae_execute_jsx`.
3. Use `ae_render_start` to render matching frame ranges and output templates, then consult `ae_render_status`. Compare corresponding PNG or TIFF frames using `ae_compare_render_frames`. `expect: "different"` checks that at least one pixel crosses the tolerance. `expect: "match"` checks equivalence within the tolerance. `ignoreTransparentRgb` can ignore RGB only when both pixels are fully transparent.
4. For MFR, repeat the same candidate with `mfr: "ON"` and `mfr: "OFF"` where appropriate and compare multiple corresponding frames. Then review source flags, PiPL and resource lifetime in [the native lifecycle reference](aex-lifecycle.md). Float/HDR, color-managed and sequence comparisons can use the project’s own verifier.
