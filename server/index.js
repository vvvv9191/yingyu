import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchEssayKnowledge, searchEssaySources, addEssayKnowledge } from './anythingllm.js'
import { essayWriterMessages, normalizeWrittenEssay } from './essay-writer.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT_DIR = path.resolve(__dirname, '..')

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env')
  if (!fs.existsSync(envPath)) return
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    if (index < 0) continue
    const key = trimmed.slice(0, index).trim()
    const value = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, '')
    if (key && process.env[key] === undefined) process.env[key] = value
  }
}

loadDotEnv()

const PORT = Number(process.env.PORT || 3001)
const API_KEY = process.env.DEEPSEEK_API_KEY || ''
const API_BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '')
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash'
const AUTO_TRANSLATE_PROMPT = `你是一名大学英语六级翻译专家，请将用户提供的中文段落翻译成符合大学英语六级考试要求的英文。

翻译要求：
1. 词汇简单：优先使用最常见、最基础、容易理解和记忆的英语单词，避免高级词汇、生僻词和复杂表达。
2. 语法简单：优先使用简单句、常见时态和基础语法结构。只有在确有必要时才使用从句、非谓语等结构，不刻意追求句式多样性。
3. 准确地道：确保语法、时态、词语搭配正确，符合英语的表达习惯和逻辑，避免中式英语及生硬的逐字翻译。
4. 忠实原文：准确传达原文的全部信息，不随意增删内容或改变原意。
5. 自然流畅：句子之间逻辑清晰、衔接自然，避免为了使用简单词汇而产生不自然的表达。
6. 文化表达：遇到四字成语、古语等文化负载词时，优先采用简单、准确、自然的意译方式。

核心原则：在保证语法完全正确、意思准确、表达自然的前提下，始终选择最简单的词汇和语法。能用简单表达就不用复杂表达，不刻意使用高级词汇或复杂句式。

先简要分析翻译难点，再给出完整的英文参考译文。英文译文保留原文的自然段顺序和边界，段落之间用空行分隔。`
const IS_VERCEL = process.env.VERCEL === '1' || process.env.VERCEL === 'true'
// Vercel functions can only write to /tmp. The local development database
// remains in data/; production can override this with DATABASE_DIR when using
// a mounted/external volume.
const DATA_DIR = process.env.DATABASE_DIR || (IS_VERCEL ? '/tmp/smart-grading-assistant' : path.join(ROOT_DIR, 'data'))
const DB_PATH = path.join(DATA_DIR, 'learning.sqlite')
const DIST_DIR = path.join(ROOT_DIR, 'dist')

// Basic per-instance protection for public deployments. AI routes use a
// stricter bucket because each request can incur provider charges. This is an
// in-memory limiter, so a durable edge limiter can be added later if needed.
const RATE_LIMIT_WINDOW_MS = Math.max(10_000, Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000))
const API_RATE_LIMIT = Math.max(1, Number(process.env.API_RATE_LIMIT || 60))
const AI_RATE_LIMIT = Math.max(1, Number(process.env.AI_RATE_LIMIT || 5))
const rateLimitBuckets = new Map()

fs.mkdirSync(DATA_DIR, { recursive: true })
const db = new DatabaseSync(DB_PATH)
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL DEFAULT 'legacy',
    type TEXT NOT NULL CHECK (type IN ('translation', 'essay')),
    title TEXT NOT NULL DEFAULT '',
    original_text TEXT NOT NULL,
    recognized_text TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT '',
    result_json TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_records_type ON records(type);
  CREATE INDEX IF NOT EXISTS idx_records_created_at ON records(created_at);
