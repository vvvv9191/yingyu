<script setup>
import { ref } from 'vue'
import { Document, DocumentCopy, MagicStick, UploadFilled } from '@element-plus/icons-vue'
const uploadInput = ref(null)
defineProps({ prompt: { type: String, default: '' }, result: { type: Object, default: null }, busy: Boolean,
  recognizing: Boolean, imageData: { type: String, default: '' }, imageName: { type: String, default: '' }, ocrError: { type: String, default: '' } })
defineEmits(['update:prompt', 'generate', 'copy', 'upload', 'recognize', 'remove-image'])
</script>

<template>
  <section class="page-hero">
    <div class="hero-heading">
      <div class="hero-icon"><el-icon><MagicStick /></el-icon></div>
      <div><h1>题目写作</h1><p>给出题目 · 生成六级参考作文 · 学习知识库里的写作技巧</p></div>
    </div>
  </section>
  <div class="workspace-grid writer-grid">
    <aside class="input-panel panel-card writer-input">
      <div class="section-heading"><span class="heading-accent"></span><h2>作文题目与要求</h2></div>
      <input ref="uploadInput" class="hidden-input" type="file" accept="image/jpeg,image/png,image/webp" :disabled="busy || recognizing" @change="$emit('upload', $event)" />
      <button class="writer-upload" :disabled="busy || recognizing" @click="uploadInput?.click()">
        <el-icon><UploadFilled /></el-icon>{{ recognizing ? '正在识别题目…' : imageData ? '更换题目图片' : '上传题目图片（自动识别）' }}
      </button>
      <div v-if="imageData" class="writer-image">
        <img :src="imageData" alt="上传的作文题目" />
        <p>{{ imageName }}</p>
        <div class="recognize-row">
          <button class="outline-action" :disabled="busy || recognizing" @click="$emit('recognize')">重新识别</button>
          <button class="text-action" :disabled="busy || recognizing" @click="$emit('remove-image')">移除图片</button>
        </div>
      </div>
      <el-alert v-if="ocrError" :title="ocrError" type="error" :closable="false" show-icon />
      <label for="essay-topic" class="writer-description">输入中文或英文题目，也可附上字数、观点和题型要求。</label>
      <el-input id="essay-topic" :model-value="prompt" @update:model-value="$emit('update:prompt', $event)"
        :disabled="busy || recognizing" type="textarea" :rows="imageData ? 7 : 10" maxlength="3000" show-word-limit resize="vertical"
        placeholder="例如：The importance of critical thinking in college education. Write an essay of 150–200 words." />
      <div class="auto-requirements">
        <strong>从范文中学方法</strong>
        <p>参考知识库中的表达、句型与篇章技巧，围绕你的题目重新创作。默认六级水平、150—200词。</p>
        <p>每条技巧都可对照知识库原文，查看它在新作文中的用法。</p>
      </div>
      <p v-if="imageData" class="writer-description">识别后请核对指定开头句与字数要求，可直接编辑上方文字。</p>
      <button class="primary-action" :disabled="busy || recognizing || !prompt.trim()" @click="$emit('generate')">
        <span class="action-icon"><MagicStick /></span>{{ busy ? '正在检索并写作…' : '生成作文与技巧' }}
      </button>
      <p class="privacy-note">生成后自动保存到学习记录，便于回看与练习。</p>
    </aside>
    <section class="result-panel panel-card writer-result-panel" aria-live="polite" :aria-busy="busy">
      <div class="result-heading">
        <div class="section-heading"><span class="heading-accent"></span><h2>参考作文与写作技巧</h2></div>
        <button v-if="result && !busy" class="copy-all-button" @click="$emit('copy', result.essay)">
          <el-icon><DocumentCopy /></el-icon>复制作文
        </button>
      </div>
      <div v-if="busy" class="loading-state">
        <div class="loading-orbit"><el-icon><MagicStick /></el-icon></div>
        <h3>正在检索知识库并创作…</h3><p>生成参考作文，整理可以对照原文学习的技巧。</p><el-skeleton :rows="5" animated />
      </div>
      <div v-else-if="!result" class="empty-result">
        <div class="empty-art"><Document /></div><h3>从一个题目开始</h3>
        <p>左侧输入题目，这里会展示完整作文、写作思路和有原文依据的技巧解析。</p>
      </div>
      <div v-else class="writer-results">
        <el-alert v-if="result.notice" :title="result.notice" type="warning" :closable="false" show-icon />
        <p class="writer-topic"><strong>本次题目：</strong>{{ result.prompt }}</p>
        <section class="auto-result-card">
          <div class="auto-card-title"><strong>{{ result.title || '英文参考作文' }}</strong><span class="writer-word-count">{{ result.wordCount }} 词</span></div>
          <p class="auto-translation-text">{{ result.essay }}</p>
        </section>
        <section v-if="result.outline?.length" class="auto-result-card">
          <div class="auto-card-title"><strong>写作思路</strong><span class="writer-note">AI 解析</span></div>
          <ol class="auto-analysis-list"><li v-for="(point, index) in result.outline" :key="index">{{ point }}</li></ol>
        </section>
        <section class="writer-techniques">
          <h3>知识库技巧 · 原文与应用</h3>
          <p v-if="!result.techniques?.length" class="writer-description">本次暂无可核验的知识库技巧引用。</p>
          <article v-for="(tip, index) in result.techniques" :key="index" class="writer-technique auto-result-card">
            <div class="auto-card-title"><strong>{{ index + 1 }}. {{ tip.name }}</strong><span class="writer-note">来源 {{ tip.sourceId }}</span></div>
            <div class="writer-tip-content">
              <h4>知识库原文</h4><blockquote>{{ tip.quote }}</blockquote>
              <h4>作文中的应用</h4><p class="writer-application">{{ tip.application }}</p>
              <h4>为什么这样写 <span class="writer-note">AI 解析</span></h4><p>{{ tip.explanation }}</p>
            </div>
          </article>
        </section>
        <details v-if="result.sources?.length" class="writer-sources">
          <summary>查看本次检索的原文片段（{{ result.sources.length }} 条）</summary>
          <div v-for="source in result.sources" :key="source.id"><h4>{{ source.id }}</h4><p>{{ source.text }}</p></div>
        </details>
      </div>
    </section>
  </div>
