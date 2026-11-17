<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import EssayWriter from './EssayWriter.vue'
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  CaretRight,
  Check,
  Clock,
  Close,
  Delete,
  Document,
  DocumentCopy,
  EditPen,
  InfoFilled,
  MagicStick,
  Picture,
  Refresh,
  Search,
  StarFilled,
  TrendCharts,
  UploadFilled,
  User,
  View,
  WarningFilled,
  ZoomIn,
} from '@element-plus/icons-vue'

const activeView = ref('translation')
const fileInput = ref(null)
const promptFileInput = ref(null)
const autoFileInput = ref(null)
const previewVisible = ref(false)
const previewUrl = ref('')
const isRecognizing = ref(false)
const isPromptRecognizing = ref(false)
const isAutoRecognizing = ref(false)
const isAutoTranslating = ref(false)
const isGrading = ref(false)
const isEssayGenerating = ref(false)
const isWriterRecognizing = ref(false)
const writerOcrError = ref('')
const isRecordsLoading = ref(false)
const openExplanations = ref(new Set())
const loadedRecordId = ref(null)
const completedRecordIds = reactive({ translation: null, essay: null, autoTranslate: null, essayWriter: null })
const completedSignatures = reactive({ translation: '', essay: '', autoTranslate: '', essayWriter: '' })

const LOCAL_STATE_KEY = 'smart-grading-assistant:state:v2'
const LOCAL_USER_KEY = 'smart-grading-assistant:user-id:v1'
const MAX_PERSISTED_IMAGE_LENGTH = 900_000
let clientUserId = ''
let localStateHydrated = false
let persistTimer = null

const drafts = reactive({
  essayWriter: { prompt: '', imageData: '', imageName: '' },
  translation: {
    inputMode: 'upload',
    text: '',
    recognizedText: '',
    prompt: '',
    promptImagePreview: '',
    promptImageData: '',
    promptImageName: '',
    imagePreview: '',
    imageData: '',
    imageName: '',
  },
  essay: {
    inputMode: 'upload',
    text: '',
    recognizedText: '',
    prompt: '',
    promptImagePreview: '',
    promptImageData: '',
    promptImageName: '',
    imagePreview: '',
    imageData: '',
    imageName: '',
    mode: 'basic',
  },
  autoTranslate: {
    inputMode: 'text',
    text: '',
    recognizedText: '',
    imagePreview: '',
    imageData: '',
    imageName: '',
  },
})

const results = reactive({
  essayWriter: null,
  translation: null,
  essay: null,
  autoTranslate: null,
})

const recordItems = ref([])
const recordTotal = ref(0)
const recordPage = ref(1)
const recordPageSize = ref(10)
const recordKeyword = ref('')
const recordTypeFilter = ref('all')
const recordDateFilter = ref('all')
const recordStats = ref({ total: 0, translation: 0, essay: 0, average: 0 })

const activeKind = computed(() => (activeView.value === 'essay' ? 'essay' : 'translation'))
const activeDraft = computed(() => drafts[activeKind.value])
const activeResult = computed(() => results[activeKind.value])
const autoDraft = computed(() => drafts.autoTranslate)
const autoResult = computed(() => results.autoTranslate)
const isAutoTranslate = computed(() => activeView.value === 'auto-translate')
const isEssay = computed(() => activeKind.value === 'essay')
const pageTitle = computed(() => (isEssay.value ? '作文批改' : '翻译批改'))
const pageDescription = computed(() => (
  isEssay.value
    ? '逐段对照 · 基础纠错与进阶润色 · 评分反馈'
    : '逐句对照 · 尽量保留原句 · 精细修改与评分反馈'
))
const scoreLabel = computed(() => (isEssay.value ? '作文评分' : '翻译评分'))
const recordPages = computed(() => Math.max(1, Math.ceil(recordTotal.value / recordPageSize.value)))

function getClientUserId() {
  if (clientUserId) return clientUserId
  try {
    clientUserId = localStorage.getItem(LOCAL_USER_KEY) || ''
    if (!clientUserId) {
      clientUserId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `user_${crypto.randomUUID()}`
        : `user_${Date.now()}_${Math.random().toString(36).slice(2)}`
      localStorage.setItem(LOCAL_USER_KEY, clientUserId)
    }
  } catch {
    clientUserId = `user_${Date.now()}_${Math.random().toString(36).slice(2)}`
  }
  return clientUserId
}

function apiFetch(input, init = {}) {
  const headers = new Headers(init.headers || {})
  headers.set('X-User-Id', getClientUserId())
  return fetch(input, { ...init, headers })
}

function completionSignature(kind) {
  const draft = kind === 'autoTranslate' ? drafts.autoTranslate : drafts[kind]
  return JSON.stringify({
    text: draft.text?.trim() || '',
    recognizedText: draft.recognizedText?.trim() || '',
    prompt: draft.prompt?.trim() || '',
    mode: kind === 'essayWriter' ? 'generate' : kind === 'essay' ? draft.mode : kind === 'autoTranslate' ? 'auto' : '',
  })
}

function reusableRecordId(kind) {
  return completedSignatures[kind] && completedSignatures[kind] === completionSignature(kind)
    ? completedRecordIds[kind]
    : null
}

function rememberCompletion(kind, recordId) {
  completedRecordIds[kind] = recordId || null
  completedSignatures[kind] = recordId ? completionSignature(kind) : ''
}

function clearCompletion(kind) {
  completedRecordIds[kind] = null
  completedSignatures[kind] = ''
}

function draftForStorage(draft) {
  const copy = { ...draft }
  for (const key of ['imageData', 'imagePreview', 'promptImageData', 'promptImagePreview']) {
    if (typeof copy[key] === 'string' && copy[key].length > MAX_PERSISTED_IMAGE_LENGTH) copy[key] = ''
  }
  if (!copy.imageData) copy.imagePreview = ''
  if (!copy.promptImageData) copy.promptImagePreview = ''
  return copy
}

function copyResultForStorage(result) {
  if (!result) return null
  try {
    return JSON.parse(JSON.stringify(result))
  } catch {
    return null
  }
}

function buildLocalState(includeImages = true) {
  const savedDrafts = Object.fromEntries(Object.entries(drafts).map(([kind, draft]) => {
    const copy = draftForStorage(draft)
    if (!includeImages) {
      copy.imageData = ''
      copy.imagePreview = ''
      copy.promptImageData = ''
      copy.promptImagePreview = ''
    }
    return [kind, copy]
  }))
  return {
    version: 2,
    activeView: activeView.value,
    drafts: savedDrafts,
    results: Object.fromEntries(Object.entries(results).map(([kind, result]) => [kind, copyResultForStorage(result)])),
    openExplanations: Array.from(openExplanations.value),
    loadedRecordId: loadedRecordId.value,
    completedRecordIds: { ...completedRecordIds },
    completedSignatures: { ...completedSignatures },
    recordFilters: {
      keyword: recordKeyword.value,
      type: recordTypeFilter.value,
      date: recordDateFilter.value,
      page: recordPage.value,
      pageSize: recordPageSize.value,
    },
  }
}

