<script setup lang="ts">
import { vSmoothTabs } from './smoothTabs'
import { computed, ref, watch } from 'vue'
import { desktop, type InboxScopeMode, type PreviewSnapshot } from '../desktop'
import type { Locale, ShellPreferences } from './bridge'
import { configureLoginStart, saveShellPreference } from './bridge'
import { label, words } from './labels'
import ShellIcon from './ShellIcon.vue'
import { size } from './transfer-ui'

const props = defineProps<{ preferences: ShellPreferences; view: PreviewSnapshot; locale: Locale; version: string }>()
const emit = defineEmits<{ preference: [key: keyof ShellPreferences, value: NonNullable<ShellPreferences[keyof ShellPreferences]>]; changed: []; view: [view: PreviewSnapshot] }>()
const dialog = ref<HTMLDialogElement>()
const tab = ref('account')
const directory = ref('')
const limit = ref(10)
const busy = ref(false)
const loginStart = ref<boolean>()
const message = ref('')
const agentCopied = ref(false)
const agentScope = ref<Awaited<ReturnType<typeof desktop.inboxScope>>>()
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
const t = (key: string) => label(props.locale, key)
const tabs = computed(() => [
  { name: 'account', icon: 'SlidersHorizontal' as const, title: say('通用', '通用', 'General') },
  { name: 'everything', icon: 'Search' as const, title: 'Everything' },
  { name: 'appearance', icon: 'Palette' as const, title: t('s2') },
  { name: 'advanced', icon: 'Network' as const, title: say('診斷', '诊断', 'Diagnostics') },
  ...(desktop.hasInboxMcp ? [{ name: 'agent', icon: 'Files' as const, title: 'MCP' }] : []),
  { name: 'about', icon: 'Info' as const, title: t('s8') },
])
const themes = computed(() => [
  ['light', say('淺色', '浅色', 'Light')], ['dark', say('深色', '深色', 'Dark')],
  ['system', say('跟隨系統', '跟随系统', 'System')], ['dark-purple', 'Dark Purple'],
  ['midnight', 'Midnight'], ['sunset', 'Sunset'], ['nord', 'Nord'], ['seasonal', say('季節', '季节', 'Seasonal')],
  ['custom', say('自訂', '自定义', 'Custom')],
])
watch(() => props.view.receiveDir, value => { directory.value = value }, { immediate: true })
watch(() => props.preferences['locallink.largeTransferGB'], value => { limit.value = value ?? 10 }, { immediate: true })

function open() {
  message.value = ''
  agentCopied.value = false
  dialog.value?.showModal()
  if (tab.value === 'agent') loadAgentScope()
  else void act(async () => { loginStart.value = await configureLoginStart() })
}
async function act(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try { await action() }
  catch (error) { message.value = String(error) }
  finally { busy.value = false }
}
function store<K extends keyof ShellPreferences>(key: K, value: NonNullable<ShellPreferences[K]>) {
  void act(async () => {
    await saveShellPreference(key, value)
    emit('preference', key, value)
  })
}
type SwitchPreference = 'locallink.runInBackground' | 'locallink.openAfterReceive' | 'locallink.transferNotifications'
  | 'agent.enabled' | 'agent.attachments'
function changeSwitch(key: SwitchPreference, event: Event, fallback = false) {
  const input = event.target as HTMLInputElement
  void act(async () => {
    try {
      await saveShellPreference(key, input.checked)
      emit('preference', key, input.checked)
    } catch (error) {
      input.checked = props.preferences[key] ?? fallback
      throw error
    }
  })
}
function changeLoginStart(event: Event) {
  const input = event.target as HTMLInputElement
  void act(async () => {
    try { loginStart.value = await configureLoginStart(input.checked) }
    finally { input.checked = loginStart.value === true }
  })
}
function appearance(key: string, value: unknown) {
  store('settings', { ...props.preferences.settings, [key]: value })
}
function receiveFolder(path?: string) {
  void act(async () => {
    const changed = await desktop.changeReceiveDirectory(path)
    if (changed) {
      directory.value = changed
      emit('changed')
    }
  })
}
function searchFolder() {
  void act(async () => {
    if (await desktop.chooseSearchFolder()) emit('changed')
  })
}
function searchIndex(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked
  void act(async () => { await desktop.setSearchIndex(enabled); emit('changed') })
}
watch(tab, selected => {
  if (selected === 'agent') loadAgentScope()
})
function loadAgentScope() {
  void act(async () => { agentScope.value = await desktop.inboxScope() })
}
function changeAgentScope(mode: InboxScopeMode, input?: HTMLSelectElement) {
  void act(async () => {
    try { agentScope.value = await desktop.inboxScope(mode) }
    finally { if (input && agentScope.value) input.value = agentScope.value.mode }
  })
}
function selectAgentScope(event: Event) {
  const input = event.target as HTMLSelectElement
  changeAgentScope(input.value as InboxScopeMode, input)
}
function copyInboxConfig() {
  agentCopied.value = false
  void act(async () => {
    const config = await desktop.inboxMcpConfig()
    await desktop.copyText(JSON.stringify(config, null, 2))
    agentCopied.value = true
  })
}
function importProfile() {
  void act(async () => {
    if (await desktop.importProfile()) emit('changed')
  })
}

