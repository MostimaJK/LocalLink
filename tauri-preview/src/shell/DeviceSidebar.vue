<script setup lang="ts">
import { vSmoothTabs } from './smoothTabs'
import { computed, nextTick, ref, watch } from 'vue'
import { desktop, type DeviceEntry, type PreviewSnapshot } from '../desktop'
import type { Locale } from './bridge'
import ShellIcon from './ShellIcon.vue'
import { label, words } from './labels'

type Scope = 'nearby' | 'favorites' | 'history'
const props = defineProps<{ view: PreviewSnapshot; locale: Locale; activeId?: string; inboxGrants?: boolean }>()
const emit = defineEmits<{
  select: [id: string]; view: [value: PreviewSnapshot]; share: []; history: []; collapse: []
}>()
const scope = ref<Scope>('nearby')
const query = ref('')
const matches = ref<string[]>([])
const searchError = ref('')
const status = ref('')
const refreshing = ref(false)
const connectDialog = ref<HTMLDialogElement>()
const connectInput = ref<HTMLInputElement>()
const address = ref('')
const connecting = ref(false)
const connectError = ref('')
const detailsDialog = ref<HTMLDialogElement>()
const details = ref<DeviceEntry>()
const currentDetails = computed(() => known.value.find(device => device.userId === details.value?.userId) ?? details.value)
const alias = ref('')
const agentGrant = ref<boolean>()
const type = ref('unknown')
const editing = ref(false)
const editError = ref('')
const pending = ref(new Set<string>())
const overrides = ref<Record<string, DeviceEntry['metadata']>>({})

const t = (key: string) => label(props.locale, key)
const say = (traditional: string, simplified: string, english: string) => words(props.locale, traditional, simplified, english)
const metadata = (device: DeviceEntry) => overrides.value[device.userId] ?? device.metadata
const displayName = (device: DeviceEntry) => metadata(device)?.alias || device.username
const isNearby = (device: DeviceEntry) => device.nearby ?? Boolean(device.ip)
const known = computed(() => props.view.devices ?? props.view.peers)
const sets = computed(() => ({
  nearby: known.value.filter(isNearby),
  favorites: known.value.filter(device => metadata(device)?.favorite),
  history: known.value,
}))
const browserTitle = computed(() => say('掃碼共享群', '扫码共享群', 'Browser sharing group'))
const browserGroup = computed(() => {
  const room = props.view.share
  if (!room?.members?.length) return undefined
  const title = browserTitle.value
  return {
    id: `web-room:${room.roomId}`,
    rows: [
      { name: title, subtitle: say('臨時群組', '临时群组', 'Temporary group'), icon: 'Users' as const },
      ...room.members.map(member => ({
        name: `${member.platform === 'Browser' ? say('瀏覽器', '浏览器', 'Browser') : member.platform} #${member.number}`,
        subtitle: title,
        icon: 'Smartphone' as const,
      })),
    ],
  }
})
const search = computed(() => query.value.trim().toLocaleLowerCase())
const rows = computed(() => {
  const matched = new Set(matches.value)
  return sets.value[scope.value].filter(device => !search.value
    || `${displayName(device)} ${device.username}`.toLocaleLowerCase().includes(search.value)
    || matched.has(device.userId))
})
const groupRows = computed(() => scope.value === 'favorites' ? [] :
  browserGroup.value?.rows.filter(row => row.name.toLocaleLowerCase().includes(search.value)) ?? [])
const tabs = computed(() => [
  { key: 'nearby' as const, name: t('s12'), hint: t('s38'), empty: t('s44') },
  { key: 'favorites' as const, name: t('s13'), hint: t('s39'), empty: t('s43') },
  { key: 'history' as const, name: say('全部裝置', '全部设备', 'All devices'), hint: t('s40'), empty: t('s42') },
])
const tab = computed(() => tabs.value.find(tab => tab.key === scope.value))
const formats = { phone: 'Smartphone', mobile: 'Smartphone', desktop: 'Monitor', laptop: 'Laptop',
  tablet: 'Tablet', server: 'Server', headless: 'Server', web: 'Globe' } as const
