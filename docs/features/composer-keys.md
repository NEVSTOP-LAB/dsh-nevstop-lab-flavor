# 编写器键位

默认：开

Enter、Ctrl（macOS 上为 Cmd）+ Enter、Shift + Enter、Alt + Enter 四行分别可选：

| 选项 | 效果 |
|---|---|
| 换行 | 在草稿里换行，不发送 |
| 排队发送 | 发送这条消息；Agent 正在运行时排进队列 |
| 插话发送 | 发送这条消息；Agent 正在运行时插进当前回合 |

默认：Enter 换行、Ctrl + Enter 排队发送、Shift + Enter 换行、Alt + Enter 插话发送。

输入框为空时，占位提示会在官方文案后追加当前键位（如 `Enter 换行 · Ctrl+Enter 排队 · Shift+Enter 换行 · Alt+Enter 插话`），改完设置立即更新。以下情况保持 DSH 原生行为：

- `/` 与 `@` 菜单打开时，Enter 仍然是选择菜单项；
- 输入法组词过程中的回车；
- Ctrl + Shift + Enter 等组合；
- 输入框为空且 Agent 正在运行时，Ctrl + Enter 仍是「插话发送全部排队消息」。

占位提示只改写占位区已有文本节点的 `nodeValue`，不删除或替换宿主的 DOM 节点：0.2.x 的占位区是单个文本节点，0.3.x 及之后版本的占位区由 `conversation.input.placeholder` 插槽链承载并带 `span[data-slot]` 包裹。覆盖 `element.textContent` 会移除宿主节点，触发 React `removeChild` 异常并使 `conversation.composer.bar` 崩溃，输入区整块消失。

## 发送按钮

输入框右下角的发送/停止按钮高 28 px、圆角取 `--dsw-radius-md`（12 px），与同排的模型选择器、余额圆环同高，配色沿用 DSH 原样。

发送状态下，按钮内部在箭头图标右侧显示当前配置的发送键（默认 `Ctrl+Enter`，macOS 为 `Cmd+Enter`）：取「排队发送」键，没有时取「插话发送」键。停止状态下显示 `ESC ESC`——内置的停止快捷键要求连按两次 ESC（第一次只记录，第二次才真正取消）；发送中转圈时不显示。按钮宽度随文字变化，高度与右边界保持固定；窗口宽度 ≤767 px（手机布局）时只显示图标。圆形外观、发送键与 `ESC ESC` 提示都跟随「编写器键位」开关，关闭后恢复 DSH 原生按钮。