defineExpose({ open })
</script>

<template>
  <dialog id="settings-overlay" ref="dialog" aria-labelledby="settings-heading">
    <div class="ll-settings-window">
      <nav class="settings-rail">
        <div class="settings-rail-head"><h2 id="settings-heading">{{ t('s0') }}</h2></div>
        <div class="settings-tabs" v-smooth-tabs>
          <button v-for="item in tabs" :key="item.name" class="settings-tab" type="button" :data-tab="item.name"
            :class="{ active: tab === item.name }" @click="tab = item.name">
            <ShellIcon :name="item.icon" /><span>{{ item.title }}</span>
          </button>
        </div>
      </nav>
      <div id="settings-content">
        <p v-if="message" class="settings-error" role="status">{{ message }}</p>
        <template v-if="tab === 'account'">
          <section class="ll-settings-card">
            <div class="ll-settings-card-head"><ShellIcon name="SlidersHorizontal" />{{ say('通用', '通用', 'General') }}</div>
            <div class="ll-settings-card-body">
              <label class="ll-setting-field">{{ say('語言', '语言', 'Language') }}
                <select class="shell-select" aria-label="Language" :value="locale" :disabled="busy" @change="store('locallink.language', ($event.target as HTMLSelectElement).value as Locale)">
                  <option value="en">English</option><option value="zh-Hans">简体中文</option><option value="zh-Hant">繁體中文</option>
                </select>
              </label>
              <dl><dt>{{ t('s1') }}</dt><dd>{{ view.alias }}</dd></dl>
              <label class="ll-setting-row">{{ say('關閉視窗後於背景執行', '关闭窗口后在后台运行', 'Keep running after closing the window') }}
                <input id="ll-run-in-background" type="checkbox" role="switch" class="ll-switch" :disabled="busy"
                  :checked="preferences['locallink.runInBackground'] === true" @change="changeSwitch('locallink.runInBackground', $event)">
              </label>
              <label class="ll-setting-row">{{ say('登入 Windows 時啟動', '登录 Windows 时启动', 'Start when I sign in to Windows') }}
                <input id="ll-login-start" type="checkbox" role="switch" class="ll-switch" :disabled="busy || loginStart === undefined"
                  :checked="loginStart === true" @change="changeLoginStart">
              </label>
              <label class="ll-setting-row">{{ say('傳輸通知', '传输通知', 'Transfer notifications') }}
                <input id="ll-transfer-notifications" type="checkbox" role="switch" class="ll-switch" :disabled="busy"
                  :checked="preferences['locallink.transferNotifications'] !== false" @change="changeSwitch('locallink.transferNotifications', $event, true)">
              </label>
            </div>
          </section>
          <section class="ll-settings-card">
            <div class="ll-settings-card-head"><ShellIcon name="FolderDown" />{{ say('接收選項', '接收选项', 'Receiving options') }}</div>
            <div class="ll-settings-card-body">
              <form class="ll-path-form" @submit.prevent="receiveFolder(directory.trim())">
                <label for="ll-receive-path">{{ say('儲存位置', '保存位置', 'Save location') }}</label>
                <input id="ll-receive-path" v-model="directory" required spellcheck="false">
                <div class="ll-file-actions">
                  <button type="button" :disabled="busy" @click="receiveFolder()">{{ say('變更資料夾', '更改目录', 'Change folder') }}</button>
                  <button v-if="directory.trim() !== view.receiveDir" type="submit" :disabled="busy">{{ say('儲存', '保存', 'Save') }}</button>
                </div>
              </form>
              <label class="ll-setting-row">{{ say('接收後顯示檔案位置', '接收后显示文件位置', 'Show file location after receiving') }}
                <input id="ll-open-after-receive" type="checkbox" role="switch" class="ll-switch" :disabled="busy"
                  :checked="preferences['locallink.openAfterReceive'] === true" @change="changeSwitch('locallink.openAfterReceive', $event)">
              </label>
              <form class="ll-setting-row ll-number-row" @submit.prevent="store('locallink.largeTransferGB', limit)">
                <label for="ll-large-transfer">{{ say('大檔案確認門檻 (GB)', '大文件确认门槛 (GB)', 'Large transfer confirmation threshold (GB)') }}</label>
                <input id="ll-large-transfer" v-model.number="limit" type="number" min="0.001" step="any" required>
                <button type="submit" :disabled="busy">{{ say('儲存', '保存', 'Save') }}</button>
              </form>
            </div>
          </section>
          <section v-if="!view.profileImported" class="ll-settings-card">
            <div class="ll-settings-card-head"><ShellIcon name="Files" />{{ say('舊版資料', '旧版数据', 'Previous version data') }}</div>
            <div class="ll-settings-card-body">
              <p v-if="view.restartRequired" role="status">{{ say('已複製設定，重新啟動後將載入。', '已复制设置，重启后将加载。', 'Profile copied. Restart LocalLink to use it.') }}</p>
              <button v-else class="ll-primary-button" type="button" :disabled="busy" @click="importProfile">{{ say('匯入 Electron 設定', '导入 Electron 配置', 'Import Electron profile') }}</button>
            </div>
          </section>
        </template>
        <section v-else-if="tab === 'everything'" class="ll-settings-card">
          <div class="ll-settings-card-head"><ShellIcon name="Search" />Everything</div>
          <div class="ll-settings-card-body">
            <label class="ll-setting-row">{{ say('使用 Everything 索引', '使用 Everything 索引', 'Use the Everything index') }}
              <input type="checkbox" role="switch" class="ll-switch" :checked="view.searchIndex" :disabled="busy" @change="searchIndex">
            </label>
            <dl><dt>{{ say('搜尋資料夾', '搜索文件夹', 'Search folder') }}</dt><dd>{{ view.searchFolder }}</dd></dl>
            <button type="button" :disabled="busy" @click="searchFolder">{{ say('選擇搜尋資料夾', '选择搜索文件夹', 'Choose search folder') }}</button>
          </div>
        </section>
        <section v-else-if="tab === 'appearance'" class="ll-settings-card">
          <div class="ll-settings-card-head"><ShellIcon name="Palette" />{{ t('s2') }}</div>
          <div class="ll-settings-card-body">
            <label class="ll-setting-field">{{ say('佈景主題', '主题', 'Theme') }}
              <select class="shell-select" aria-label="Theme" :value="preferences.settings?.theme ?? 'dark'" :disabled="busy"
                @change="appearance('theme', ($event.target as HTMLSelectElement).value)">
                <option v-for="[key, name] in themes" :key="key" :value="key">{{ name }}</option>
              </select>
            </label>
            <label class="ll-setting-row">{{ say('新外觀', '新外观', 'New look') }}
              <input type="checkbox" role="switch" class="ll-switch" :checked="preferences.settings?.newUI === true" :disabled="busy"
                @change="appearance('newUI', ($event.target as HTMLInputElement).checked)">
            </label>
            <label class="ll-setting-row">{{ say('按 Enter 傳送', '按 Enter 发送', 'Press Enter to send') }}
              <input type="checkbox" role="switch" class="ll-switch" :checked="preferences.settings?.enterToSend !== false" :disabled="busy"
                @change="appearance('enterToSend', ($event.target as HTMLInputElement).checked)">
            </label>
            <label class="ll-setting-row">{{ say('減少動態效果', '减少动态效果', 'Reduce motion') }}
              <input type="checkbox" role="switch" class="ll-switch" :checked="preferences.settings?.reduceMotion === true" :disabled="busy"
                @change="appearance('reduceMotion', ($event.target as HTMLInputElement).checked)">
            </label>
          </div>
        </section>
        <section v-else-if="tab === 'advanced'" class="ll-settings-card">
          <div class="ll-settings-card-head"><ShellIcon name="Network" />{{ say('診斷', '诊断', 'Diagnostics') }}</div>
          <div class="ll-settings-card-body">
            <dl><dt>{{ say('本機連線位址', '本机连接地址', 'This computer’s connection addresses') }}</dt>
              <dd v-for="ip in view.shareAddresses" :key="ip"><code class="selectable">{{ ip }}:{{ view.port }}</code></dd>
            </dl>
            <p v-if="view.warning" role="status">{{ view.warning }}</p>
            <button type="button" :disabled="busy" @click="act(async () => emit('view', await desktop.rediscover()))">
              {{ say('重新搜尋裝置', '刷新设备', 'Refresh devices') }}
            </button>
          </div>
        </section>
        <template v-else-if="tab === 'agent'">
          <section class="ll-settings-card">
            <div class="ll-settings-card-head">{{ say('讀取權限', '读取权限', 'Read permissions') }}</div>
            <div class="ll-settings-card-body">
              <label class="ll-setting-row">{{ say('啟用 MCP 存取', '启用 MCP 访问', 'Enable MCP access') }}
                <input id="ll-mcp-enabled" type="checkbox" :disabled="busy"
                  :checked="preferences['agent.enabled'] === true" @change="changeSwitch('agent.enabled', $event)">
              </label>
              <p class="ll-settings-copy">{{ say('右鍵點選收件可單獨授權，也可在裝置詳情中授權該裝置已驗證的收件。', '右键点击收到的消息或文件可单独授权，也可在设备详情中授权该设备已验证的收件。', 'Right-click a received item to grant access, or authorize authenticated items from a device in its details.') }}</p>
              <label class="ll-setting-row">{{ say('允許讀取附件內容', '允许读取附件内容', 'Allow reading attachment contents') }}
                <input id="ll-mcp-attachments" type="checkbox" :disabled="busy || !preferences['agent.enabled']"
                  :checked="preferences['agent.attachments'] !== false" @change="changeSwitch('agent.attachments', $event, true)">
              </label>
              <p class="ll-settings-copy">{{ say('支援圖片與文字檔，每個附件上限 8 MiB。', '支持图片和文本文件，每个附件上限 8 MiB。', 'Supports images and text files up to 8 MiB each.') }}</p>
            </div>
          </section>
          <section class="ll-settings-card">
            <div class="ll-settings-card-head">{{ say('本機檔案搜尋', '本机文件搜索', 'Local file search') }}</div>
            <div class="ll-settings-card-body">
              <label class="ll-setting-field">{{ say('MCP 搜尋與傳送範圍', 'MCP 搜索与发送范围', 'MCP search and send scope') }}
                <select class="shell-select" id="ll-search-grant" :value="agentScope?.mode" :disabled="busy || !preferences['agent.enabled'] || !agentScope" @change="selectAgentScope">
                  <option value="off">{{ say('不允許', '不允许', 'Off') }}</option>
                  <option value="folder">{{ say('指定資料夾', '指定文件夹', 'Selected folder') }}</option>
                  <option value="all">{{ say('整台電腦', '整台电脑', 'Entire computer') }}</option>
                </select>
              </label>
              <div v-if="agentScope?.mode === 'folder'" class="ll-setting-row ll-folder-choice">
                <span id="ll-search-root" class="selectable">{{ agentScope.folder }}</span>
                <button id="ll-agent-folder" type="button" :disabled="busy || !preferences['agent.enabled']"
                  @click="changeAgentScope('folder')">{{ say('選擇資料夾', '选择文件夹', 'Choose folder') }}</button>
              </div>
              <p class="ll-settings-copy">{{ say('MCP 可直接將此範圍內的檔案傳送到在線的已配對裝置，接收端依自己的設定處理。', 'MCP 可直接将此范围内的文件发送到在线的已配对设备，接收端按自己的设置处理。', 'MCP can send files in this scope directly to online paired devices. Each receiver applies its own acceptance settings.') }}</p>
            </div>
          </section>
          <section class="ll-settings-card">
            <div class="ll-settings-card-head">{{ say('用戶端設定', '客户端配置', 'Client configuration') }}</div>
            <div class="ll-settings-card-body">
              <div class="ll-setting-row ll-mcp-config-line">
                <p class="ll-settings-copy">{{ say('將 JSON 設定貼到支援 stdio 的本機 MCP 用戶端。', '将 JSON 配置粘贴到支持 stdio 的本机 MCP 客户端。', 'Paste the JSON configuration into a local MCP client that supports stdio.') }}</p>
                <span v-if="agentCopied" role="status">{{ say('已複製', '已复制', 'Copied') }}</span>
                <button id="ll-mcp-copy" type="button" :disabled="busy" @click="copyInboxConfig">{{ say('複製配置', '复制配置', 'Copy configuration') }}</button>
              </div>
            </div>
          </section>
        </template>
        <section v-else class="ll-settings-card">
          <div class="ll-settings-card-head"><ShellIcon name="Info" />LocalLink {{ version }}</div>
          <div class="ll-settings-card-body">
            <button v-if="desktop.canUpdate" type="button" :disabled="busy || view.update.downloading"
              @click="act(async () => emit('view', await desktop.checkUpdate()))">{{ say('檢查更新', '检查更新', 'Check for updates') }}</button>
            <p v-if="view.update.error" role="status">{{ view.update.error }}</p>
            <p v-else-if="view.update.checked && !view.update.version" role="status">{{ say('目前是最新版本', '当前已是最新版本', 'You are up to date') }}</p>
            <p v-if="view.update.version">{{ view.update.version }} · {{ size(view.update.size, locale) }}</p>
            <progress v-if="view.update.downloading" :value="view.update.downloaded ?? 0" :max="view.update.size || 1"></progress>
            <button v-if="view.update.version && !view.update.downloading && !view.update.ready" type="button" :disabled="busy"
              @click="act(async () => { await desktop.downloadUpdate(); emit('changed') })">{{ say('下載更新', '下载更新', 'Download update') }}</button>
            <button v-if="view.update.ready" type="button" :disabled="busy" @click="act(desktop.applyUpdate)">
              {{ say('更新並重新啟動', '更新并重启', 'Update and restart') }}
            </button>
          </div>
        </section>
      </div>
      <button id="btn-close-settings" type="button" class="ll-dialog-close" :title="t('s9')" :aria-label="t('s9')" @click="dialog?.close()">
        <ShellIcon name="X" />
      </button>
    </div>
  </dialog>