function persistLocalState() {
  if (!localStateHydrated || typeof localStorage === 'undefined') return
  const fullState = buildLocalState(true)
  try {
    localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(fullState))
  } catch {
    // Large image data URLs can exceed browser quotas. Keep text/results even
    // when a photo itself cannot be cached locally.
    try {
      localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(buildLocalState(false)))
    } catch {
      // Persistence is best-effort; the server-side completed record remains.
    }
  }
}

function queuePersistLocalState() {
  if (!localStateHydrated) return
  clearTimeout(persistTimer)
  persistTimer = setTimeout(persistLocalState, 120)
}

function restoreLocalState() {
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(LOCAL_STATE_KEY)
    if (!raw) return
    const saved = JSON.parse(raw)
    if (!saved || typeof saved !== 'object') return
    if (saved.activeView === 'translation' || saved.activeView === 'essay' || saved.activeView === 'auto-translate' || saved.activeView === 'records' || saved.activeView === 'essay-writer') {
      activeView.value = saved.activeView
    }
    for (const kind of Object.keys(drafts)) {
      if (saved.drafts?.[kind] && typeof saved.drafts[kind] === 'object') Object.assign(drafts[kind], saved.drafts[kind])
      if (Object.prototype.hasOwnProperty.call(saved.results || {}, kind)) results[kind] = saved.results[kind] || null
      if (Object.prototype.hasOwnProperty.call(saved.completedRecordIds || {}, kind)) completedRecordIds[kind] = saved.completedRecordIds[kind] || null
      if (Object.prototype.hasOwnProperty.call(saved.completedSignatures || {}, kind)) completedSignatures[kind] = saved.completedSignatures[kind] || ''
    }
    if (Array.isArray(saved.openExplanations)) openExplanations.value = new Set(saved.openExplanations)
    loadedRecordId.value = saved.loadedRecordId || null
    if (saved.recordFilters) {
      recordKeyword.value = typeof saved.recordFilters.keyword === 'string' ? saved.recordFilters.keyword : ''
      if (['all', 'translation', 'essay'].includes(saved.recordFilters.type)) recordTypeFilter.value = saved.recordFilters.type
      if (['all', '7', '30', '90'].includes(String(saved.recordFilters.date))) recordDateFilter.value = String(saved.recordFilters.date)
      recordPage.value = Math.max(1, Number(saved.recordFilters.page) || 1)
      recordPageSize.value = [10, 20, 50].includes(Number(saved.recordFilters.pageSize)) ? Number(saved.recordFilters.pageSize) : 10
    }
  } catch {
    try { localStorage.removeItem(LOCAL_STATE_KEY) } catch { /* ignore invalid local state */ }
  }
}

function setView(view) {
  activeView.value = view
  if (view === 'records') loadRecords()
}

function switchInputMode(mode) {
  const draft = activeDraft.value
  draft.inputMode = mode
  if (mode === 'text' && !draft.imageData) draft.recognizedText = ''
}

function triggerFile() {
  fileInput.value?.click()
}

function triggerPromptFile() {
  promptFileInput.value?.click()
}

function triggerAutoFile() {
  autoFileInput.value?.click()
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

async function handleFileChange(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    ElMessage.warning('请选择 JPG、PNG 或 WEBP 图片。')
    return
  }
  if (file.size > 12 * 1024 * 1024) {
    ElMessage.warning('图片建议不超过 12MB，请先压缩后上传。')
    return
  }
  try {
    const dataUrl = await readFileAsDataUrl(file)
    activeDraft.value.imageData = dataUrl
    activeDraft.value.imagePreview = dataUrl
    activeDraft.value.imageName = file.name
    activeDraft.value.text = ''
    activeDraft.value.recognizedText = ''
    previewUrl.value = dataUrl
    ElMessage.success('图片已加载，可以识别手写内容。')
  } catch {
    ElMessage.error('图片读取失败，请重试。')
  }
}

async function handlePromptFileChange(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    ElMessage.warning('请选择 JPG、PNG 或 WEBP 图片。')
    return
  }
  if (file.size > 12 * 1024 * 1024) {
    ElMessage.warning('图片建议不超过 12MB，请先压缩后上传。')
    return
  }
  try {
    const dataUrl = await readFileAsDataUrl(file)
    activeDraft.value.promptImageData = dataUrl
    activeDraft.value.promptImagePreview = dataUrl
    activeDraft.value.promptImageName = file.name
    previewUrl.value = dataUrl
    ElMessage.success('题目照片已加载，可识别为可编辑文字。')
  } catch {
    ElMessage.error('题目照片读取失败，请重试。')
  }
}

async function handleAutoFileChange(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    ElMessage.warning('请选择 JPG、PNG 或 WEBP 图片。')
    return
  }
  if (file.size > 12 * 1024 * 1024) {
    ElMessage.warning('图片建议不超过 12MB，请先压缩后上传。')
    return
  }
  try {
    const dataUrl = await readFileAsDataUrl(file)
    autoDraft.value.imageData = dataUrl
    autoDraft.value.imagePreview = dataUrl
    autoDraft.value.imageName = file.name
    autoDraft.value.text = ''
    autoDraft.value.recognizedText = ''
    previewUrl.value = dataUrl
    ElMessage.success('中文图片已加载，可以开始识别。')
  } catch {
    ElMessage.error('图片读取失败，请重试。')
  }
}

function clearImage() {
  activeDraft.value.imageData = ''
  activeDraft.value.imagePreview = ''
  activeDraft.value.imageName = ''
  previewUrl.value = ''
}

function clearPromptImage() {
  activeDraft.value.promptImageData = ''
  activeDraft.value.promptImagePreview = ''
  activeDraft.value.promptImageName = ''
  previewUrl.value = ''
}

async function recognizeImage() {
  const draft = activeDraft.value
  if (!draft.imageData) {
    ElMessage.info('请先上传一张图片。')
    return ''
  }
  isRecognizing.value = true
  try {
    const response = await apiFetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: draft.imageData, type: activeKind.value }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '识别失败')
    draft.text = payload.text || ''
    draft.recognizedText = draft.text
    if (!draft.text) throw new Error('没有识别出可编辑的英文文字')
    ElMessage.success('识别完成，请检查并编辑识别结果。')
    return draft.text
  } catch (error) {
    ElMessage.error(error.message || '识别失败，请稍后重试。')
    return ''
  } finally {
    isRecognizing.value = false
  }
}

