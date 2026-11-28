# dsh-nevstop-lab-flavor 开发约定

## 版本号

按改动性质决定升哪一位，一次提交只动一位：

- 不新增功能、且只做小范围修补（修复、文案、行为微调）：只升最后一位补丁号；
- 新增功能，或改动范围大（重构、跨功能调整、行为不兼容）：升中间一位并把补丁号归零；
- 主版本号由人工确定，不自行改动。

「新增功能」以 README 功能表为准：表里新增一行算次版本号；同一功能内的分项开关、行为增强与新增工具按补丁号处理。

版本号写在 `package.json` 的 `version`，提交标题末尾带同一个号。

合并到 `main` 的同时打同名 tag（`v<version>`）并推送，不等发版窗口：带版本号的合并都要有对应 tag。

- GitHub Release 不是默认动作：只有用户明确要求发 Release 时才建，标签用同一个 `v<version>`；
- 没被要求时不建 Release，PR 与回复里也不要预告 Release；
- 纯文档、约定或注释类改动不动 `version`，也不打新 tag：这类提交标题不带版本号。

Release 标题写成 `v<version> <描述>`：

- 描述一句话说清这版改了什么，不写因果与背景；
- 整条标题不超过 30 个字符（含版本号），其余细节点进 Release 正文。

## README 头图

README 顶部的 `assets/hero.png` 是一张模拟 DSH 界面的说明图，由单文件 `assets/hero/source.html` 渲染：画布 1600 × 1000，内联样式与 UI 图标，功能图标引用 `assets/icons/`。

必须更新：

- 功能新增、删除或改名；
- 任何功能的默认开关值变化；
- 设置页卡片的结构或文案变化（图标、标题、说明、齿轮、总开关、提示语）；
- 头图的图例、标注、spotlight 指向或文字变化；
- 模拟界面与真实 DSH 的布局出现明显偏差。

不必更新：

- 齿轮抽屉内的分项配置增删：头图不展开抽屉，卡片文案与总开关不变（判定表见 `docs/hero.md`）；
- 纯内部修复（选择器、时序、错误处理），界面外观与文案不变；
- 依赖升级、版本号、CI 与构建配置调整；
- 不影响界面文案与布局的重构。

更新方式：

1. 改 `assets/hero/source.html`；
2. 运行 `npm run hero` 生成 `assets/hero.png`（3200 × 2000，2x）；
3. 目视检查 PNG：无空白错位、无调试文字、标注与设置页文案一致。

> [!NOTE]
> 头图与 README 功能表、设置页是同一套说法；改其中一处时核对另外两处。

## README 结构

README 只保留功能一览表与必要信息；每个功能的细节写在 `docs/features/<名称>.md`，表格里的功能名链接到对应文件；设置页的交互说明写在 `docs/settings.md`。

## 图标三处一致

图标以 `assets/icons/` 下的 SVG 为唯一源文件，另有头图与界面两处使用：

- `assets/icons/`：唯一源文件，改图标先改这里；
- `assets/hero/source.html`：用 `<img src="../icons/<名称>.svg">` 相对路径引用同一批 SVG；
- `lib/client.js`：内联同一份 path 数据（不读 SVG 文件）。

三处由 `scripts/icons/verify.mjs` 校验一致，随 `npm run check` 运行。颜色在 SVG 内写死 `#5686FE`，不要改成 `currentColor`：README 在 GitHub 亮/暗主题下都要看得见。

## 更多

头图分层、重新生成命令、更新判定表与新增功能时的改动清单见 `docs/hero.md`。