function deviceIcon(device: DeviceEntry) {
  const local = metadata(device)?.type
  const value = local && local !== 'unknown' ? local : (device.deviceType ?? '')
  return Object.hasOwn(formats, value) ? formats[value as keyof typeof formats] : 'MonitorSmartphone'
}

watch(search, (value, _, cleanup) => {
  matches.value = []
  searchError.value = ''
  if (!value) return
  let current = true
  const timer = setTimeout(async () => {
    try {
      const result = await desktop.searchDeviceFiles(value)
      if (current) matches.value = result
    } catch (error) {
      if (current) searchError.value = String(error)
    }
  }, 160)
  cleanup(() => {
    current = false
    clearTimeout(timer)
  })
})

// A fresh native snapshot includes the committed metadata. Drop temporary
// updates once the snapshot has caught up to avoid masking subsequent edits.
watch(known, devices => {
  for (const device of devices) {
    const overlay = overrides.value[device.userId]
    const current = device.metadata
    if (overlay && current && overlay.alias === current.alias && overlay.type === current.type
      && overlay.favorite === current.favorite) delete overrides.value[device.userId]
  }
})

async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  status.value = ''
  try {
    emit('view', await desktop.rediscover())
    status.value = say('已重新搜尋，裝置狀態會持續更新。', '已重新搜索，设备状态会持续更新。', 'Discovery requested. Device status continues to update.')
  } catch (error) {
    status.value = `${say('搜尋失敗：', '搜索失败：', 'Discovery failed: ')}${error}`
  } finally {
    refreshing.value = false
  }
}

async function openConnect() {
  address.value = ''
  connectError.value = ''
  connectDialog.value?.showModal()
  await nextTick()
  connectInput.value?.focus()
}

async function connect() {
  if (connecting.value || !address.value) return
  connecting.value = true
  connectError.value = ''
  try {
    const view = await desktop.discover(address.value)
    emit('view', view)
    if (connectDialog.value?.open) {
      if (view.discoveredPeerId) emit('select', view.discoveredPeerId)
      connectDialog.value.close()
    }
  } catch (error) {
    connectError.value = String(error)
  } finally {
    connecting.value = false
  }
}

async function changeTrust(action: 'pair' | 'auto' | 'revoke') {
  const device = currentDetails.value
  if (!device || editing.value) return
  editing.value = true
  editError.value = ''
  try {
    if (action === 'pair') await desktop.pair(device.userId)
    else if (action === 'revoke') await desktop.setTrust(device.userId, undefined, true)
    else await desktop.setTrust(device.userId, !device.trust.autoReceive)
    emit('view', await desktop.snapshot())
  } catch (error) {
    editError.value = String(error)
  } finally {
    editing.value = false
  }
}

watch([() => props.inboxGrants, () => details.value?.userId], async ([enabled, id], _, cleanup) => {
  agentGrant.value = undefined
  if (!enabled || !id?.startsWith('localsend:')) return
  let current = true
  cleanup(() => { current = false })
  try {
    const granted = await desktop.inboxGrant('device', id)
    if (current) agentGrant.value = granted
  } catch (error) {
    if (current) editError.value = String(error)
  }
})

async function setDeviceGrant(event: Event) {
  const id = details.value?.userId
  if (!id || editing.value) return
  const input = event.target as HTMLInputElement
  editing.value = true
  editError.value = ''
  try { agentGrant.value = await desktop.inboxGrant('device', id, input.checked) }
  catch (error) { editError.value = String(error); input.checked = agentGrant.value === true }
  finally { editing.value = false }
}

function edit(device: DeviceEntry) {
  if (editing.value) return
  details.value = device
  alias.value = metadata(device)?.alias ?? ''
  type.value = metadata(device)?.type ?? 'unknown'
  editError.value = ''
  detailsDialog.value?.showModal()
}