</template>

<style scoped>
.writer-upload { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 18px; padding: 13px; border: 1px dashed var(--primary); border-radius: 10px; color: var(--primary-deep); background: var(--primary-soft); }
.writer-image { margin-top: 14px; }
.writer-image img { width: 100%; max-height: 180px; object-fit: contain; border: 1px solid var(--line); border-radius: 8px; }
.writer-image p { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.writer-description { display: block; color: var(--ink-soft); line-height: 1.7; margin: 14px 0; font-size: 14px; }
.writer-input .auto-requirements p { font-size: 13px; line-height: 1.7; }
.writer-input .primary-action { margin-top: 24px; }
.writer-results { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.writer-topic { margin: 0; color: var(--ink-soft); font-size: 13px; white-space: pre-wrap; }
.writer-word-count { margin-left: auto; font-size: 13px; white-space: nowrap; }
.writer-note { color: var(--muted); font-weight: normal; font-size: 12px; }
.writer-techniques h3 { font-size: 17px; }
.writer-technique { margin-top: 14px; }
.writer-tip-content { padding: 0 20px 16px; font-size: 14px; line-height: 1.8; }
.writer-tip-content h4 { margin: 16px 0 6px; }
.writer-tip-content p { margin: 0; }
.writer-tip-content blockquote { margin: 0; padding: 12px 15px; border-left: 3px solid var(--primary); background: var(--primary-soft); white-space: pre-wrap; }
.writer-application { color: #216345; }
.writer-sources { padding: 15px; border: 1px solid var(--line); border-radius: 12px; font-size: 13px; }
.writer-sources summary { cursor: pointer; color: var(--primary-deep); }
.writer-sources p { white-space: pre-wrap; line-height: 1.8; }
.writer-results, .writer-grid { overflow-wrap: anywhere; }
.writer-grid > * { min-width: 0; }
@media (max-width: 650px) { .result-heading { flex-wrap: wrap; gap: 12px; } .auto-card-title { flex-wrap: wrap; padding-top: 10px; padding-bottom: 10px; } }
</style>
