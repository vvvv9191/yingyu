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
- 翻译、作文和自动翻译的草稿、当前结果、展开的修改说明及当前页面会保存在浏览器 `localStorage`；上传图片过大时会只保留识别文字和结果，避免超过浏览器存储配额。
- 完成批改/自动翻译才会写入学习记录；再次提交同一份草稿会更新原记录，不会重复创建。记录通过浏览器匿名 ID 隔离，不同浏览器用户不会互相看到记录。
- `POST /api/ocr`：图片手写识别，返回可编辑英文文本。
- 翻译中文原题和作文题目/写作要求也支持上传图片，识别后会回填到对应输入框。
- `POST /api/translate`：自动翻译中文内容，返回翻译难点分析和六级高分档英文参考译文，并自动保存为“自动翻译”学习记录。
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

本地 SQLite 继续写入 `data/learning.sqlite`。正式部署时请把 `DATABASE_DIR` 指向持久化磁盘；Vercel Serverless Function 默认只有临时 `/tmp`，因此当前项目会在健康检查中标记 `ephemeral-vercel-tmp`。若使用 Vercel，需将记录表迁移到 Vercel Postgres、Neon、Turso 等外部持久化数据库后再配置适配器，不能把 `/tmp` 当作长期数据库。

## 本地 AnythingLLM 知识库

仅作文「进阶润色」会在后端按作文内容检索知识库，再将相关片段与原文交给现有 DeepSeek API。基础纠错、翻译及前端逐段对照、红绿高亮、修改解释、JSON 结构保持现有行为。

在现有 `.env` 中添加以下服务端配置（不要覆盖已有 DeepSeek 配置）：

```dotenv
ANYTHINGLLM_URL=http://localhost:3001
ANYTHINGLLM_API_KEY=你的本地AnythingLLM密钥
ANYTHINGLLM_WORKSPACE_SLUG=六级作文知识库的实际slug
```

- URL 填服务根地址，不包含 `/api/v1`；slug 是工作区 URL 中的标识，不是显示名称。兼容已有 `ANYTHINGLLM_WORKSPACE`，优先使用非空的 `ANYTHINGLLM_WORKSPACE_SLUG`。
- 请先在 AnythingLLM 中将六级资料嵌入对应工作区。网站后端 `PORT` 必须与 AnythingLLM 端口不同；例如 AnythingLLM 使用 3001 时，可使用网站已有的其他端口配置。
- 后端调用 `POST /api/v1/workspace/{slug}/vector-search`，使用 Bearer 鉴权，参数为 `query`（作文前 12000 字符）、`topN: 4`、`scoreThreshold: 0.25`。最多注入 4 个去重片段，每片段最多 2000 字符。
- 检索超时为 5 秒。未配置、连接失败、鉴权失败、返回异常或无匹配片段均回退到原有 DeepSeek 润色；日志不输出密钥或知识库响应。回退仍需要 DeepSeek 正常可用。
- 提示词要求保留原意，借鉴表达、句型和技巧，不照搬范文；知识库片段只作为参考资料，不可覆盖任务或 JSON 输出要求。
- `.env` 已被 Git 忽略；不要使用 `VITE_` 前缀暴露这些配置。修改配置后重启本地后端。本次接入不需要修改或发布线上部署。

回归测试：`node --test tests/anythingllm.test.js`。测试使用模拟上游服务与独立临时数据库，不调用付费 API，也不改动现有学习记录。

## 题目写作与知识库技巧

导航中的「题目写作」接受中英文题目及写作要求，默认生成150—200词的六级英文参考作文；可在题目中指定字数、立场或题型。结果包含完整作文、AI中文写作思路、知识库技巧原文、作文中的应用原句与AI应用解析，并支持复制作文、刷新恢复及学习记录回看。

- `POST /api/essay/generate`：请求 `{ "prompt": "作文题目及要求", "recordId": null }`，返回 `{ result, record }`。题目必填且最多3000字符；该接口使用现有AI限流。
- 使用同一套服务端 AnythingLLM 环境变量，根据题目检索最多4个片段（每条最多2000字符），交给现有 DeepSeek。既有进阶润色继续使用原接口和JSON结构。
- `result.sources` 是后端实际检索到的片段，编号为 K1–K4；`techniques` 中的原文引用与作文应用句分别经过逐字匹配核验。不能核验的技巧不会展示。中文技巧归纳和应用解释仍为AI解析，供学习参考。
- 未配置、检索不可用或无匹配资料时，继续生成普通AI参考作文，显示明确提示，知识库技巧为空；不伪造知识库来源。检索成功但未获得有效技巧引用时，同样显示提示，并可展开查看实际检索片段。
- 生成结果以作文类型、`generate`模式保存，无评分，不计入批改平均分。重试同一个已完成题目会更新其记录。
- 本地知识库仍需本地后端访问。Vercel 无法访问用户电脑的 localhost；线上需另行配置其可访问的 AnythingLLM 服务。

全部回归测试：`node --test tests/*.test.js`。

题目写作也支持直接上传 JPG / PNG / WEBP 题目图片（最大12MB），上传后自动复用 `/api/ocr` 的作文题目识别功能。识别结果可编辑；核对指定开头句、字数要求后，再点击「生成作文与技巧」。识别失败会明确提示，可重试或手动输入，不会把图片内容假装成识别成功。图片只用于识别，学习记录保存题目文字与生成结果。提示词要求指定开头句逐字保留在正文首句。