async function saveDetails() {
  const device = details.value
  if (!device || editing.value) return
  editing.value = true
  editError.value = ''
  try {
    overrides.value[device.userId] = await desktop.editDevice(device.userId, { alias: alias.value, deviceType: type.value })
    detailsDialog.value?.close()
  } catch (error) {
    editError.value = String(error)
  } finally {
    editing.value = false
  }
}

async function favorite(device: DeviceEntry) {
  const id = device.userId
  if (pending.value.has(id)) return
  pending.value.add(id)
  try {
    overrides.value[id] = await desktop.editDevice(id, { favorite: !metadata(device)?.favorite })
  } catch (error) {
    status.value = String(error)
  } finally {
    pending.value.delete(id)
  }
}

defineExpose({ openConnect, edit })
const copyStatus = ref('')
async function copyEndpoint(endpoint: string) {
  try {
    await desktop.copyText(endpoint)
    copyStatus.value = say('已複製', '已复制', 'Copied')
  } catch {
    copyStatus.value = say('複製失敗，請重試', '复制失败，请重试', 'Copy failed. Try again.')
  }
}
</script>

<template>
  <div class="device-sidebar">
    <div class="search-container">
      <div class="search-input-wrapper">
        <ShellIcon name="Search" />
        <input v-model="query" class="search-input" type="search" maxlength="256"
          :placeholder="say('搜尋裝置 / 檔案', '搜索设备 / 文件', 'Search devices / files')"
          :aria-label="say('搜尋裝置 / 檔案', '搜索设备 / 文件', 'Search devices / files')">
        <button id="btn-toggle-sidebar" type="button" :title="say('收合側欄', '折叠侧栏', 'Collapse sidebar')" @click="emit('collapse')">
          <ShellIcon name="ChevronsLeft" />
        </button>
      </div>
    </div>
    <div class="tabs-container">
      <button class="tab active" type="button" aria-pressed="true">{{ t('s10') }}</button>
    </div>
    <div id="friends-list-container" class="list-container">
      <div class="device-scopes" v-smooth-tabs>
        <button v-for="item in tabs" :key="item.key" type="button" :data-device-scope="item.key"
          :aria-pressed="scope === item.key" @click="scope = item.key">
          {{ item.name }} {{ sets[item.key].length + (item.key !== 'favorites' && browserGroup ? 1 : 0) }}
        </button>
      </div>
      <p id="ll-device-refresh-status" role="status" class="ll-device-refresh-status" :hidden="!status && !searchError">{{ searchError || status }}</p>
      <div class="device-actions">
        <button id="btn-add-friend" type="button" @click="openConnect">{{ t('s15') }}</button>
        <button id="btn-all-friends" type="button" @click="emit('history')">{{ t('s16') }}</button>
        <button type="button" data-phone-share class="ll-device-refresh" :title="t('s22')" :aria-label="t('s22')" @click="emit('share')">
          <ShellIcon name="QrCode" />
        </button>
        <button type="button" data-device-refresh class="ll-device-refresh" :title="say('重新搜尋裝置', '刷新设备', 'Refresh devices')"
          :aria-label="say('重新搜尋裝置', '刷新设备', 'Refresh devices')" :aria-busy="refreshing" :disabled="refreshing" @click="refresh">
          <ShellIcon name="RefreshCw" />
        </button>
      </div>
      <p class="device-hint">{{ tab?.hint }}</p>
      <div v-if="groupRows.length" class="ll-group-members">
        <button v-for="(row, index) in groupRows" :key="index" class="list-row" type="button" @click="emit('select', browserGroup!.id)">
          <span class="avatar avatar-md list-row-avatar"><ShellIcon :name="row.icon" /></span>
          <span class="list-row-info"><span class="list-row-title">{{ row.name }}</span><span class="list-row-subtitle">{{ row.subtitle }}</span></span>
        </button>
      </div>
      <div v-for="device in rows" :key="device.userId" class="ll-device-row" :class="{ 'is-selected': activeId === device.userId }">
        <button class="list-row" :class="{ active: activeId === device.userId }" :data-id="device.userId"
          :aria-pressed="activeId === device.userId" type="button" @click="emit('select', device.userId)" @contextmenu.prevent="edit(device)">
          <span class="avatar avatar-md list-row-avatar" style="position:relative">
            <ShellIcon :name="deviceIcon(device)" />
            <span class="status-indicator orbit-presence-badge" :class="isNearby(device) ? 'online' : 'offline'"
              :title="isNearby(device) ? say('在線', '在线', 'Online') : say('離線', '离线', 'Offline')">
              <svg class="orbit-presence-glyph" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="5.5" :fill="isNearby(device) ? 'currentColor' : 'none'"
                  stroke="currentColor" stroke-width="2" />
              </svg>
            </span>
          </span>
          <span class="list-row-info">
            <span class="list-row-title">{{ displayName(device) }}</span>
            <span class="list-row-subtitle">{{ device.localLinkClient ? 'LocalLink' : say('相容 LocalSend', '兼容 LocalSend', 'LocalSend compatible') }}</span>
          </span>
        </button>
        <button type="button" class="device-favorite" :data-favorite-id="device.userId" :aria-pressed="Boolean(metadata(device)?.favorite)"
          :aria-label="metadata(device)?.favorite ? say('取消收藏', '取消收藏', 'Remove favorite') : say('收藏裝置', '收藏设备', 'Favorite device')"
          :disabled="pending.has(device.userId)" @click="favorite(device)"><ShellIcon name="Star" /></button>
      </div>
      <div v-if="!rows.length && !groupRows.length" class="device-empty">{{ search ? t('s41') : tab?.empty }}</div>
    </div>

    <dialog id="ll-connect-dialog" ref="connectDialog" class="ll-connect-dialog" @close="copyStatus = ''">
      <form @submit.prevent="connect">
        <button type="button" class="ll-dialog-close" :aria-label="say('關閉', '关闭', 'Close')" @click="connectDialog?.close()">×</button>
        <h2>{{ t('s15') }}</h2>
        <label for="ll-device-address">{{ say('裝置 IP 位址', '设备 IP 地址', 'Device IP address') }}</label>
        <input id="ll-device-address" ref="connectInput" v-model.trim="address" placeholder="192.168.1.10:53317" required autocomplete="off" spellcheck="false">
        <p id="ll-connect-error" role="status">{{ connecting ? say('正在尋找裝置…', '正在查找设备…', 'Looking for device…') : connectError }}</p>
        <button id="ll-connect-submit" class="ll-send" :disabled="connecting">{{ say('尋找裝置', '查找设备', 'Find device') }}</button>
        <section v-if="view.shareAddresses.length" class="ll-connect-addresses">
          <h3>{{ say('本機連線位址', '本机连接地址', 'This computer’s connection addresses') }}</h3>
          <div v-for="ip in view.shareAddresses" :key="ip">
            <code class="selectable">{{ ip }}:{{ view.port }}</code>
            <button type="button" @click="copyEndpoint(`${ip}:${view.port}`)">{{ say('複製', '复制', 'Copy') }}</button>
          </div>
          <p role="status">{{ copyStatus }}</p>
        </section>
      </form>
    </dialog>

    <dialog id="ll-device-details" ref="detailsDialog" class="ll-connect-dialog">
      <form @submit.prevent="saveDetails">
        <h2>{{ t('s30') }}</h2>
        <p>{{ details?.username }}</p>
        <label for="device-alias">{{ t('s31') }}</label>
        <input id="device-alias" v-model="alias" maxlength="64">
        <label for="device-type">{{ t('s32') }}</label>
        <select class="shell-select" id="device-type" v-model="type">
          <option value="unknown">{{ t('s33') }}</option>
          <option value="phone">{{ t('s34') }}</option>
          <option value="desktop">{{ t('s35') }}</option>
          <option value="laptop">{{ t('s36') }}</option>
          <option value="tablet">{{ t('s37') }}</option>
        </select>
        <section v-if="currentDetails?.localLinkClient" class="ll-device-trust">
          <h3>{{ say('裝置信任', '设备信任', 'Device trust') }}</h3>
          <button v-if="!currentDetails.trust.paired" type="button" :disabled="editing || !isNearby(currentDetails)" @click="changeTrust('pair')">
            {{ say('配對裝置', '配对设备', 'Pair device') }}
          </button>
          <template v-else>
            <label><input type="checkbox" :checked="currentDetails.trust.autoReceive" :disabled="editing" @change="changeTrust('auto')">
              {{ say('自動接收', '自动接收', 'Receive automatically') }}</label>
            <button type="button" :disabled="editing" @click="changeTrust('revoke')">{{ say('移除信任', '移除信任', 'Remove trust') }}</button>
          </template>
        </section>
        <label v-if="inboxGrants && currentDetails?.userId.startsWith('localsend:')">
          <input id="ll-agent-device" type="checkbox" :checked="agentGrant === true"
            :disabled="editing || agentGrant === undefined" @change="setDeviceGrant">
          {{ say('允許 MCP 讀取此裝置的已驗證收件', '允许 MCP 读取此设备的已验证收件', 'Allow MCP to read authenticated items from this device') }}
        </label>
        <p role="alert">{{ editError }}</p>
        <div class="ll-device-actions">
          <button type="button" :disabled="editing" @click="detailsDialog?.close()">{{ t('s28') }}</button>
          <button type="submit" class="ll-primary-button" :disabled="editing">{{ t('s29') }}</button>
        </div>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.device-sidebar { display:flex; flex-direction:column; height:100%; min-height:0; }
