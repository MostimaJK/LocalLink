import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export type Locale = 'en' | 'zh-Hans' | 'zh-Hant'
export type Settings = Record<string, unknown>
export interface ShellPreferences {
  settings?: Settings
  networkSettings?: Settings
  uiState?: Settings
  'locallink.language'?: Locale
  'locallink.largeTransferGB'?: number
  'locallink.runInBackground'?: boolean
  'locallink.openAfterReceive'?: boolean
  'locallink.transferNotifications'?: boolean
  'agent.enabled'?: boolean
  'agent.attachments'?: boolean
}

export interface ShellBootstrap {
  platform: string
  version: string
  preferences: ShellPreferences
}

export type WindowAction = 'minimize' | 'toggleMaximize' | 'close' | 'startDragging'

type ElectronShell = {
  platform: string
  getAppVersion: () => string
  dbGetSetting: (key: string, fallback: unknown) => unknown
  dbSetSetting: (key: string, value: unknown) => void
  invoke?: (event: string, ...args: unknown[]) => Promise<unknown>
  sendSync?: (event: string) => WindowState | undefined
  send: (event: 'window-controls', action: 'minimize' | 'maximize' | 'close') => void
}

const electron = (window as Window & { orbitAPI?: ElectronShell }).orbitAPI
const hasElectronShell = electron && typeof electron.dbGetSetting === 'function' && typeof electron.getAppVersion === 'function'

function objectSetting(key: string): Settings | undefined {
  const value = electron?.dbGetSetting(key, undefined)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Settings : undefined
}

export async function readShellBootstrap(): Promise<ShellBootstrap> {
  if (!hasElectronShell) return invoke('shell_bootstrap')
  const language = electron.dbGetSetting('locallink.language', 'en')
  const limit = electron.dbGetSetting('locallink.largeTransferGB', undefined)
  return {
    platform: electron.platform,
    version: electron.getAppVersion(),
    preferences: {
      settings: objectSetting('settings'),
      networkSettings: objectSetting('networkSettings'),
      uiState: objectSetting('uiState'),
      'locallink.language': language === 'zh-Hans' || language === 'zh-Hant' ? language : 'en',
      'locallink.largeTransferGB': typeof limit === 'number' ? limit : undefined,
      'locallink.runInBackground': electron.dbGetSetting('locallink.runInBackground', false) === true,
      'locallink.openAfterReceive': electron.dbGetSetting('locallink.openAfterReceive', false) === true,
      'locallink.transferNotifications': electron.dbGetSetting('locallink.transferNotifications', true) !== false,
    },
  }
}

export async function saveShellPreference<K extends keyof ShellPreferences>(key: K, value: NonNullable<ShellPreferences[K]>): Promise<void> {
  if (hasElectronShell) {
    electron.dbSetSetting(key, value)
    return
  }
  await invoke('save_shell_preference', { key, value })
}

export async function controlWindow(action: WindowAction): Promise<void> {
  if (hasElectronShell) {
    if (action !== 'startDragging') electron.send('window-controls', action === 'toggleMaximize' ? 'maximize' : action)
    return
  }
  await invoke('shell_window_control', { action })
}

type WindowState = { maximized: boolean }
type TransferNotice = { name: string; status: string } | { success: number; total: number; failed: boolean }
type DesktopEvents = {
  'locallink-window-state': WindowState
  'locallink-transfer-notice': TransferNotice
  'locallink-desktop-error': string
}

export function readWindowState(): Promise<WindowState> {
  return hasElectronShell
    ? Promise.resolve(electron.sendSync?.('locallink-window-state') ?? { maximized: false })
    : invoke('shell_window_state')
}

export function listenToDesktop<K extends keyof DesktopEvents>(event: K, callback: (payload: DesktopEvents[K]) => void): Promise<UnlistenFn> {
  if (hasElectronShell) return Promise.resolve(() => {})
  return listen<DesktopEvents[K]>(event, message => callback(message.payload))
}

export async function configureLoginStart(enabled?: boolean): Promise<boolean> {
  if (hasElectronShell) {
    return await electron.invoke?.('ll-login-start', ...(enabled === undefined ? [] : [enabled])) === true
  }
  return invoke('login_start_preference', { enabled })
}