`)

// Existing local databases were created before anonymous user isolation was
// added. Add the column in place so records survive an upgrade.
const recordColumns = db.prepare('PRAGMA table_info(records)').all()
if (!recordColumns.some((column) => column.name === 'owner_id')) {
  db.exec("ALTER TABLE records ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'legacy'")
}
db.exec('CREATE INDEX IF NOT EXISTS idx_records_owner ON records(owner_id)')

class AppError extends Error {
  constructor(status, message, details = undefined) {
    super(message)
    this.status = status
    this.details = details
  }
}

function extractModelContent(payload) {
  const message = payload?.choices?.[0]?.message
  const candidates = [
    message?.content,
    payload?.output_text,
    payload?.text,
    payload?.choices?.[0]?.text,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate
    if (Array.isArray(candidate)) {
      const joined = candidate.map((part) => {
        if (typeof part === 'string') return part
        return part?.text || part?.content || ''
      }).join('')
      if (joined.trim()) return joined
    }
    if (candidate && typeof candidate === 'object') return candidate
  }
  // A few reasoning-capable responses put the structured answer in the
  // reasoning field when the final content is empty. Only use it when it
  // looks like JSON; never expose free-form reasoning as the answer.
  const reasoning = message?.reasoning_content
  if (typeof reasoning === 'string' && /[\[{]/.test(reasoning)) return reasoning
  return ''
}

function repairJsonControlCharacters(text) {
  let output = ''
  let insideString = false
  let escaped = false
  for (const character of String(text)) {
    if (insideString) {
      if (escaped) {
        output += character
        escaped = false
        continue
      }
      if (character === '\\') {
        output += character
        escaped = true
        continue
      }
      if (character === '"') {
        output += character
        insideString = false
        continue
      }
      if (character === '\n') {
        output += '\\n'
        continue
      }
      if (character === '\r') {
        output += '\\r'
        continue
      }
      if (character === '\t') {
        output += '\\t'
        continue
      }
      output += character
      continue
    }
    output += character
    if (character === '"') insideString = true
  }
  return output
}

function parseJsonPayload(value) {
  if (value && typeof value === 'object') return value
  if (!value) throw new AppError(502, 'AI 返回为空，请稍后重试。')

  let cleaned = String(value).trim()
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  if (fenced) cleaned = fenced[1].trim()
  cleaned = cleaned.replace(/^<think>[\s\S]*?<\/think>/i, '').trim()

  const candidates = [cleaned]
  const firstObject = cleaned.indexOf('{')
  const firstArray = cleaned.indexOf('[')
  const first = [firstObject, firstArray].filter((index) => index >= 0).sort((a, b) => a - b)[0]
  const lastObject = cleaned.lastIndexOf('}')
  const lastArray = cleaned.lastIndexOf(']')
  const last = Math.max(lastObject, lastArray)
  if (first !== undefined && last > first) candidates.push(cleaned.slice(first, last + 1))

  for (const candidate of candidates) {
    for (const attempt of [candidate, repairJsonControlCharacters(candidate)]) {
      try {
        const parsed = JSON.parse(attempt)
        if (typeof parsed === 'string') {
          try { return JSON.parse(parsed) } catch { return parsed }
        }
        return parsed
      } catch {
        // Try the next repair/candidate before reporting a provider error.
      }
    }
  }
  throw new AppError(502, 'AI 返回的内容不是有效 JSON，请重试。', { raw: cleaned.slice(0, 800) })
}

async function callDeepSeek(messages, { temperature = 0.2, maxTokens = 5000 } = {}) {
  if (!API_KEY) {
    throw new AppError(503, '服务端尚未配置 DEEPSEEK_API_KEY，请复制 .env.example 为 .env 并填写 API Key。')
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 90_000)
  try {
    const request = async (withJsonMode, tokenLimit = maxTokens) => {
      const body = {
        model: MODEL,
        messages,
        temperature,
        max_tokens: tokenLimit,
      }
      if (withJsonMode) body.response_format = { type: 'json_object' }
      const response = await fetch(`${API_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      const rawText = await response.text()
      let payload
      try {
        payload = JSON.parse(rawText)
      } catch {
        payload = { raw: rawText }
      }
      return { response, payload }
    }

    let { response, payload } = await request(true)
    const providerMessage = payload?.error?.message || ''
    // Some account/model combinations do not expose JSON mode. The prompt still
    // enforces the schema, so retry once without response_format in that case.
    if (!response.ok && (response.status === 400 || response.status === 422) && /response.?format|json.?mode/i.test(providerMessage)) {
      ({ response, payload } = await request(false))
    }
    let finishReason = payload?.choices?.[0]?.finish_reason || null
    if (response.ok && finishReason === 'length' && maxTokens < 12000) {
      const retryLimit = Math.min(12000, Math.max(maxTokens * 2, 8000))
      ({ response, payload } = await request(true, retryLimit))
      const retryMessage = payload?.error?.message || ''
      if (!response.ok && (response.status === 400 || response.status === 422) && /response.?format|json.?mode/i.test(retryMessage)) {
        ({ response, payload } = await request(false, retryLimit))
      }
      finishReason = payload?.choices?.[0]?.finish_reason || null
    }
    if (!response.ok) {
      const message = payload?.error?.message || `DeepSeek API 请求失败（${response.status}）`
      throw new AppError(502, message, { status: response.status, provider: payload })
    }
    const content = extractModelContent(payload)
    if (!content) {
      throw new AppError(502, 'DeepSeek 返回了空内容，请缩短图片内容或稍后重试。', {
        finishReason,
        messageKeys: payload?.choices?.[0]?.message ? Object.keys(payload.choices[0].message) : [],
      })
    }
    return parseJsonPayload(content)
  } catch (error) {
    if (error?.name === 'AbortError') throw new AppError(504, 'AI 请求超时，请稍后重试。')
    if (error instanceof AppError) throw error
    throw new AppError(502, `连接 DeepSeek 失败：${error.message}`)
  } finally {
    clearTimeout(timeout)
  }
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeAutoTranslation(raw, originalText) {
  const analysisValue = raw?.analysis ?? raw?.difficulties ?? raw?.keyPoints ?? raw?.points ?? []
  const analysis = Array.isArray(analysisValue)
    ? analysisValue
      .map((item) => normalizeText(typeof item === 'string' ? item : item?.text ?? item?.point ?? item?.reason))
      .filter(Boolean)
    : String(analysisValue || '')
      .split(/\r?\n|[；;]/)
      .map((item) => item.replace(/^[-•·\d.、\s]+/, '').trim())
      .filter(Boolean)
  const translation = normalizeText(raw?.translation ?? raw?.referenceTranslation ?? raw?.english ?? raw?.translatedText ?? raw?.content)
  return {
    kind: 'auto-translation',
    originalText,
    analysis,
    translation,
    score: 0,
    maxScore: 0,
  }
}