.search-container { padding:16px 16px 8px; }
.search-input-wrapper { position:relative; display:flex; align-items:center; }
.search-input-wrapper > svg { position:absolute; left:12px; width:16px; color:var(--text-muted); }
.search-input { width:100%; padding:8px 12px 8px 36px; border-radius:8px; border:1px solid var(--border-subtle); background:var(--bg-surface); color:var(--text-primary); }
#btn-toggle-sidebar { background:transparent; border:none; color:var(--text-muted); padding:4px; margin-left:4px; flex-shrink:0; }
#btn-toggle-sidebar svg { width:18px; height:18px; }
.tabs-container { display:flex; padding:0 var(--spacing-md); margin-bottom:var(--spacing-md); gap:16px; }
.tab { flex:1; text-align:center; padding:12px 4px; border:none; border-bottom:3px solid var(--accent-primary); font-weight:600; color:var(--text-primary); background:transparent; }
.list-container { flex:1; overflow-y:auto; }
.device-scopes,.device-actions { display:flex; padding:0 16px 12px; }
.device-scopes { gap:6px; flex-wrap:wrap; }
.device-scopes button { padding:7px 10px; border-radius:8px; border:1px solid var(--border-subtle); color:var(--text-primary); background:transparent; }
.device-scopes button[aria-pressed="true"] { background:var(--bg-hover); }
.device-actions { align-items:center; justify-content:space-between; gap:8px; }
#btn-add-friend { color:var(--accent-primary); }
#btn-all-friends { color:var(--text-muted); }
.device-hint { padding:0 16px 12px; font-size:12px; color:var(--text-muted); line-height:1.6; }
.device-empty { padding:24px 16px; color:var(--text-muted); font-size:13px; }
.ll-device-row > .list-row { flex:1; min-width:0; text-align:left; }
.device-favorite { padding:8px; color:var(--accent-primary); }
.device-favorite svg { width:18px; height:18px; }
.orbit-presence-badge { position:absolute; bottom:-1px; right:-1px; display:flex; align-items:center; justify-content:center;
  border-radius:50%; background:var(--bg-surface); padding:1.5px; box-sizing:content-box; pointer-events:none; }
.orbit-presence-glyph { display:block; width:12px; height:12px; }
.orbit-presence-badge.online { color:var(--presence-online); }
.orbit-presence-badge.offline { color:var(--presence-offline); }
.device-favorite[aria-pressed="true"] svg { fill:currentColor; }
</style>
