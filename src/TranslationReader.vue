<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { DocumentCopy, Mute, VideoPause } from '@element-plus/icons-vue'

const props = defineProps({ translation: { type: String, required: true } })
defineEmits(['copy'])

const textElement = ref(null)
const paragraphIndex = ref(-1)
const paragraphs = computed(() => props.translation
  .trim()
  .split(/\r?\n\s*\r?\n+/)
  .map(p => p.trim())
  .filter(Boolean))
const utterance = shallowRef(null)
const buttonLabel = computed(() => utterance.value ? '停止朗读' : '美音朗读（可划选英文）')

function stop() {
  if (utterance.value) {
    utterance.value = null
    window.speechSynthesis.cancel()
  }
}

function readingText() {
  const selection = window.getSelection()
  if (selection && textElement.value.contains(selection.anchorNode) && textElement.value.contains(selection.focusNode)) {
    const selected = selection.toString().trim()
    if (selected) return selected
  }
  return paragraphIndex.value === -1 ? props.translation : paragraphs.value[paragraphIndex.value]
}

function toggleSpeech() {
  if (utterance.value) return stop()
  const synth = window.speechSynthesis
  if (!synth || !window.SpeechSynthesisUtterance) {
    return ElMessage.warning('当前浏览器不支持朗读，请使用支持语音合成的浏览器。')
  }
  const voice = synth.getVoices().find(v => /^en[-_]US(?:$|[-_])/i.test(v.lang))
  if (!voice) return ElMessage.warning('未找到美式英语语音。请在系统语音设置中添加“英语（美国）”后重试。')

  // Short utterances also work with voices that cut off long passages.
  const chunks = readingText().match(/.{1,160}(?:[.!?](?=\s|$)|(?=\s|$))|[^\s]{1,160}/g) || []
  function speakChunk(index) {
    const current = new SpeechSynthesisUtterance(chunks[index].trim())
    current.voice = voice
    current.lang = 'en-US'
    utterance.value = current
    current.onend = () => {
      if (utterance.value !== current) return
      if (index + 1 < chunks.length) speakChunk(index + 1)
      else utterance.value = null
    }
    current.onerror = event => {
      if (utterance.value !== current) return
      utterance.value = null
      if (!['interrupted', 'canceled'].includes(event.error)) ElMessage.error('美音朗读失败，请重试。')
    }
    synth.speak(current)
  }
  if (chunks.length) speakChunk(0)
}

onMounted(() => window.speechSynthesis?.getVoices())
onBeforeUnmount(stop)
watch(() => props.translation, () => {
  stop()
  paragraphIndex.value = -1
})
</script>

<template>
  <section class="auto-result-card auto-translation-card">
    <div class="auto-card-title reader-heading">
      <el-icon><DocumentCopy /></el-icon><strong>英文参考译文</strong>
      <div class="reader-actions">
        <select v-if="paragraphs.length > 1" v-model="paragraphIndex" aria-label="朗读范围" @change="stop">
          <option :value="-1">全文</option>
          <option v-for="(_, i) in paragraphs" :key="i" :value="i">第 {{ i + 1 }} 段</option>
        </select>
        <button type="button" class="copy-inline-button" @click="$emit('copy')"><el-icon><DocumentCopy /></el-icon>复制</button>
        <button type="button" class="copy-inline-button" :title="buttonLabel" :aria-label="buttonLabel"
          :disabled="!paragraphs.length" @mousedown.prevent @click="toggleSpeech">
          <el-icon><VideoPause v-if="utterance" /><Mute v-else /></el-icon>
        </button>
      </div>
    </div>
    <p ref="textElement" lang="en-US" class="auto-translation-text">{{ translation }}</p>
  </section>
</template>

<style scoped>
.reader-heading { flex-wrap: wrap; padding-block: 8px; }
.reader-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; }
.reader-actions button { margin-left: 0; }
.reader-actions select { height: 30px; border: 1px solid #d7d4ff; border-radius: 8px; color: #5148a1; background: #fbfaff; }
</style>