async function recognizePromptImage() {
  const draft = activeDraft.value
  if (!draft.promptImageData) {
    ElMessage.info('请先上传题目或写作要求照片。')
    return ''
  }
  isPromptRecognizing.value = true
  try {
    const response = await apiFetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: draft.promptImageData, type: activeKind.value, purpose: 'prompt' }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '题目识别失败')
    draft.prompt = payload.text || ''
    if (!draft.prompt) throw new Error('没有识别出题目或写作要求')
    ElMessage.success('题目/写作要求识别完成，请检查后再批改。')
    return draft.prompt
  } catch (error) {
    ElMessage.error(error.message || '题目识别失败，请稍后重试。')
    return ''
  } finally {
    isPromptRecognizing.value = false
  }
}

function clearAutoImage() {
  autoDraft.value.imageData = ''
  autoDraft.value.imagePreview = ''
  autoDraft.value.imageName = ''
  previewUrl.value = ''
}

async function recognizeAutoImage() {
  if (!autoDraft.value.imageData) {
    ElMessage.info('请先上传一张中文图片。')
    return ''
  }
  isAutoRecognizing.value = true
  try {
    const response = await apiFetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: autoDraft.value.imageData, type: 'translation', purpose: 'auto' }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '中文识别失败')
    autoDraft.value.text = payload.text || ''
    autoDraft.value.recognizedText = autoDraft.value.text
    if (!autoDraft.value.text) throw new Error('没有识别出可编辑的中文文字')
    ElMessage.success('中文识别完成，请检查并编辑内容。')
    return autoDraft.value.text
  } catch (error) {
    ElMessage.error(error.message || '中文识别失败，请稍后重试。')
    return ''
  } finally {
    isAutoRecognizing.value = false
  }
}

async function generateAutoTranslation() {
  if (!autoDraft.value.text.trim() && autoDraft.value.imageData) await recognizeAutoImage()
  if (!autoDraft.value.text.trim()) {
    ElMessage.warning('请先输入中文，或上传图片并完成识别。')
    return
  }
  isAutoTranslating.value = true
  try {
    const response = await apiFetch('/api/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: autoDraft.value.text.trim(),
        recognizedText: autoDraft.value.recognizedText.trim() || autoDraft.value.text.trim(),
        title: autoDraft.value.text.trim().split(/\r?\n/)[0].slice(0, 36),
        recordId: reusableRecordId('autoTranslate'),
      }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '自动翻译失败')
    results.autoTranslate = payload.result
    loadedRecordId.value = payload.record?.id || null
    rememberCompletion('autoTranslate', payload.record?.id)
    ElMessage.success('英文参考译文已生成，并保存到学习记录。')
    await nextTick()
    document.querySelector('.auto-result-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch (error) {
    ElMessage.error(error.message || '自动翻译失败，请稍后重试。')
  } finally {
    isAutoTranslating.value = false
  }
}

async function uploadWriterImage(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || isWriterRecognizing.value || isEssayGenerating.value) return
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    ElMessage.warning('请选择 JPG、PNG 或 WEBP 图片。')
    return
  }
  if (file.size > 12 * 1024 * 1024) {
    ElMessage.warning('题目图片不能超过12MB，请压缩后上传。')
    return
  }
  isWriterRecognizing.value = true
  writerOcrError.value = ''
  try {
    drafts.essayWriter.imageData = await readFileAsDataUrl(file)
    drafts.essayWriter.imageName = file.name
    drafts.essayWriter.prompt = ''
  } catch {
    writerOcrError.value = '图片读取失败，请重新上传。'
    return
  } finally {
    isWriterRecognizing.value = false
  }
  await recognizeWriterImage()
}

async function recognizeWriterImage() {
  if (!drafts.essayWriter.imageData || isWriterRecognizing.value || isEssayGenerating.value) return
  isWriterRecognizing.value = true
  writerOcrError.value = ''
  try {
    const response = await apiFetch('/api/ocr', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: drafts.essayWriter.imageData, type: 'essay', purpose: 'prompt' }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '图片识别失败')
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    if (!text) throw new Error('未识别到题目文字，请重拍或手动输入。')
    drafts.essayWriter.prompt = text
    if (text.length > 3000) {
      writerOcrError.value = '识别内容超过3000字符，请删去无关文字后生成作文。'
    } else {
      ElMessage.success('题目已识别，请核对开头句与字数要求后生成作文。')
    }
  } catch (error) {
    writerOcrError.value = `${error.message || '图片识别失败'} 可重新识别或手动输入题目。`
  } finally {
    isWriterRecognizing.value = false
  }
}

function removeWriterImage() {
  drafts.essayWriter.imageData = ''
  drafts.essayWriter.imageName = ''
  writerOcrError.value = ''
}

