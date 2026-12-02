<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg">
  <img alt="适用于 Adobe After Effects 的 AEffectMCP" src="assets/banner-light.svg" width="1200">
</picture>

<p>
  <img alt="版本 1.6" src="assets/badge-version.svg">
  <img alt="41 个 MCP 工具" src="assets/badge-tools.svg">
  <img alt="Node.js 22+" src="assets/badge-node.svg">
  <a href="LICENSE"><img alt="MIT 许可证" src="assets/badge-license.svg"></a>
</p>

[English](README.md) · [简体中文](README.zh-CN.md)

**AEffectMCP 是面向 Adobe After Effects 的本地 MCP 服务。** 它可以在真实 AE 里执行 JSX，通过 CEP 或自有 AEX 插件调用已经注册的方法，并返回宿主回执。可以用它检查工程、验证修改、诊断插件，或比较真正渲染出来的画面。

## 能做什么

| 工作 | 工具入口 |
| --- | --- |
| 检查工程 | `ae_project_graph`、`ae_comp_details`、`ae_footage_audit`、`ae_render_queue_details`。查看工程依赖、合成和图层、缺失素材及渲染设置。 |
| 调试动画和表达式 | `ae_property_tree`、`ae_keyframe_details`、`ae_sample_property`。查属性路径、关键帧、缓动，以及表达式生效前后的值。 |
| 修改当前工程 | `ae_edit_properties`、`ae_apply_effect`、`ae_set_markers`。按工程路径和对象 ID 定位，写入后读取实际属性验证。 |
| 联调 CEP、JSX 和 AEX | `ae_cep_bridge_status`、`ae_cep_call_host`、`ae_native_call`。自有插件可以扩展参考适配器，加入项目需要的原生方法。 |
| 验证效果与渲染 | `ae_aex_inspect`、`ae_create_effect_fixture`、`ae_render_start`、`ae_compare_render_frames`。检查安装的二进制，渲染对照组和测试组，并比较解码后的像素。 |
| 处理启动阻塞 | `ae_recover_startup` 可自动处理 Windows 上已显示的修复窗口，并检查上一条命令。 |

完整说明见 [工具与传输](references/mcp-control.md)、[AE 结构化调用](references/deep-host.md)和 [CEP、JSX、AEX 联调](references/integration.md)。

## 已经弹出崩溃修复窗口

Windows 上，`ae_recover_startup` 会确认 AE 进程和窗口，对「继续」点一次，再按原运行 ID 回查上一条命令。拿到成功或失败的回执后才放行下一条。状态仍未知时，命令锁会保留。排查时可用 `ae_host_lock_status` 查看被阻塞的运行。

## 快速开始

需要已安装的 After Effects 和 Node.js 22 或更新版本。MCP 服务没有 npm 运行依赖。

```sh
git clone https://github.com/Misaoys/AEffectMCP.git
cd AEffectMCP
node scripts/ae-mcp.mjs --call ae_discover
```

把 [Codex MCP 配置](README.md#connect-to-codex)中的脚本和 AE 路径换成实际路径，重新连接后确认客户端列出 41 个工具。支持本地 stdio 的其他 MCP 客户端也可使用 `node scripts/ae-mcp.mjs --stdio`。

如需 `$ae-mcp` 技能，将仓库克隆到 Codex skills 目录并命名为 `ae-mcp`。MCP 服务通过上面的配置连接。检查当前工程可从 `ae_inspect_host` 开始。Windows 上的临时测试可用 `ae_test_session_create` 建立测试会话，再选择隔离启动。

## 真实 AE 验收

- 在 Windows AE 25.6.4 中验证了工程检查、时间轴读写和错误表达式回滚。
- 从已安装的 CEP 面板调用了真实 JSX 和 Windows x64 AEGP 参考插件。
- 在简体中文崩溃修复窗口里自动点了「继续」，取回了原命令的回执。并发命令被拦截，随后新命令通过回读验证。真实 CEP 的超时回调也按原运行取回。
- 高斯模糊测试分别渲染了三帧 TIFF。效果与对照组有像素差异，同一测试工程中开启和关闭多帧渲染后的对应帧逐像素一致。

CLI 启动和弹窗处理适用于 Windows。CEP 需要真实面板和已开放的本地调试端点。8 位 PNG、TIFF 像素比较需要 Python 和 Pillow。macOS 尚未做真实宿主验收。[验证证据说明](references/evidence-ladder.md)记录了各类检查能证明什么。

## 开发

```sh
npm test
```

Windows 诊断采集器用 `npm run test:collector` 测试。CI 运行模拟用例。真实宿主和原生效果的验证应使用临时 AEP，并记录宿主版本、运行 ID 和断言或像素结果。[构建可选 AEGP 插件](references/integration.md#add-a-project-owned-native-operation)需要 Adobe SDK。

## 许可证

[MIT](LICENSE)。Adobe 软件和 SDK 另行分发。
