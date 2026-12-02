<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg">
  <img alt="AEffectMCP for Adobe After Effects" src="assets/banner-light.svg" width="1200">
</picture>

<p>
  <img alt="Version 1.6" src="assets/badge-version.svg">
  <img alt="41 MCP tools" src="assets/badge-tools.svg">
  <img alt="Node.js 22+" src="assets/badge-node.svg">
  <a href="LICENSE"><img alt="MIT license" src="assets/badge-license.svg"></a>
</p>

[English](README.md) · [简体中文](README.zh-CN.md)

**AEffectMCP is a local MCP server for Adobe After Effects.** It runs JSX in the real host, calls registered methods through CEP or a project-owned AEX bridge, and records what AE actually did. Use it to inspect a project, make a verified edit, diagnose a plug-in, or compare rendered frames.

## What you can do

| Task | Entry points |
| --- | --- |
| Inspect a project | `ae_project_graph`, `ae_comp_details`, `ae_footage_audit`, `ae_render_queue_details` |
| Debug animation and expressions | `ae_property_tree`, `ae_keyframe_details`, `ae_sample_property`. Compare values before and after expression evaluation. |
| Edit the open project | `ae_edit_properties`, `ae_apply_effect`, `ae_set_markers`. Target the saved project and elements by path and ID, then read back the changes. |
| Connect CEP, JSX and AEX | `ae_cep_bridge_status`, `ae_cep_call_host`, `ae_native_call`. The reference AEGP adapter can be extended with project-specific native methods. |
| Validate an effect | `ae_aex_inspect`, `ae_create_effect_fixture`, `ae_render_start`, `ae_compare_render_frames`. Check installed binaries, render control and candidate comps, and compare decoded pixels. |
| Recover a blocked startup | `ae_recover_startup` handles an already-open Windows repair dialog and reconciles the preceding command. |

See the [tool reference](references/mcp-control.md), [structured host calls](references/deep-host.md), and [CEP and AEX integration guide](references/integration.md).

## Recover from an open repair dialog

On Windows, `ae_recover_startup` verifies the AE process and the repair dialog, then clicks **Continue** once. It checks the previous command using its original run ID. A terminal result allows the lock to release. An unknown result keeps subsequent commands blocked. Use `ae_host_lock_status` to see the blocked run when troubleshooting.

## Quick start

Install After Effects and use Node.js 22 or newer. The MCP server has no npm dependencies.

```sh
git clone https://github.com/Misaoys/AEffectMCP.git
cd AEffectMCP
node scripts/ae-mcp.mjs --call ae_discover
```

### Connect to Codex

Add the following to your Codex MCP configuration. Replace the example paths with the paths reported by discovery or verified on your machine.

```toml
[mcp_servers.ae-mcp]
command = 'node'
args = ['C:/tools/AEffectMCP/scripts/ae-mcp.mjs', '--stdio']
startup_timeout_sec = 10
tool_timeout_sec = 60
env_vars = ['ALLUSERSPROFILE', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'COMPUTERNAME', 'OS', 'ProgramData', 'ProgramFiles(x86)', 'ProgramW6432', 'PUBLIC', 'TMP', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE', 'windir']

[mcp_servers.ae-mcp.env]
AE_MCP_AFTERFX = 'C:/Program Files/Adobe/Adobe After Effects 2025/Support Files/AfterFX.exe'
AE_MCP_AERENDER = 'C:/Program Files/Adobe/Adobe After Effects 2025/Support Files/aerender.exe'
```

Reconnect the client and check that it lists 41 tools. For the optional `$ae-mcp` skill, clone the repository into the Codex skills directory as `ae-mcp`. The MCP registration above connects the server. Any MCP client that supports local stdio can start it with `node scripts/ae-mcp.mjs --stdio`.

Start with `ae_inspect_host` for the current project. For a disposable Windows test, create a managed session with `ae_test_session_create` and use the isolated launcher. See [transport and operations](references/mcp-control.md) for example arguments.

## Verified on real After Effects

- Windows AE 25.6.4 completed the structured project and timeline operations, including rollback after an invalid expression.
- An installed CEP panel called JSX and the Windows x64 AEGP reference plug-in.
- AE displayed the Simplified Chinese crash-repair dialog. The tool clicked Continue, recovered the original receipt, blocked concurrent commands, and verified a subsequent edit. A late CEP result was recovered from the original callback.
- aerender produced three TIFF frames per run for a Gaussian Blur fixture. The effect differed from the control, and corresponding frames matched with Multi-Frame Rendering enabled and disabled in that fixture.

The bundled Windows launcher and dialog recovery are Windows-specific. CEP requires an installed panel and an exposed local debug target. Frame comparison uses Python with Pillow for 8-bit PNG or TIFF. macOS has yet to be verified on a real host. The [evidence guide](references/evidence-ladder.md) explains what each check establishes.

## Development

```sh
npm test
```

On Windows, run `npm run test:collector` for the diagnostics collector. CI exercises fixtures. For live host or effects work, use a disposable AEP and record the host version, run ID, and the postcondition or pixel comparison. The Adobe SDK is required to [build the optional AEGP adapter](references/integration.md#add-a-project-owned-native-operation).

## License

[MIT](LICENSE). Adobe software and SDKs are distributed separately.