async function generateEssay() {
  const prompt = drafts.essayWriter.prompt.trim()
  if (!prompt || isEssayGenerating.value || isWriterRecognizing.value) return
  if (prompt.length > 3000) {
    ElMessage.warning('请将题目和要求缩减到3000字符以内。')
    return
  }
  const signature = completionSignature('essayWriter')
  isEssayGenerating.value = true
  try {
    const response = await apiFetch('/api/essay/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, recordId: reusableRecordId('essayWriter') }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '作文生成失败')
    results.essayWriter = payload.result
    completedRecordIds.essayWriter = payload.record?.id || null
    completedSignatures.essayWriter = payload.record?.id ? signature : ''
    loadedRecordId.value = payload.record?.id || null
    ElMessage.success('参考作文已生成，并保存到学习记录。')
    await nextTick()
    document.querySelector('.writer-result-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch (error) {
    ElMessage.error(error.message || '作文生成失败，请稍后重试。')
  } finally {
    isEssayGenerating.value = false
  }
}

async function copyText(text, successMessage = '已复制') {
  if (!text) {
    ElMessage.info('暂无可复制内容。')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(successMessage)
  } catch {
    ElMessage.error('复制失败，请手动选择文本复制。')
  }
}

function copyAutoTranslation() {
  copyText(autoResult.value?.translation || '', '英文参考译文已复制')
}

function copyAutoAnalysis() {
  const analysis = (autoResult.value?.analysis || []).filter(Boolean).join('\n')
  copyText(analysis, '翻译难点分析已复制')
}

function copyAutoAll() {
  if (!autoResult.value) return
  const analysis = (autoResult.value.analysis || []).map((item) => `- ${item}`).join('\n')
  copyText(`翻译难点分析\n${analysis}\n\n英文参考译文\n${autoResult.value.translation || ''}`, '翻译结果已复制')
}

async function beginGrading() {
  const draft = activeDraft.value
  if (!draft.text.trim() && draft.imageData) await recognizeImage()
  if (!draft.prompt.trim() && draft.promptImageData) await recognizePromptImage()
  if (!draft.text.trim()) {
    ElMessage.warning('请先输入文字，或上传图片并完成识别。')
    return
  }
  isGrading.value = true
  openExplanations.value = new Set()
  try {
    const response = await apiFetch('/api/grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: activeKind.value,
        text: draft.text.trim(),
        recognizedText: draft.recognizedText.trim() || draft.text.trim(),
        prompt: draft.prompt.trim(),
        mode: isEssay.value ? draft.mode : '',
        title: buildTitle(draft),
        recordId: reusableRecordId(activeKind.value),
      }),
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '批改失败')
    results[activeKind.value] = payload.result
    loadedRecordId.value = payload.record?.id || null
    rememberCompletion(activeKind.value, payload.record?.id)
    ElMessage.success('批改完成，已自动保存到学习记录。')
    await nextTick()
    document.querySelector('.result-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch (error) {
    ElMessage.error(error.message || '批改失败，请稍后重试。')
  } finally {
    isGrading.value = false
  }
}

function buildTitle(draft) {
  const prompt = draft.prompt.trim()
  if (prompt) return prompt.split(/\r?\n/)[0].slice(0, 36)
  const firstLine = draft.text.trim().split(/\r?\n/)[0]
  return firstLine.slice(0, 36) || (isEssay.value ? '作文练习' : '翻译练习')
}

function changeEssayMode(mode) {
  if (activeDraft.value.mode === mode) return
  activeDraft.value.mode = mode
  if (results.essay) {
    results.essay = null
    clearCompletion('essay')
    ElMessage.info('批改模式已切换，请点击“开始批改”生成新的结果。')
  }
}

function toggleExplanation(id) {
  const next = new Set(openExplanations.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openExplanations.value = next
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function tokenize(text) {
  return String(text ?? '').match(/\s+|[A-Za-z0-9_’'-]+|[^A-Za-z0-9\s]/g) || []
}

function diffTokens(original, corrected) {
  const a = tokenize(original)
  const b = tokenize(corrected)
  const table = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const operations = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      operations.push({ type: 'equal', value: a[i] })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      operations.push({ type: 'delete', value: a[i] })
      i += 1
    } else {
      operations.push({ type: 'insert', value: b[j] })
      j += 1
    }
  }
  while (i < a.length) operations.push({ type: 'delete', value: a[i++] })
  while (j < b.length) operations.push({ type: 'insert', value: b[j++] })
  return operations
}

function diffHtml(original, corrected, side) {
  if (original === corrected) return escapeHtml(original)
  return diffTokens(original, corrected).map((operation) => {
    const shouldMark = side === 'original' ? operation.type === 'delete' : operation.type === 'insert'
    if (side === 'original' && operation.type === 'insert') return ''
    if (side === 'corrected' && operation.type === 'delete') return ''
    const value = escapeHtml(operation.value)
    return shouldMark
      ? `<mark class="${side === 'original' ? 'diff-old' : 'diff-new'}">${value}</mark>`
      : value
  }).join('')
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hour12: false,
  }).format(date).replace(/\//g, '-')
}

function typeLabel(type, mode = '') {
  if (mode === 'generate') return '题目写作'
  if (mode === 'auto') return '自动翻译'
  return type === 'essay' ? '作文' : '翻译'
}

function modeLabel(record) {
  if (record.mode === 'generate') return '知识库参考写作'
  if (record.mode === 'auto') return '高分参考译文'
  if (record.type !== 'essay') return '—'
  return record.mode === 'advanced' ? '进阶润色' : '基础纠错'
}

function dateQuery() {
  if (recordDateFilter.value === 'all') return {}
  const days = Number(recordDateFilter.value)
  const from = new Date(Date.now() - days * 86_400_000)
  return { from: from.toISOString(), to: new Date().toISOString() }
}

async function loadRecords() {
  isRecordsLoading.value = true
  try {
    const params = new URLSearchParams({
      page: String(recordPage.value),
      pageSize: String(recordPageSize.value),
    })
    if (recordTypeFilter.value !== 'all') params.set('type', recordTypeFilter.value)
    if (recordKeyword.value.trim()) params.set('keyword', recordKeyword.value.trim())
    const dates = dateQuery()
    if (dates.from) params.set('from', dates.from)
    if (dates.to) params.set('to', dates.to)
    const response = await apiFetch(`/api/records?${params.toString()}`)
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '记录加载失败')
    recordItems.value = payload.items || []
    recordTotal.value = payload.total || 0
    recordStats.value = payload.stats || recordStats.value
  } catch (error) {
    ElMessage.error(error.message || '学习记录加载失败')
  } finally {
    isRecordsLoading.value = false
  }
}

function searchRecords() {
  recordPage.value = 1
  loadRecords()
}

function changeRecordFilter() {
  recordPage.value = 1
  loadRecords()
}

function goPage(page) {
  if (page < 1 || page > recordPages.value) return
  recordPage.value = page
  loadRecords()
}

function applyRecord(record) {
  if (record.mode === 'generate') {
    removeWriterImage()
    drafts.essayWriter.prompt = record.prompt || record.originalText || ''
    results.essayWriter = record.result
    loadedRecordId.value = record.id
    rememberCompletion('essayWriter', record.id)
    activeView.value = 'essay-writer'
    ElMessage.success('已恢复作文与写作技巧。')
    return
  }
  if (record.mode === 'auto') {
    const draft = drafts.autoTranslate
    draft.inputMode = 'text'
    draft.text = record.originalText || ''
    draft.recognizedText = record.recognizedText || record.originalText || ''
    draft.imagePreview = ''
    draft.imageData = ''
    draft.imageName = ''
    results.autoTranslate = record.result
    loadedRecordId.value = record.id
    rememberCompletion('autoTranslate', record.id)
    activeView.value = 'auto-translate'
    ElMessage.success('已恢复这次自动翻译内容。')
    return
  }
  const kind = record.type === 'essay' ? 'essay' : 'translation'
  const draft = drafts[kind]
  draft.inputMode = 'text'
  draft.text = record.originalText || ''
  draft.recognizedText = record.recognizedText || record.originalText || ''
  draft.prompt = record.prompt || ''
  draft.promptImagePreview = ''
  draft.promptImageData = ''
  draft.promptImageName = ''
  draft.imagePreview = ''
  draft.imageData = ''
  draft.imageName = ''
  if (kind === 'essay') draft.mode = record.mode || 'basic'
  results[kind] = record.result
  loadedRecordId.value = record.id
  rememberCompletion(kind, record.id)
  activeView.value = kind
  openExplanations.value = new Set()
  ElMessage.success('已恢复这次批改的完整内容。')
}

async function deleteRecord(record) {
  try {
    await ElMessageBox.confirm('删除后无法恢复，确定删除这条学习记录吗？', '删除记录', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    const response = await apiFetch(`/api/records/${record.id}`, { method: 'DELETE' })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '删除失败')
    ElMessage.success('记录已删除。')
    if (loadedRecordId.value === record.id) {
      const kind = record.mode === 'generate' ? 'essayWriter' : record.mode === 'auto' ? 'autoTranslate' : record.type === 'essay' ? 'essay' : 'translation'
      results[kind] = null
      clearCompletion(kind)
      loadedRecordId.value = null
    }
    if (recordItems.value.length === 1 && recordPage.value > 1) recordPage.value -= 1
    await loadRecords()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '删除失败')
  }
}