function normalizeChanges(changes) {
  if (!Array.isArray(changes)) return []
  return changes.map((change) => ({
    from: normalizeText(change?.from ?? change?.original ?? change?.old),
    to: normalizeText(change?.to ?? change?.corrected ?? change?.new),
    reason: normalizeText(change?.reason ?? change?.explanation),
  })).filter((change) => change.from || change.to || change.reason)
}

function normalizeGrade(raw, type) {
  const sourceItems = raw?.items || raw?.sentences || raw?.paragraphs || raw?.segments || []
  const items = (Array.isArray(sourceItems) ? sourceItems : []).map((item, index) => {
    const original = normalizeText(item?.original ?? item?.source ?? item?.originalText)
    const corrected = normalizeText(item?.corrected ?? item?.revised ?? item?.target ?? item?.correctedText) || original
    const changes = normalizeChanges(item?.changes ?? item?.modifications)
    return {
      id: item?.id || `${type}-${index + 1}`,
      label: normalizeText(item?.label) || (type === 'translation' ? `第${index + 1}句` : `第${index + 1}段`),
      original,
      corrected,
      changes,
      explanation: normalizeText(item?.explanation ?? item?.reason ?? item?.comment) || '这部分表达清晰，保留原句。',
    }
  }).filter((item) => item.original || item.corrected)

  const scoreValue = Number(raw?.score ?? raw?.rating ?? 0)
  const score = Math.max(0, Math.min(15, Number.isFinite(scoreValue) ? Math.round(scoreValue) : 0))
  return {
    type,
    score,
    maxScore: 15,
    overall: normalizeText(raw?.overall ?? raw?.evaluation ?? raw?.summary) || '整体表达基本清晰，建议结合修改说明继续练习。',
    strengths: Array.isArray(raw?.strengths) ? raw.strengths.map(normalizeText).filter(Boolean) : [],
    suggestions: Array.isArray(raw?.suggestions ?? raw?.improvements)
      ? (raw.suggestions ?? raw.improvements).map(normalizeText).filter(Boolean)
      : [],
    items,
    limitation: normalizeText(raw?.limitation),
  }
}

