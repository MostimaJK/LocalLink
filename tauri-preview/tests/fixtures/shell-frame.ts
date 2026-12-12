import { computed, createApp, h, reactive, ref } from 'vue'
import DesktopFrame from '../../src/shell/DesktopFrame.vue'
import DeviceSidebar from '../../src/shell/DeviceSidebar.vue'
import DeviceConversation from '../../src/shell/DeviceConversation.vue'
import TransferCenter from '../../src/shell/TransferCenter.vue'
import { desktop } from '../../src/desktop'
import { readShellBootstrap } from '../../src/shell/bridge'

const bootstrap = reactive(await readShellBootstrap())
const view = ref(await desktop.snapshot())
const activeId = ref('')
const collapsed = ref(false)
const center = ref<'tasks' | 'received' | 'history'>()
const historyPeer = ref('')
const selected = computed(() => view.value.devices?.find(device => device.userId === activeId.value))
const app = createApp({
  render() {
    return h(DesktopFrame, { bootstrap, sidebarCollapsed: collapsed.value }, {
      navigation: () => [
        h('button', { id: 'test-navigation', onClick: () => { collapsed.value = false } }, 'Show devices'),
        h('button', { id: 'test-tasks', onClick: () => { center.value = 'tasks' } }, 'Transfers'),
        h('button', { id: 'test-received', onClick: () => { center.value = 'received' } }, 'Received'),
      ],
      devices: () => h(DeviceSidebar, {
        view: view.value,
        locale: bootstrap.preferences['locallink.language'] ?? 'en',
        activeId: activeId.value,
        onSelect: id => { activeId.value = id; center.value = undefined },
        onView: updated => { view.value = updated },
        onShare: () => { activeId.value = 'sharing' },
        onHistory: () => { historyPeer.value = ''; center.value = 'history' },
        onCollapse: () => { collapsed.value = true },
      }),
      conversation: () => [
        h('span', { id: 'test-conversation', hidden: selected.value !== undefined }, activeId.value),
        center.value ? h(TransferCenter, {
          mode: center.value,
          locale: bootstrap.preferences['locallink.language'] ?? 'en',
          devices: view.value.devices ?? [],
          recent: view.value.transfers,
          historyPeer: historyPeer.value,
          onDevice: id => { activeId.value = id; center.value = undefined },
          onHistory: id => { historyPeer.value = id; center.value = 'history' },
          onChanged: async () => { view.value = await desktop.snapshot() },
        }) : selected.value ? h(DeviceConversation, {
          peer: selected.value,
          locale: bootstrap.preferences['locallink.language'] ?? 'en',
          transfers: view.value.transfers,
          offers: view.value.offers,
          onChanged: async () => { view.value = await desktop.snapshot() },
        }) : null,
      ],
    })
  },
})
app.mount('#app')
document.addEventListener('test-redesign', () => {
  if (bootstrap.preferences.settings) {
    bootstrap.preferences.settings.newUI = true
    bootstrap.preferences.settings.theme = 'dark'
  }
})
