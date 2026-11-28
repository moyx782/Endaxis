# Endfield Timeline Editor - 《明日方舟：终末地》排轴工具

**Endaxis** 是一个基于 Web 专为《明日方舟：终末地》设计的可视化时间轴编辑工具。

开发与架构说明见 [开发文档](docs/README.md)。

> ⚠️ **注意**：本项目是一个粉丝自制工具，目前处于开发阶段。

## 在线体验

**项目已部署，点击下方链接即可直接使用：**

**<https://www.end-axis.com/>**

## 目前所能实现的效果

![项目预览](assets/preview.png)

## 核心功能

- **高精度排轴**：基于 CSS Grid 的时间网格，支持精确到 `1帧` 的动作块拖拽与对齐。
- **拖放交互**：支持从技能库放置技能，以及轨道内移动和调整。
- **连携可视化**：通过 SVG 动态绘制贝塞尔曲线，实时显示技能之间的连携与依赖关系。
- **多角色管理**：支持切换轨道干员、编辑配装与技能；模拟报告无法执行或不合法的输入。

## 技术栈

本项目使用现代前端技术栈构建：

- **框架**: [Vue 3](https://vuejs.org/) (Composition API)
- **构建工具**: [Vite](https://vitejs.dev/)
- **状态管理**: [Pinia](https://pinia.vuejs.org/)
- **UI 组件库**: [Element Plus](https://element-plus.org/)
- **国际化**: [vue-i18n](https://vue-i18n.intlify.dev/)
- **拖拽库**: [Vue.Draggable](https://github.com/SortableJS/vue.draggable.next)
- **样式**: CSS Grid + CSS Variables

## 语言与主题

界面与游戏内容按需加载语言资源，主题只影响显示。开发规则见 [编辑器说明](docs/architecture/editor.md)。

## 本地开发

如果你想在本地运行或参与开发：

### 环境要求

- Node.js（22.12 或更高版本）
- pnpm（版本由 packageManager 指定，依赖版本以仓库锁文件为准）

### 安装依赖

```bash
corepack enable pnpm
pnpm install --frozen-lockfile
```

### 启动开发服务器

```bash
pnpm run dev
```

启动后使用终端实际显示的地址，端口可能因本机占用而变化。
验证命令和数据生成说明见 [开发指南](docs/development/README.md)。

## 用 AI 试排时间轴

本地 MCP 服务让 AI 读取排轴、查找干员技能、调整释放帧，并用网页编辑器的战斗模拟器比较候选方案。可以从一支新队伍开始，也可以把网页导出的项目 JSON 放进排轴目录，沿用自己的配装、敌人和战斗设置。

安装本地开发依赖后，在项目根目录运行下面的命令，把服务接入 Codex。最后一个参数指定保存排轴的目录。

```bash
codex mcp add endaxis -- "$(command -v node)" "$PWD/tools/mcp/server.mjs" "$HOME/Documents/Endaxis"
```

打开加载了该服务的会话，例如说「佩丽卡连续放两次战技，先试间隔 1 帧，再试间隔 30 帧。告诉我哪版有中断提示，把可行版另存为 JSON」。把生成的 JSON 拖进本地编辑器即可继续编辑。

| MCP 工具           | 用途                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `operator_catalog` | 列出干员，或按中文名、slug 查技能组和分段。传入项目文件可查询自定义干员。                  |
| `read_timeline`    | 列出目录中的 JSON，或读取指定项目的各方案、配装、技能块与战斗设置。                        |
| `trial_timeline`   | 从队伍或原轴试跑。支持新增技能、移动组首或独立技能、移除技能，以及用新文件名保存候选方案。 |

试排使用每秒 30 帧，轨道从 0 编号。新队伍采用编辑器默认养成、空配装和零初始终结技能量。伤害和 DPS 使用编辑器「分析」面板的统计口径。判断操作可行性时要同时查看技能可用性、执行和连携窗口诊断，因为模拟器也会记录强制释放产生的伤害。
