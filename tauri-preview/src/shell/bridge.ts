import { invoke } from '@tauri-apps/api/core'

export type Locale = 'en' | 'zh-Hans' | 'zh-Hant'
export type Settings = Record<string, unknown>
export interface ShellPreferences {
  settings?: Settings
  networkSettings?: Settings
  uiState?: Settings
  'locallink.language'?: Locale
  'locallink.largeTransferGB'?: number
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