</template>

<style scoped>
#settings-overlay { margin: auto; padding:0; border:0; background:transparent; color:var(--text-primary); max-width:100vw; max-height:100vh; }
#settings-overlay::backdrop { background: rgba(0,0,0,.55); }
.ll-settings-window { width:800px; height:600px; background:var(--bg-surface); border-radius:var(--radius-lg); display:flex; overflow:hidden; box-shadow:var(--shadow-xl); border:1px solid var(--border-subtle); }
.settings-rail { width:240px; flex-shrink:0; background:var(--bg-base); padding:24px; border-right:1px solid var(--border-subtle); display:flex; flex-direction:column; }
#settings-heading { font-family:var(--font-display); font-size:20px; margin-bottom:24px; color:var(--text-primary); font-weight:bold; }
.settings-tabs { display:flex; flex-direction:column; gap:8px; }
#settings-content { flex:1; padding:32px; overflow-y:auto; background:var(--bg-surface); }
.settings-error { margin-bottom:12px; color:var(--accent-danger); overflow-wrap:anywhere; }
#settings-overlay .ll-settings-card-body { display:grid; gap:12px; min-width:0; }
#settings-overlay .ll-setting-row { min-height:44px; flex-wrap:wrap; }
#settings-overlay .ll-setting-field { display:grid; gap:8px; min-width:0; }
#settings-overlay .ll-settings-card-body > dl { margin:0; display:grid; grid-template-columns:auto minmax(0,1fr); column-gap:16px; row-gap:8px; align-items:baseline; }
#settings-overlay dd { margin:0; overflow-wrap:anywhere; }
#settings-overlay .ll-settings-card-body > button { justify-self:start; }
#settings-overlay .ll-settings-card-body button, #settings-overlay input[type=number] {
  min-height:38px; padding:7px 12px; border-radius:9px; border:1px solid var(--border-subtle);
  background:var(--bg-base); color:var(--text-primary); font:inherit;
}
#settings-overlay .ll-settings-card-body button:hover:enabled { background:var(--bg-hover); }
#settings-overlay .ll-settings-card-body button:focus-visible,
#settings-overlay input[type=number]:focus-visible { outline:2px solid var(--accent-primary); outline-offset:2px; }
#settings-overlay input[type=number] { width:96px; min-width:0; box-sizing:border-box; margin-inline-start:auto; color-scheme:inherit; }
#settings-overlay .ll-number-row { justify-content:start; gap:10px; }
#settings-overlay .ll-path-form { gap:10px; min-width:0; }
.ll-settings-window { width:min(800px, calc(100vw - 24px)); height:min(600px, calc(100dvh - 24px)); }
.settings-rail { width:clamp(118px, 23vw, 208px); padding:clamp(10px, 2vw, 20px); overflow:auto; }
#settings-content { min-width:0; padding:clamp(14px, 3vw, 28px); }
</style>
