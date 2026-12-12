<script setup lang="ts">
import { ref, watch } from 'vue'
import { desktop, type SearchResult } from '../desktop'
import type { Locale } from './bridge'
import { words } from './labels'
import ShellIcon from './ShellIcon.vue'

const props = defineProps<{ locale: Locale; folder: string }>()
const emit = defineEmits<{ changed: [] }>()
const dialog = ref<HTMLDialogElement>()
const target = ref('')
const term = ref('')
const results = ref<SearchResult[]>([])
const selected = ref<string[]>([])
const busy = ref(false)
const searching = ref(false)
const feedback = ref('')
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
let serial = 0

function open(peerId: string) {
  if (dialog.value?.open) return
  target.value = peerId
  term.value = ''
  results.value = []
  selected.value = []
  feedback.value = ''
  dialog.value?.showModal()
}
watch([term, () => props.folder], ([query, folder], _, cleanup) => {
  const request = ++serial
  results.value = []
  selected.value = []
  searching.value = false
  feedback.value = ''
  if (!query.trim() || !folder || !dialog.value?.open) return
  searching.value = true
  const timer = setTimeout(async () => {
    try {
      const result = await desktop.searchLocal(query.trim())
      if (request !== serial) return
      results.value = result.results
      if (result.partial) feedback.value = say('僅顯示部分結果，請縮小範圍。', '仅显示部分结果，请缩小范围。', 'Some matches are omitted. Narrow the search.')
    } catch (error) {
      if (request === serial) feedback.value = String(error)
    } finally {
      if (request === serial) searching.value = false
    }
  }, 240)
  cleanup(() => clearTimeout(timer))
})

async function changeFolder() {
  try { if (await desktop.chooseSearchFolder()) emit('changed') }
  catch (error) { feedback.value = String(error) }
}

async function send() {
  if (busy.value || searching.value || !selected.value.length) return
  const chosen = [...selected.value]
  const peer = target.value
  busy.value = true
  feedback.value = ''
  try {
    const paths: string[] = []
    for (const path of chosen) paths.push(...await desktop.selectSearchResult(path))
    await desktop.sendFiles(peer, [...new Set(paths)])
    dialog.value?.close()
    emit('changed')
  } catch (error) { feedback.value = String(error) }
  finally { busy.value = false }
}
function close() {
  serial++
  searching.value = false
}
defineExpose({ open })
</script>

<template>
  <dialog id="ll-local-search" ref="dialog" @close="close" :aria-label="say('搜尋本機檔案', '搜索本机文件', 'Search local files')">
    <header><ShellIcon name="Search" />
      <input v-model="term" type="search" maxlength="180" autofocus :disabled="busy"
        :placeholder="say('搜尋本機檔案', '搜索本机文件', 'Search local files')"
        :aria-label="say('搜尋本機檔案', '搜索本机文件', 'Search local files')">
    </header>
    <div class="ll-search-body"><p role="status">{{ searching ? say('搜尋中…', '搜索中…', 'Searching…') : feedback }}</p>
      <section>
        <label v-for="row in results" :key="row.path" class="local-search-result">
          <ShellIcon :name="row.kind === 'folder' ? 'FolderOpen' : 'File'" />
          <span><strong>{{ row.name }}</strong><small>{{ row.path }}</small></span>
          <input type="checkbox" v-model="selected" :value="row.path" :disabled="busy">
        </label>
      </section>
    </div>
    <footer>
      <span aria-live="polite">{{ selected.length }}</span>
      <button type="button" :disabled="busy" @click="changeFolder">{{ say('選擇搜尋資料夾', '选择搜索文件夹', 'Choose search folder') }}</button>
      <button type="button" :disabled="busy" @click="dialog?.close()">{{ say('關閉', '关闭', 'Close') }}</button>
      <button type="button" class="ll-primary-button" :disabled="busy || searching || !selected.length" @click="send">{{ say('傳送', '发送', 'Send') }}</button>
    </footer>
  </dialog>
</template>

<style scoped>
.local-search-result { display:flex; align-items:center; gap:10px; padding:8px; }
.local-search-result span { flex:1; min-width:0; }
.local-search-result small { display:block; color:var(--text-muted); overflow-wrap:anywhere; }
</style>