function ocrMessages(imageData, type, purpose = 'content') {
  if (purpose === 'auto') {
    return [
      {
        role: 'system',
        content: '你是严谨的中文文字识别助手。只做 OCR，不翻译、不改写。请保留图片中的中文原文、标点、换行和段落结构。只输出 JSON。',
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '请识别图片中的完整中文段落，按原样输出 {"text":"识别出的完整中文"}。无法辨认的字符用 [无法辨认] 标记。' },
          { type: 'image_url', image_url: { url: imageData } },
        ],
      },
    ]
  }
  if (purpose === 'prompt') {
    const task = type === 'essay' ? '作文题目或写作要求（可能是中文或英文）' : '中文翻译原题'
    return [
      {
        role: 'system',
        content: '你是严谨的题目文字识别助手。只做 OCR，不批改、不回答题目。请保留图片中的原文、语言、标点、换行和编号。输出 JSON。',
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: `请识别图片中的${task}，按原样输出 {"text":"识别出的完整题目或写作要求"}。无法辨认的字符用 [无法辨认] 标记。` },
          { type: 'image_url', image_url: { url: imageData } },
        ],
      },
    ]
  }

  const task = type === 'essay' ? '大学英语六级作文手写或打印英文' : '大学英语六级翻译英文译文'
  return [
    {
      role: 'system',
      content: '你是严谨的英文文字识别助手。只做 OCR，不批改、不翻译。必须保留原文大小写、标点、分段和拼写（即便看起来有错误）。输出 JSON。',
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: `请识别图片中的${task}，输出 {"text":"识别出的完整英文"}。无法辨认的字符用 [无法辨认] 标记。` },
        { type: 'image_url', image_url: { url: imageData } },
      ],
    },
  ]
}

function autoTranslateMessages(text) {
  return [
    {
      role: 'system',
      content: `${AUTO_TRANSLATE_PROMPT}\n\n请严格只输出 JSON，不要 Markdown 代码块，格式如下：{"analysis":["中文翻译难点分析"],"translation":"完整英文参考译文"}`,
    },
    {
      role: 'user',
      content: `请处理以下中文段落：\n\n${text}`,
    },
  ]
}

function gradeMessages({ type, text, prompt, mode }) {
  const isTranslation = type === 'translation'
  const itemName = isTranslation ? '句子' : '段落'
  const modeText = isTranslation
    ? '翻译批改：修改幅度尽量小，保留原句表达方式。'
    : mode === 'advanced'
      ? '作文进阶润色：在纠错基础上优化词汇、句式、衔接和自然度。'
      : '作文基础纠错：只改语法、拼写、词汇搭配等必要问题，尽量保留原文。'
  return [
    {
      role: 'system',
      content: `你是大学英语六级（CET-6）批改教师。${modeText} ${isTranslation ? '依据六级翻译评分标准' : '依据六级作文评分标准'}给出 15 分制参考评分。评分是 AI 参考分，不是官方成绩。请严格只输出 JSON，不要 Markdown。`,
    },
    {
      role: 'user',
      content: `请批改以下内容。${isTranslation ? `中文原题（可能为空）：${prompt || '未提供中文原题'}` : `作文题目或写作要求：${prompt || '未提供写作要求'}`}

英文原文：
${text}

返回下面结构的 JSON：
{
  "score": 0到15的整数,
  "overall": "中文整体评价",
  "strengths": ["中文优点"],
  "suggestions": ["中文改进建议"],
  "limitation": "当缺少中文原题或作文要求时，说明评分局限；否则为空字符串",
  "items": [
    {
      "label": "第1${itemName}",
      "original": "原${itemName}（必须与输入原文逐字一致）",
      "corrected": "修改后${itemName}",
      "changes": [{"from":"原文被替换片段","to":"修改后片段","reason":"中文原因"}],
      "explanation": "中文修改说明；没有修改也要说明原因"
    }
  ]
}

要求：按${itemName}拆分，original 必须覆盖全部原文且顺序不变；corrected 与 original 一一对应；未修改的文字保持不变；changes 只列出实际改动位置。`,
    },
  ]
}

