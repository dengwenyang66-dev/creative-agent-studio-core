# Creative Agent Studio Core

多智能体影视创作工作台的核心模块：用结构化协议把剧本、资产、审核与交付串成一条可追溯的流水线，让多个 AI 智能体在同一套规则下协作产出影视内容。

The core engine of a multi-agent film & video production workbench. It connects scripts, assets, review gates and delivery through structured protocols, so multiple AI agents can collaborate on creative production under one consistent, traceable workflow.

## 功能 / Features

- **工作流协议 (Workflow Protocol)** — `src/workflow/protocol.mjs` 定义任务流转、状态与交付规则，是整个工作台的中枢。
- **结构化 Schema** — `schemas/` 下三份 JSON Schema 分别约束任务输入（`wp01-task-input`）、产物信封（`wp01-artifact-envelope`）与交付内容（`wp01-delivery-content`），用 AJV 做运行时校验，保证智能体之间传的数据格式统一。
- **审核门禁 (Review Gates)** — `src/workbench/review-gates.mjs`、`a09-review.mjs`、`d08-validation.mjs` 与 `approval-resolution.mjs` 实现多级审核与审批决议，内容未经审核不进入下一环节。
- **模型路由与适配 (Model Routing & Adapters)** — `model-routing.mjs`、`model-adapters.mjs` 按任务类型把请求分发到不同模型；`vision-adapter.mjs` 与 `codex-cli-vision-adapter.mjs` 提供视觉理解适配。
- **资产与设计关联 (Asset–Design Link)** — `asset-design-link.mjs` 把生成资产与设计稿对应起来，方便追溯来源。
- **本地存储 (Storage)** — `src/storage/` 基于 SQLite 保存工作台状态与产物索引，数据不出本机。

## 环境要求 / Requirements

- Node.js >= 24
- 依赖：`ajv`、`ajv-formats`

## 快速开始 / Getting Started

```bash
git clone https://github.com/dengwenyang66-dev/creative-agent-studio-core.git
cd creative-agent-studio-core
npm install
```

核心模块以 ES Module 形式组织（.mjs），可直接被上层工作台应用 import 使用。

## 目录结构 / Project Structure

creative-agent-studio-core/
├── schemas/                 # JSON Schema：任务输入 / 产物信封 / 交付内容
├── src/
│   ├── workflow/            # 工作流协议
│   ├── workbench/           # 审核门禁、模型路由、视觉适配、资产关联
│   └── storage/             # SQLite 本地存储
└── package.json

## 状态 / Status

早期开发中，接口可能调整。欢迎提 Issue 讨论。

Early development; APIs may change. Issues and discussion are welcome.

## 许可证 / License

MIT