async function clearHistory() {
  if (!recordStats.value.total) {
    ElMessage.info('目前还没有可清空的记录。')
    return
  }
  try {
    await ElMessageBox.confirm('将清空全部学习记录，且无法恢复。确定继续吗？', '清空记录', {
      type: 'warning',
      confirmButtonText: '全部清空',
      cancelButtonText: '取消',
    })
    const response = await apiFetch('/api/records', { method: 'DELETE' })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '清空失败')
    recordPage.value = 1
    await loadRecords()
    loadedRecordId.value = null
    results.translation = null
    results.essay = null
    results.autoTranslate = null
    results.essayWriter = null
    clearCompletion('translation')
    clearCompletion('essay')
    clearCompletion('autoTranslate')
    clearCompletion('essayWriter')
    ElMessage.success('学习记录已清空。')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '清空失败')
  }
}

function openImagePreview() {
  previewUrl.value = activeDraft.value.imagePreview
  previewVisible.value = true
}

restoreLocalState()
localStateHydrated = true

watch(
  [activeView, drafts, results, openExplanations, loadedRecordId, completedRecordIds, completedSignatures, recordKeyword, recordTypeFilter, recordDateFilter, recordPage, recordPageSize],
  queuePersistLocalState,
  { deep: true },
)
watch([recordTypeFilter, recordDateFilter], changeRecordFilter)
onMounted(() => {
  getClientUserId()
  window.addEventListener('beforeunload', persistLocalState)
  loadRecords()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', persistLocalState)
  clearTimeout(persistTimer)
  persistLocalState()
})
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand" @click="setView('translation')">
        <div class="brand-mark"><el-icon><StarFilled /></el-icon></div>
        <span>智能批改助手</span>
      </div>
      <nav class="main-nav" aria-label="主导航">
        <button :class="['nav-item', { active: activeView === 'translation' }]" @click="setView('translation')">
          <el-icon><DocumentCopy /></el-icon><span>翻译</span>
        </button>
        <button :class="['nav-item', { active: activeView === 'essay' }]" @click="setView('essay')">
          <el-icon><EditPen /></el-icon><span>作文</span>
        </button>
        <button :class="['nav-item', { active: activeView === 'auto-translate' }]" @click="setView('auto-translate')">
          <el-icon><MagicStick /></el-icon><span>自动翻译</span>
        </button>
        <button :class="['nav-item', { active: activeView === 'essay-writer' }]" @click="setView('essay-writer')">
          <el-icon><EditPen /></el-icon><span>题目写作</span>
        </button>
      </nav>
      <div class="top-actions">
        <button :class="['history-link', { active: activeView === 'records' }]" @click="setView('records')">学习记录</button>
        <button class="avatar-button" aria-label="用户入口"><el-icon><User /></el-icon></button>
      </div>
    </header>

    <main class="page-wrap">
      <EssayWriter v-if="activeView === 'essay-writer'" v-model:prompt="drafts.essayWriter.prompt"
        :result="results.essayWriter" :busy="isEssayGenerating" :recognizing="isWriterRecognizing"
        :image-data="drafts.essayWriter.imageData" :image-name="drafts.essayWriter.imageName" :ocr-error="writerOcrError"
        @upload="uploadWriterImage" @recognize="recognizeWriterImage" @remove-image="removeWriterImage"
        @generate="generateEssay" @copy="copyText" />
      <template v-else-if="activeView === 'auto-translate'">
        <section class="page-hero auto-translate-hero">
          <div class="hero-heading">
            <div class="hero-icon"><el-icon><MagicStick /></el-icon></div>
            <div>
              <h1>自动翻译</h1>
              <p>输入中文内容，AI 自动生成高质量英文译文，并提供翻译难点分析</p>
            </div>
          </div>
        </section>

        <div class="workspace-grid auto-translate-grid">
          <aside class="input-panel panel-card auto-input-panel">
            <div class="section-heading"><span class="heading-accent"></span><h2>输入内容</h2></div>

            <div class="source-switch auto-source-switch">
              <button :class="{ selected: autoDraft.inputMode === 'text' }" @click="autoDraft.inputMode = 'text'">
                <el-icon><EditPen /></el-icon>直接输入中文
              </button>
              <button :class="{ selected: autoDraft.inputMode === 'upload' }" @click="autoDraft.inputMode = 'upload'">
                <el-icon><UploadFilled /></el-icon>上传图片识别
              </button>
            </div>

            <input ref="autoFileInput" class="hidden-input" type="file" accept="image/*" @change="handleAutoFileChange" />
            <div v-if="autoDraft.inputMode === 'upload'" class="upload-area auto-upload-area">
              <div v-if="!autoDraft.imagePreview" class="upload-empty" @click="triggerAutoFile">
                <el-icon><UploadFilled /></el-icon>
                <strong>点击上传中文照片</strong>
                <span>支持印刷体或手写 · JPG / PNG / WEBP</span>
              </div>
              <div v-else class="image-preview-wrap">
                <img :src="autoDraft.imagePreview" alt="待识别的中文图片" />
                <div class="image-overlay">
                  <button @click="previewUrl = autoDraft.imagePreview; previewVisible = true"><el-icon><ZoomIn /></el-icon>放大</button>
                  <button @click="triggerAutoFile"><el-icon><Refresh /></el-icon>重新上传</button>
                </div>
                <div class="image-file-name">{{ autoDraft.imageName }}</div>
              </div>
              <div v-if="autoDraft.imagePreview" class="recognize-row">
                <button class="outline-action" :disabled="isAutoRecognizing" @click="recognizeAutoImage">
                  <el-icon><MagicStick /></el-icon>{{ isAutoRecognizing ? '识别中…' : '识别中文文字' }}
                </button>
                <button class="text-action" @click="clearAutoImage"><el-icon><Close /></el-icon>移除</button>
              </div>
            </div>

            <div class="field-heading">
              <div><span class="heading-accent small"></span><h3>中文原文</h3><span class="muted">（可编辑）</span></div>
              <el-icon v-if="autoDraft.imagePreview" class="field-hint" title="识别后可手动修正"><InfoFilled /></el-icon>
            </div>
            <el-input
              v-model="autoDraft.text"
              class="editor-input auto-editor-input"
              type="textarea"
              :rows="8"
              maxlength="1000"
              show-word-limit
              resize="none"
              placeholder="请输入中文段落，或上传图片识别中文…"
            />

            <div class="auto-requirements">
              <div class="auto-requirements-title"><el-icon><InfoFilled /></el-icon><strong>翻译要求</strong><span>（自动应用）</span></div>
              <div class="auto-requirements-grid">
                <span><el-icon><Check /></el-icon>六级高分标准（14分档）</span>
                <span><el-icon><Check /></el-icon>用词准确、自然、正式</span>
                <span><el-icon><Check /></el-icon>句式多样（定语从句、非谓语等）</span>
                <span><el-icon><Check /></el-icon>文化词意译、表达地道</span>
              </div>
            </div>

            <button class="primary-action auto-primary-action" :disabled="isAutoTranslating || isAutoRecognizing" @click="generateAutoTranslation">
              <span class="action-icon"><MagicStick /></span>{{ isAutoTranslating ? 'AI 翻译中…' : '生成英文翻译' }}
            </button>
            <p class="privacy-note"><el-icon><Check /></el-icon>内容仅用于本次翻译，并自动保存到学习记录</p>
          </aside>

          <section class="result-panel panel-card auto-result-panel">
            <div class="result-heading auto-result-heading">
              <div class="section-heading"><span class="heading-accent"></span><h2>翻译结果</h2></div>
              <button v-if="autoResult" class="copy-all-button" @click="copyAutoAll"><el-icon><DocumentCopy /></el-icon>复制全文</button>
            </div>

            <div v-if="isAutoTranslating" class="loading-state">
              <div class="loading-orbit"><el-icon><MagicStick /></el-icon></div>
              <h3>AI 正在分析并翻译…</h3>
              <p>正在提炼翻译难点，生成六级高分档英文参考译文</p>
              <el-skeleton :rows="4" animated />
            </div>

            <div v-else-if="!autoResult" class="empty-result">
              <div class="empty-art"><MagicStick /></div>
              <h3>等待生成英文翻译</h3>
              <p>输入中文或上传中文图片，AI 会先分析翻译难点，再生成英文参考译文。</p>
              <div class="empty-tip"><el-icon><InfoFilled /></el-icon><span>固定采用大学英语六级高分档（14分档）翻译要求。</span></div>
            </div>

            <div v-else class="auto-result-content">
              <section class="auto-result-card auto-analysis-card">
                <div class="auto-card-title"><el-icon><Document /></el-icon><strong>翻译难点分析</strong><button class="copy-inline-button" @click="copyAutoAnalysis"><el-icon><DocumentCopy /></el-icon>复制</button></div>
                <ul v-if="autoResult.analysis?.length" class="auto-analysis-list">
                  <li v-for="(point, index) in autoResult.analysis" :key="`auto-analysis-${index}`">{{ point }}</li>
                </ul>
                <p v-else class="auto-empty-copy">本次未返回单独的难点说明，请结合英文参考译文学习。</p>
              </section>
              <section class="auto-result-card auto-translation-card">
                <div class="auto-card-title"><el-icon><DocumentCopy /></el-icon><strong>英文参考译文</strong><button class="copy-inline-button" @click="copyAutoTranslation"><el-icon><DocumentCopy /></el-icon>复制</button></div>
                <p class="auto-translation-text">{{ autoResult.translation }}</p>
              </section>
              <div class="auto-score-note"><el-icon><InfoFilled /></el-icon><span>以上译文遵循大学英语六级翻译高分标准（14分档），供学习参考。</span></div>
            </div>
          </section>
        </div>
      </template>

      <template v-else-if="activeView !== 'records'">
        <section class="page-hero">
          <div class="hero-heading">
            <div class="hero-icon"><el-icon><component :is="isEssay ? EditPen : Document" /></el-icon></div>
            <div>
              <h1>{{ pageTitle }}</h1>
              <p>{{ pageDescription }}</p>
            </div>
          </div>
          <div v-if="activeResult" class="score-card">
            <span>{{ scoreLabel }}</span>
            <strong>{{ activeResult.score }}</strong>
            <em>/ 15</em>
          </div>
        </section>

        <div class="workspace-grid">
          <aside class="input-panel panel-card">
            <div class="section-heading"><span class="heading-accent"></span><h2>输入内容</h2></div>

            <div class="source-switch">
              <button :class="{ selected: activeDraft.inputMode === 'upload' }" @click="switchInputMode('upload')">
                <el-icon><UploadFilled /></el-icon>上传图片（支持手写）
              </button>
              <button :class="{ selected: activeDraft.inputMode === 'text' }" @click="switchInputMode('text')">
                <el-icon><EditPen /></el-icon>直接输入文字
              </button>
            </div>

            <input ref="fileInput" class="hidden-input" type="file" accept="image/*" @change="handleFileChange" />
            <input ref="promptFileInput" class="hidden-input" type="file" accept="image/*" @change="handlePromptFileChange" />
            <div v-if="activeDraft.inputMode === 'upload'" class="upload-area">
              <div v-if="!activeDraft.imagePreview" class="upload-empty" @click="triggerFile">
                <el-icon><UploadFilled /></el-icon>
                <strong>点击上传英文照片</strong>
                <span>支持手写 · JPG / PNG / WEBP</span>
              </div>
              <div v-else class="image-preview-wrap">
                <img :src="activeDraft.imagePreview" alt="待识别的英文图片" />
                <div class="image-overlay">
                  <button @click="openImagePreview"><el-icon><ZoomIn /></el-icon>放大</button>
                  <button @click="triggerFile"><el-icon><Refresh /></el-icon>重新上传</button>
                </div>
                <div class="image-file-name">{{ activeDraft.imageName }}</div>
              </div>
              <div v-if="activeDraft.imagePreview" class="recognize-row">
                <button class="outline-action" :disabled="isRecognizing" @click="recognizeImage">
                  <el-icon><MagicStick /></el-icon>{{ isRecognizing ? '识别中…' : '识别图片文字' }}
                </button>
                <button class="text-action" @click="clearImage"><el-icon><Close /></el-icon>移除</button>
              </div>
            </div>

            <div class="field-heading">
              <div><span class="heading-accent small"></span><h3>识别结果</h3><span class="muted">（可编辑）</span></div>
              <el-icon v-if="activeDraft.imagePreview" class="field-hint" title="识别后可手动修正"><InfoFilled /></el-icon>
            </div>
            <el-input
              v-model="activeDraft.text"
              class="editor-input"
              type="textarea"
              :rows="isEssay ? 8 : 7"
              resize="none"
              :placeholder="isEssay ? '请上传图片识别，或在这里粘贴作文内容…' : '请上传翻译照片识别，或在这里输入英文译文…'"
            />

            <div class="prompt-field">
              <div class="prompt-label">
                <span>{{ isEssay ? '作文题目 / 写作要求' : '中文翻译原题（可选）' }}</span>
                <div class="prompt-label-tools">
                  <span class="optional">{{ isEssay ? '有助于精准评分' : '辅助判断译文准确性' }}</span>
                  <button class="prompt-upload-button" :disabled="isPromptRecognizing" @click="triggerPromptFile">
                    <el-icon><Picture /></el-icon>上传照片
                  </button>
                </div>
              </div>
              <div v-if="activeDraft.promptImagePreview" class="prompt-image-row">
                <button class="prompt-thumb" type="button" title="预览题目照片" @click="previewUrl = activeDraft.promptImagePreview; previewVisible = true">
                  <img :src="activeDraft.promptImagePreview" alt="题目或写作要求照片" />
                  <span><el-icon><ZoomIn /></el-icon>预览</span>
                </button>
                <div class="prompt-file-meta">
                  <strong>{{ activeDraft.promptImageName }}</strong>
                  <span>可识别为可编辑文字</span>
                </div>
                <button class="prompt-recognize" type="button" :disabled="isPromptRecognizing" @click="recognizePromptImage">
                  <el-icon><MagicStick /></el-icon>{{ isPromptRecognizing ? '识别中…' : '识别文字' }}
                </button>
                <button class="prompt-remove" type="button" aria-label="移除题目照片" @click="clearPromptImage"><el-icon><Close /></el-icon></button>
              </div>
              <el-input
                v-model="activeDraft.prompt"
                type="textarea"
                :rows="isEssay ? 3 : 2"
                resize="none"
                :placeholder="isEssay ? '例如：Write an essay on the importance of…' : '填写中文原题，AI 会据此判断译文是否准确…'"
              />
            </div>

            <button class="primary-action" :disabled="isGrading || isRecognizing || isPromptRecognizing" @click="beginGrading">
              <span class="action-icon"><CaretRight /></span>{{ isGrading ? 'AI 批改中…' : '开始批改' }}
            </button>
            <p class="privacy-note"><el-icon><Check /></el-icon>内容仅用于本次批改，并自动保存到学习记录</p>
          </aside>

          <section class="result-panel panel-card">
            <div class="result-heading">
              <div class="section-heading"><span class="heading-accent"></span><h2>批改结果</h2><span class="heading-sub">（{{ isEssay ? '逐段对照' : '逐句对照' }}）</span></div>
              <div v-if="isEssay" class="mode-switch-wrap">
                <span>批改模式</span>
                <div class="mode-switch">
                  <button :class="{ selected: activeDraft.mode === 'basic' }" @click="changeEssayMode('basic')"><i></i>基础纠错</button>
                  <button :class="{ selected: activeDraft.mode === 'advanced' }" @click="changeEssayMode('advanced')"><i></i>进阶润色</button>
                </div>
              </div>
            </div>

            <div v-if="isGrading" class="loading-state">
              <div class="loading-orbit"><el-icon><MagicStick /></el-icon></div>
              <h3>AI 正在逐{{ isEssay ? '段' : '句' }}分析…</h3>
              <p>正在识别修改位置、生成中文说明并评估六级参考分</p>
              <el-skeleton :rows="4" animated />
            </div>

            <div v-else-if="!activeResult" class="empty-result">
              <div class="empty-art"><MagicStick /></div>
              <h3>等待你的第一份批改</h3>
              <p>上传英文照片或直接输入内容，AI 会按六级标准给出逐句修改和评分。</p>
              <div class="empty-tip"><el-icon><InfoFilled /></el-icon><span>原文改动会标红，修改后内容会标绿；点击每条说明可查看原因。</span></div>
            </div>

            <div v-else class="result-content">
              <div v-if="activeResult.limitation" class="limitation-note"><el-icon><WarningFilled /></el-icon>{{ activeResult.limitation }}</div>
              <article v-for="item in activeResult.items" :key="item.id" class="comparison-card">
                <div class="item-label">{{ item.label }}</div>
                <div class="comparison-body">
                  <div class="comparison-row">
                    <span class="row-label">原文：</span>
                    <span class="comparison-text" v-html="diffHtml(item.original, item.corrected, 'original')"></span>
                  </div>
                  <div class="comparison-row revised">
                    <span class="row-label">修改后：</span>
                    <span class="comparison-text" v-html="diffHtml(item.original, item.corrected, 'corrected')"></span>
                  </div>
                  <button class="explanation-toggle" @click="toggleExplanation(item.id)">
                    <span class="toggle-caret" :class="{ open: openExplanations.has(item.id) }"><CaretRight /></span>
                    <strong>修改说明</strong>
                    <span class="explanation-summary">{{ item.explanation }}</span>
                    <el-icon class="toggle-arrow"><ArrowUp v-if="openExplanations.has(item.id)" /><ArrowDown v-else /></el-icon>
                  </button>
                  <div v-if="openExplanations.has(item.id)" class="explanation-detail">
                    <p>{{ item.explanation }}</p>
                    <ul v-if="item.changes?.length">
                      <li v-for="(change, index) in item.changes" :key="`${item.id}-change-${index}`">
                        <span v-if="change.from" class="change-old">{{ change.from }}</span>
                        <span v-if="change.from && change.to" class="change-arrow">→</span>
                        <span v-if="change.to" class="change-new">{{ change.to }}</span>
                        <span v-if="change.reason" class="change-reason">{{ change.reason }}</span>
                      </li>
                    </ul>
                  </div>
                </div>
              </article>

              <div v-if="!activeResult.items?.length" class="no-items-note">AI 未返回可分块内容，请尝试补充原题或重新批改。</div>

              <section class="overview-card">
                <div class="overview-title"><el-icon><TrendCharts /></el-icon><strong>整体评价</strong></div>
                <div class="overview-content">
                  <p class="overall-text">{{ activeResult.overall }}</p>
                  <div class="overview-columns">
                    <div v-if="activeResult.strengths?.length" class="overview-list"><strong>优点</strong><ul><li v-for="item in activeResult.strengths" :key="`s-${item}`">{{ item }}</li></ul></div>
                    <div v-if="activeResult.suggestions?.length" class="overview-list"><strong>建议</strong><ul><li v-for="item in activeResult.suggestions" :key="`r-${item}`">{{ item }}</li></ul></div>
                  </div>
                  <div class="ai-score-note"><el-icon><InfoFilled /></el-icon>以上为 AI 参考评分，不代表官方考试成绩。</div>
                </div>
              </section>
            </div>
          </section>
        </div>
      </template>

      <template v-else>
        <section class="page-hero records-hero">
          <div class="hero-heading">
            <div class="hero-icon"><el-icon><Clock /></el-icon></div>
            <div><h1>学习记录</h1><p>保存你的批改历史，随时查看、复习与总结</p></div>
          </div>
        </section>

        <div class="records-layout">
          <aside class="stats-panel panel-card">
            <div class="section-heading"><span class="heading-accent"></span><h2>我的学习数据</h2></div>
            <div class="stat-grid">
              <div class="stat-card"><span class="stat-icon"><Document /></span><strong>{{ recordStats.total }}</strong><small>总记录</small></div>
              <div class="stat-card"><span class="stat-icon"><DocumentCopy /></span><strong>{{ recordStats.translation }}</strong><small>翻译</small></div>
              <div class="stat-card"><span class="stat-icon"><EditPen /></span><strong>{{ recordStats.essay }}</strong><small>作文</small></div>
            </div>
            <div class="average-score"><span>平均参考分</span><strong>{{ Number(recordStats.average || 0).toFixed(1) }}<em> / 15</em></strong></div>
            <div class="filter-divider"></div>
            <div class="section-heading filter-heading"><span class="heading-accent"></span><h2>筛选条件</h2></div>
            <div class="filter-group"><label>类型</label><div class="filter-pills"><button :class="{ active: recordTypeFilter === 'all' }" @click="recordTypeFilter = 'all'">全部</button><button :class="{ active: recordTypeFilter === 'translation' }" @click="recordTypeFilter = 'translation'">翻译</button><button :class="{ active: recordTypeFilter === 'essay' }" @click="recordTypeFilter = 'essay'">作文</button></div></div>
            <div class="filter-group"><label>时间</label><el-select v-model="recordDateFilter" class="full-select"><el-option label="全部时间" value="all" /><el-option label="最近 7 天" value="7" /><el-option label="最近 30 天" value="30" /><el-option label="最近 90 天" value="90" /></el-select></div>
            <button class="clear-history" @click="clearHistory"><el-icon><Delete /></el-icon>清空记录</button>
          </aside>

          <section class="history-panel panel-card">
            <div class="history-toolbar">
              <div class="section-heading"><span class="heading-accent"></span><h2>历史记录</h2><span class="heading-sub">（共 {{ recordTotal }} 条）</span></div>
              <div class="search-box"><el-icon><Search /></el-icon><input v-model="recordKeyword" placeholder="搜索我的学习记录…" @keyup.enter="searchRecords" /><button v-if="recordKeyword" @click="recordKeyword = ''; searchRecords()"><el-icon><Close /></el-icon></button></div>
            </div>
            <div v-loading="isRecordsLoading" class="history-table-wrap">
              <table class="history-table">
                <thead><tr><th>序号</th><th>类型</th><th class="title-column">内容标题（预览）</th><th>评分</th><th>批改模式</th><th>创建时间</th><th>操作</th></tr></thead>
                <tbody>
                  <tr v-for="(record, index) in recordItems" :key="record.id">
                    <td>{{ String((recordPage - 1) * recordPageSize + index + 1).padStart(2, '0') }}</td>
                    <td><span :class="['type-badge', record.type, { auto: record.mode === 'auto' }]" ><el-icon><component :is="record.mode === 'auto' ? MagicStick : record.type === 'essay' ? EditPen : DocumentCopy" /></el-icon>{{ typeLabel(record.type, record.mode) }}</span></td>
                    <td class="title-cell"><strong>{{ record.title || '未命名练习' }}</strong><span>{{ (record.originalText || '').replace(/\s+/g, ' ').slice(0, 52) }}{{ (record.originalText || '').length > 52 ? '…' : '' }}</span></td>
                    <td class="score-cell"><template v-if="record.mode === 'auto' || record.mode === 'generate'"><strong>—</strong></template><template v-else><strong>{{ record.score }}</strong><span>/ 15</span></template></td>
                    <td><span v-if="record.mode === 'auto' || record.type === 'essay'" class="mode-badge">{{ modeLabel(record) }}</span><span v-else class="muted">—</span></td>
                    <td class="date-cell">{{ formatDate(record.createdAt) }}</td>
                    <td><div class="row-actions"><button class="table-action" @click="applyRecord(record)"><el-icon><View /></el-icon>查看</button><button class="table-action danger" @click="deleteRecord(record)"><el-icon><Delete /></el-icon>删除</button></div></td>
                  </tr>
                </tbody>
              </table>
              <div v-if="!isRecordsLoading && !recordItems.length" class="records-empty"><div class="empty-art small"><Clock /></div><h3>还没有学习记录</h3><p>完成一次翻译或作文批改后，记录会自动出现在这里。</p><button @click="setView('translation')">去完成第一次批改 <el-icon><CaretRight /></el-icon></button></div>
            </div>
            <div class="history-footer"><span>共 {{ recordTotal }} 条</span><el-select v-model="recordPageSize" class="page-size-select" @change="recordPage = 1; loadRecords()"><el-option :value="10" label="10 条/页" /><el-option :value="20" label="20 条/页" /><el-option :value="50" label="50 条/页" /></el-select><div class="pagination"><button :disabled="recordPage <= 1" @click="goPage(recordPage - 1)"><el-icon><ArrowUp class="rotate-left" /></el-icon></button><button v-for="page in recordPages" :key="page" :class="{ active: page === recordPage }" @click="goPage(page)">{{ page }}</button><button :disabled="recordPage >= recordPages" @click="goPage(recordPage + 1)"><el-icon><ArrowDown class="rotate-right" /></el-icon></button></div></div>
          </section>
        </div>
      </template>
    </main>

    <el-dialog v-model="previewVisible" title="图片预览" width="min(92vw, 860px)" align-center class="image-dialog">
      <div class="dialog-image-wrap"><img :src="previewUrl" alt="英文原图预览" /></div>
    </el-dialog>
  </div>
</template>
