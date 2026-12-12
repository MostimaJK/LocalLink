import { computed, createApp, h, reactive, ref } from 'vue'
import DesktopFrame from '../../src/shell/DesktopFrame.vue'
import DeviceSidebar from '../../src/shell/DeviceSidebar.vue'
import DeviceConversation from '../../src/shell/DeviceConversation.vue'
import { desktop } from '../../src/desktop'
import { readShellBootstrap } from '../../src/shell/bridge'

const bootstrap = reactive(await readShellBootstrap())
const view = ref(await desktop.snapshot())
const activeId = ref('')
const collapsed = ref(false)
const selected = computed(() => view.value.devices?.find(device => device.userId === activeId.value))
const app = createApp({
  render() {
    return h(DesktopFrame, { bootstrap, sidebarCollapsed: collapsed.value }, {
      navigation: () => h('button', { id: 'test-navigation', onClick: () => { collapsed.value = false } }, 'Show devices'),
      devices: () => h(DeviceSidebar, {
        view: view.value,
        locale: bootstrap.preferences['locallink.language'] ?? 'en',
        activeId: activeId.value,
        onSelect: id => { activeId.value = id },
        onView: updated => { view.value = updated },
        onShare: () => { activeId.value = 'sharing' },
        onHistory: () => { activeId.value = 'history' },
        onCollapse: () => { collapsed.value = true },
      }),
      conversation: () => [
        h('span', { id: 'test-conversation', hidden: selected.value !== undefined }, activeId.value),
        selected.value ? h(DeviceConversation, {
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