function mapRecord(row) {
  if (!row) return null
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    originalText: row.original_text,
    recognizedText: row.recognized_text,
    prompt: row.prompt,
    mode: row.mode,
    result: JSON.parse(row.result_json),
    score: row.score,
    createdAt: row.created_at,
  }
}

function normalizeOwnerId(value) {
  const normalized = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '')
    .slice(0, 128)
  return normalized || 'legacy'
}

function getOwnerId(request) {
  return normalizeOwnerId(request.headers?.['x-user-id'])
}

let legacyRecordsClaimed = false
function claimLegacyRecords(ownerId) {
  if (!ownerId || ownerId === 'legacy' || legacyRecordsClaimed) return
  const hasLegacy = db.prepare("SELECT 1 AS found FROM records WHERE owner_id = 'legacy' LIMIT 1").get()
  if (!hasLegacy) {
    legacyRecordsClaimed = true
    return
  }
  const hasOwnerRecords = db.prepare('SELECT 1 AS found FROM records WHERE owner_id = ? LIMIT 1').get(ownerId)
  if (!hasOwnerRecords) {
    db.prepare("UPDATE records SET owner_id = ? WHERE owner_id = 'legacy'").run(ownerId)
  }
  legacyRecordsClaimed = true
}

function saveRecord({ ownerId, recordId, type, title, originalText, recognizedText, prompt, mode, result }) {
  const createdAt = new Date().toISOString()
  const score = Number.isFinite(Number(result?.score)) ? Math.round(Number(result.score)) : 0
  const normalizedRecordId = Number(recordId)
  if (Number.isInteger(normalizedRecordId) && normalizedRecordId > 0) {
    const existing = db.prepare('SELECT id FROM records WHERE id = ? AND owner_id = ?').get(normalizedRecordId, ownerId)
    if (existing) {
      db.prepare(`
        UPDATE records
        SET type = ?, title = ?, original_text = ?, recognized_text = ?, prompt = ?, mode = ?, result_json = ?, score = ?, created_at = ?
        WHERE id = ? AND owner_id = ?
      `).run(
        type,
        title || (type === 'translation' ? '翻译练习' : '作文练习'),
        originalText,
        recognizedText || '',
        prompt || '',
        mode || '',
        JSON.stringify(result),
        score,
        createdAt,
        normalizedRecordId,
        ownerId,
      )
      return mapRecord(db.prepare('SELECT * FROM records WHERE id = ? AND owner_id = ?').get(normalizedRecordId, ownerId))
    }
  }
  const statement = db.prepare(`
    INSERT INTO records (owner_id, type, title, original_text, recognized_text, prompt, mode, result_json, score, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const outcome = statement.run(
    ownerId,
    type,
    title || (type === 'translation' ? '翻译练习' : '作文练习'),
    originalText,
    recognizedText || '',
    prompt || '',
    mode || '',
    JSON.stringify(result),
    score,
    createdAt,
  )
  return mapRecord(db.prepare('SELECT * FROM records WHERE id = ? AND owner_id = ?').get(Number(outcome.lastInsertRowid), ownerId))
}

function buildRecordQuery(searchParams, ownerId) {
  const where = ['owner_id = ?']
  const params = [ownerId]
  const type = searchParams.get('type')
  const keyword = searchParams.get('keyword')
  const from = searchParams.get('from')
  const to = searchParams.get('to')
  if (type === 'translation' || type === 'essay') {
    where.push('type = ?')
    params.push(type)
  }
  if (keyword) {
    where.push('(title LIKE ? OR original_text LIKE ? OR prompt LIKE ?)')
    const value = `%${keyword}%`
    params.push(value, value, value)
  }
  if (from) {
    where.push('created_at >= ?')
    params.push(from)
  }
  if (to) {
    where.push('created_at <= ?')
    params.push(to)
  }
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params }
}

function listRecords(searchParams, ownerId) {
  const { where, params } = buildRecordQuery(searchParams, ownerId)
  const page = Math.max(1, Number(searchParams.get('page') || 1))
  const pageSize = Math.min(100, Math.max(1, Number(searchParams.get('pageSize') || 10)))
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM records ${where}`).get(...params).count)
  const rows = db.prepare(`SELECT * FROM records ${where} ORDER BY datetime(created_at) DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, (page - 1) * pageSize)
  const stats = {
    total: Number(db.prepare('SELECT COUNT(*) AS count FROM records WHERE owner_id = ?').get(ownerId).count),
    translation: Number(db.prepare("SELECT COUNT(*) AS count FROM records WHERE owner_id = ? AND type = 'translation'").get(ownerId).count),
    essay: Number(db.prepare("SELECT COUNT(*) AS count FROM records WHERE owner_id = ? AND type = 'essay'").get(ownerId).count),
    average: Number(db.prepare("SELECT COALESCE(AVG(CASE WHEN mode NOT IN ('auto', 'generate') THEN score END), 0) AS average FROM records WHERE owner_id = ?").get(ownerId).average),
  }
  return { items: rows.map(mapRecord), total, page, pageSize, stats }
}

async function readBody(request, limit = 30 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new AppError(413, '请求内容过大，请压缩图片后重试。')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new AppError(400, '请求数据格式不正确。')
  }
}

function getClientAddress(request) {
  const forwarded = request.headers?.['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim()
  return request.socket?.remoteAddress || 'unknown'
}

function rateLimitForPath(pathname) {
  if (pathname === '/api/ocr' || pathname === '/api/translate' || pathname === '/api/grade' || pathname === '/api/essay/generate') {
    return { name: 'ai', limit: AI_RATE_LIMIT }
  }
  if (pathname.startsWith('/api/')) return { name: 'api', limit: API_RATE_LIMIT }
  return null
}

function consumeRateLimit(request, pathname) {
  const policy = rateLimitForPath(pathname)
  if (!policy || request.method === 'OPTIONS') return null

  const key = `${policy.name}:${getClientAddress(request)}`
  const now = Date.now()
  let bucket = rateLimitBuckets.get(key)
  if (!bucket || now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) {
    bucket = { startedAt: now, count: 0 }
  }
  bucket.count += 1
  rateLimitBuckets.set(key, bucket)

  // Keep the map bounded in long-lived local processes and warm functions.
  if (rateLimitBuckets.size > 2000) {
    for (const [bucketKey, value] of rateLimitBuckets) {
      if (now - value.startedAt >= RATE_LIMIT_WINDOW_MS) rateLimitBuckets.delete(bucketKey)
    }
  }

  const remaining = Math.max(0, policy.limit - bucket.count)
  const retryAfter = Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - bucket.startedAt)) / 1000))
  return {
    allowed: bucket.count <= policy.limit,
    limit: policy.limit,
    remaining,
    retryAfter,
  }
}

function setRateLimitHeaders(response, rateState) {
  if (!rateState || typeof response.setHeader !== 'function') return
  response.setHeader('X-RateLimit-Limit', String(rateState.limit))
  response.setHeader('X-RateLimit-Remaining', String(rateState.remaining))
  if (!rateState.allowed) response.setHeader('Retry-After', String(rateState.retryAfter))
}

function sendJson(response, status, data) {
  const payload = JSON.stringify(data)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  })
  response.end(payload)
}

function sendError(response, error) {
  const status = error instanceof AppError ? error.status : 500
  sendJson(response, status, {
    error: error instanceof Error ? error.message : '服务器内部错误',
    details: error instanceof AppError ? error.details : undefined,
  })
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

function serveStatic(request, response, pathname) {
  if (!fs.existsSync(DIST_DIR)) return false
  let relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  let filePath = path.resolve(DIST_DIR, relative)
  if (!filePath.startsWith(path.resolve(DIST_DIR))) return false
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) filePath = path.join(DIST_DIR, 'index.html')
  if (!fs.existsSync(filePath)) return false
  const extension = path.extname(filePath).toLowerCase()
  response.writeHead(200, {
    'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
    'Cache-Control': extension === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
  if (request.method !== 'HEAD') response.end(fs.readFileSync(filePath))
  else response.end()
  return true
}

async function handleApi(request, response, url, ownerId) {
  const { pathname, searchParams } = url
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-User-Id',
    })
    response.end()
    return true
  }
  if (!pathname.startsWith('/api/')) return false

  if (request.method === 'GET' && pathname === '/api/health') {
    sendJson(response, 200, {
      ok: true,
      configured: Boolean(API_KEY),
      model: MODEL,
      database: DB_PATH,
      persistence: IS_VERCEL && !process.env.DATABASE_DIR ? 'ephemeral-vercel-tmp' : 'sqlite-file',
      userIsolation: true,
    })
    return true
  }
  if (request.method === 'POST' && pathname === '/api/ocr') {
    const body = await readBody(request)
    const imageData = normalizeText(body.imageData)
    if (!imageData.startsWith('data:image/')) throw new AppError(400, '请先选择一张图片。')
    const type = body.type === 'essay' ? 'essay' : 'translation'
    const purpose = body.purpose === 'prompt' ? 'prompt' : body.purpose === 'auto' ? 'auto' : 'content'
    const raw = await callDeepSeek(ocrMessages(imageData, type, purpose), { temperature: 0.1, maxTokens: 6000 })
    sendJson(response, 200, { text: normalizeText(raw?.text ?? raw?.recognizedText ?? raw?.content), raw })
    return true
  }
  if (request.method === 'POST' && pathname === '/api/translate') {
    const body = await readBody(request)
    const text = normalizeText(body.text)
    if (!text) throw new AppError(400, '请输入或识别出需要自动翻译的中文内容。')
    const raw = await callDeepSeek(autoTranslateMessages(text), { temperature: 0.25, maxTokens: 4500 })
    const result = normalizeAutoTranslation(raw, text)
    if (!result.translation) throw new AppError(502, 'AI 未返回可用的英文参考译文，请重试。')
    const record = saveRecord({
      ownerId,
      recordId: body.recordId,
      type: 'translation',
      title: normalizeText(body.title) || text.split(/\r?\n/)[0].slice(0, 36),
      originalText: text,
      recognizedText: normalizeText(body.recognizedText) || text,
      prompt: AUTO_TRANSLATE_PROMPT,
      mode: 'auto',
      result,
    })
    sendJson(response, 200, { result, record })
    return true
  }
  if (request.method === 'POST' && pathname === '/api/essay/generate') {
    const body = await readBody(request)
    const prompt = normalizeText(body.prompt)
    if (!prompt) throw new AppError(400, '请输入作文题目或写作要求。')
    if (prompt.length > 3000) throw new AppError(400, '作文题目和要求请控制在3000字符以内。')
    const knowledge = await searchEssaySources(prompt)
    const raw = await callDeepSeek(essayWriterMessages(prompt, knowledge), { temperature: 0.45, maxTokens: 6000 })
    const result = normalizeWrittenEssay(raw, prompt, knowledge)
    if (!result.essay) throw new AppError(502, 'AI 未返回完整作文，请重试。')
    const record = saveRecord({
      ownerId, recordId: body.recordId, type: 'essay', title: prompt.split(/\r?\n/)[0].slice(0, 60),
      originalText: prompt, prompt, mode: 'generate', result,
    })
    sendJson(response, 200, { result, record })
    return true
  }
  if (request.method === 'POST' && pathname === '/api/grade') {
    const body = await readBody(request)
    const type = body.type === 'essay' ? 'essay' : 'translation'
    const text = normalizeText(body.text)
    if (!text) throw new AppError(400, '请输入或识别出需要批改的英文内容。')
    const prompt = normalizeText(body.prompt)
    const mode = type === 'essay' && body.mode === 'advanced' ? 'advanced' : type === 'essay' ? 'basic' : ''
    const knowledge = type === 'essay' && mode === 'advanced' ? await searchEssayKnowledge(text) : ''
    const messages = addEssayKnowledge(gradeMessages({ type, text, prompt, mode }), knowledge)
    const raw = await callDeepSeek(messages, { temperature: mode === 'advanced' ? 0.35 : 0.15, maxTokens: 7000 })
    const result = normalizeGrade(raw, type)
    if (!prompt) {
      result.limitation = type === 'translation'
        ? '未提供中文翻译原题，当前评分主要依据英文表达、语法与连贯性，无法完整判断译意对应程度。'
        : '未提供作文题目或写作要求，当前评分主要依据语言质量与篇章结构，任务完成度判断会有局限。'
    }
    const record = saveRecord({
      ownerId,
      recordId: body.recordId,
      type,
      title: normalizeText(body.title),
      originalText: text,
      recognizedText: normalizeText(body.recognizedText),
      prompt,
      mode,
      result,
    })
    sendJson(response, 200, { result, record })
    return true
  }
  if (request.method === 'GET' && pathname === '/api/records') {
    claimLegacyRecords(ownerId)
    sendJson(response, 200, listRecords(searchParams, ownerId))
    return true
  }
  const idMatch = pathname.match(/^\/api\/records\/(\d+)$/)
  if (idMatch && request.method === 'GET') {
    const row = db.prepare('SELECT * FROM records WHERE id = ? AND owner_id = ?').get(Number(idMatch[1]), ownerId)
    if (!row) throw new AppError(404, '找不到这条学习记录。')
    sendJson(response, 200, { record: mapRecord(row) })
    return true
  }
  if (idMatch && request.method === 'DELETE') {
    const outcome = db.prepare('DELETE FROM records WHERE id = ? AND owner_id = ?').run(Number(idMatch[1]), ownerId)
    if (!outcome.changes) throw new AppError(404, '找不到这条学习记录。')
    sendJson(response, 200, { ok: true })
    return true
  }
  if (request.method === 'DELETE' && pathname === '/api/records') {
    db.prepare('DELETE FROM records WHERE owner_id = ?').run(ownerId)
    sendJson(response, 200, { ok: true })
    return true
  }
  throw new AppError(404, '接口不存在。')
}

export async function requestHandler(request, response) {
  try {
    const originalUrl = request.headers?.['x-vercel-original-url'] || request.headers?.['x-forwarded-uri'] || request.url
    const url = new URL(originalUrl, `http://${request.headers.host || 'localhost'}`)
    if (url.pathname.startsWith('/api/')) {
      const rateState = consumeRateLimit(request, url.pathname)
      setRateLimitHeaders(response, rateState)
      if (rateState && !rateState.allowed) {
        sendJson(response, 429, { error: '请求过于频繁，请稍后再试。', retryAfter: rateState.retryAfter })
        return
      }
      await handleApi(request, response, url, getOwnerId(request))
      return
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (serveStatic(request, response, url.pathname)) return
    }
    sendJson(response, 404, { error: 'Not found' })
  } catch (error) {
    console.error('[server]', error)
    if (!response.headersSent) sendError(response, error)
    else response.end()
  }
}

export default requestHandler

// Local development keeps the existing standalone Node server. Vercel imports
// the exported handler from api/index.js instead of opening a listening port.
if (!IS_VERCEL) {
  const server = http.createServer(requestHandler)

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`智能批改助手 API running at http://localhost:${PORT}`)
    console.log(`DeepSeek model: ${MODEL} | API key configured: ${Boolean(API_KEY)}`)
  })

  process.on('SIGINT', () => {
    try { db.close() } finally { process.exit(0) }
  })

  process.on('SIGTERM', () => {
    try { db.close() } finally { process.exit(0) }
  })
}
