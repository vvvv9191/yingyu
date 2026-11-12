# 智能批改助手

Vue 3 + Vite + Element Plus 前端，Node.js 原生 HTTP 服务端，DeepSeek 官方 API 批改与 Node 22+ 内置 SQLite 学习记录。

## 本地启动

1. 安装 Node.js 22.5 或更高版本。
2. 安装依赖：

   ```bash
   npm install
   ```

3. 配置 DeepSeek：

   ```bash
   copy .env.example .env   # Windows PowerShell 可用：Copy-Item .env.example .env
   ```

   在 `.env` 中填写 `DEEPSEEK_API_KEY`。默认模型是需求中指定的 `deepseek-flash`，如账号暂未开放该模型，可通过 `DEEPSEEK_MODEL` 替换为账号可用模型。

4. 启动前后端：

   ```bash
   npm run dev
   ```

   浏览器打开 <http://localhost:5173>。开发服务会把 `/api` 请求代理到 Node 服务的 3001 端口。

生产构建与启动：

```bash
npm run build
npm start
```

然后访问 <http://localhost:3001>。

## 数据与接口

- SQLite 文件会自动创建在 `data/learning.sqlite`，刷新页面不会丢失记录。
- `POST /api/ocr`：图片手写识别，返回可编辑英文文本。
- 翻译中文原题和作文题目/写作要求也支持上传图片，识别后会回填到对应输入框。
- `POST /api/grade`：翻译/作文批改，返回结构化 JSON，并自动写入学习记录。
- `GET /api/records`、`GET /api/records/:id`、`DELETE /api/records/:id`：记录查询与删除。
- `GET /api/health`：检查 API Key 是否已配置。

未配置 API Key 时，界面仍可打开和浏览，但识别/批改会返回明确的配置提示，不会伪造 AI 结果。

## Vercel 部署

项目已包含 `vercel.json` 和 `api/index.js`，可直接用 Vercel 导入 GitHub 仓库：

- Build Command：`npm run build`
- Output Directory：`dist`
- Runtime：Node.js 22
- 必须在 Vercel 的 Project Settings → Environment Variables 中配置 `DEEPSEEK_API_KEY`，不要把真实 Key 写入代码或 Git。
- `AI_RATE_LIMIT` 默认每个客户端每分钟 5 次，`API_RATE_LIMIT` 默认每分钟 60 次，可按需调整。

本地 SQLite 继续写入 `data/learning.sqlite`。Vercel Serverless Function 的可写目录只有临时 `/tmp`，因此未配置外部数据库时，线上学习记录只保证在函数实例存活期间可用；若需要跨实例、长期持久化，请再接入 Vercel Postgres、Neon 或 Turso 等数据库，并设置对应连接环境变量。
