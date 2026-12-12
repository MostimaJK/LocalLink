export interface SearchResult { name: string; path: string; kind: 'file' | 'folder' }
export interface HistoryCounts { total: number; incoming: number; outgoing: number }
export interface DeviceMetadata {
  alias?: string | null
  type?: string | null
  favorite?: boolean
}

export interface DeviceEntry {
  userId: string
  username: string
  ip: string
  deviceType?: string | null
  nearby?: boolean
  manualEndpoint?: boolean
  localLinkClient: boolean
  trust: { paired?: boolean; autoReceive?: boolean }
  metadata?: DeviceMetadata
}

export interface SharedBrowserFile {
  id: string
  name: string
  time?: number
  size: number
  sender?: number
  ready?: boolean
  saved?: boolean
  saveFailed?: boolean
  host?: boolean
}

export interface BrowserShare {
  roomId: string
  url: string | null
  code: string | null
  pairedCount: number
  multiple?: boolean
  paired?: boolean
  files?: SharedBrowserFile[]
  sharedFiles?: SharedBrowserFile[]
  members?: { number: number; platform: string }[]
  messages: { id: string; sender: number; text: string; time?: number }[]
}

import { invoke as invokeTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface TransferRecord {
  id: string
  peerId?: string
  name: string
  bytes?: number
  size?: number
  rate?: number
  startedAt?: number
  direction: string
  status: string
  kind?: string
  legacy?: boolean
  text?: string
  path?: string | null
  error?: string | null
  batchId?: string
  batchCount?: number
  fileRemoved?: boolean
}

export interface TransferFilters {
  query?: string
  peerId?: string
  direction?: 'incoming' | 'outgoing'
  statuses?: string[]
  from?: number
  to?: number
  filesOnly?: boolean
  kind?: 'image' | 'text' | 'archive'
  offset?: number
}

export interface TransferPage { records: TransferRecord[]; more: boolean }

export interface TransferOffer {
  id: string
  kind: 'pair' | 'receive'
  peerId?: string
  fingerprint?: string
  alias: string
  ip?: string
  total?: number
  freeBytes?: number
  largeThreshold?: number | null
  mayRemember?: boolean
  files: { name: string; size: number; preview?: string | null }[]
}

export interface PreviewSnapshot {
  alias: string
  port: number
  receiveDir: string
  warning: string
  searchFolder: string
  searchIndex: boolean
  update: { checked: boolean; version?: string; size?: number; downloaded?: number; ready: boolean; downloading: boolean; error?: string }
  shareTls: boolean
  shareAddresses: string[]
  share: BrowserShare | null
  profileImported: boolean
  restartRequired: boolean
  peers: DeviceEntry[]
  devices?: DeviceEntry[]
  discoveredPeerId?: string
  offers: TransferOffer[]
  transfers: TransferRecord[]
  jobs: { id: string; state: string; error?: string }[]
}

export interface PreviewDesktop {
  startShare(address: string, allowHttp: boolean, multiple: boolean): Promise<PreviewSnapshot>
  stopShare(): Promise<PreviewSnapshot>
  shareAdd(roomId: string, paths: string[]): Promise<unknown>
  shareRetrySave(roomId: string, id: string): Promise<boolean>
  shareMessage(roomId: string, text: string): Promise<boolean>
  importProfile(): Promise<{ transfers: number; restartRequired: boolean } | null>
  deviceHistory(filters: { peerId: string; from?: number; to?: number; expected?: HistoryCounts }): Promise<HistoryCounts & { changed?: boolean; deleted?: number }>
  openReceivedFolder(): Promise<void>
  changeReceiveDirectory(path?: string): Promise<string | null>
  chooseSearchFolder(): Promise<string | null>
  setSearchIndex(enabled: boolean): Promise<void>
  searchLocal(query: string): Promise<{ results: SearchResult[]; engine: string; partial: boolean }>
  selectSearchResult(path: string): Promise<string[]>
  canUpdate: boolean
  checkUpdate(): Promise<PreviewSnapshot>
  downloadUpdate(): Promise<void>
  applyUpdate(): Promise<void>
  snapshot(): Promise<PreviewSnapshot>
  rediscover(): Promise<PreviewSnapshot>
  discover(address: string): Promise<PreviewSnapshot>
  editDevice(peerId: string, patch: { alias?: string; deviceType?: string; favorite?: boolean }): Promise<DeviceMetadata>
  searchDeviceFiles(query: string): Promise<string[]>
  pickFolder(): Promise<string[]>
  pickFiles(): Promise<string[]>
  sendText(peerId: string, text: string): Promise<string>
  pair(peerId: string): Promise<string>
  setTrust(peerId: string, autoReceive?: boolean, revoke?: boolean): Promise<void>
  sendFiles(peerId: string, paths: string[]): Promise<string>
  decide(id: string, accept: boolean, remember?: boolean): Promise<void>
  conversationRecords(peerId: string, query: string, offset: number): Promise<{ records: TransferRecord[]; more: boolean }>
  openTransferFile(id: string, reveal: boolean): Promise<void>
  transferRows(filters: TransferFilters): Promise<TransferPage>
  removeTransferRecord(id: string): Promise<void>
  readonly hasInboxMcp: boolean
  inboxScope(mode?: InboxScopeMode): Promise<{ mode: InboxScopeMode; folder?: string | null }>
  inboxMcpConfig(): Promise<{ mcpServers: Record<string, { command: string; args: string[] }> }>
  inboxGrant(scope: 'item' | 'device', id: string, grant?: boolean): Promise<boolean>
  previewTransferFile(id: string): Promise<string>
  copyTransferImage(id: string): Promise<boolean>
  copyText(text: string): Promise<void>
  clipboardFileSelection(): Promise<string[]>
  sendPastedImage(peerId: string, file: File): Promise<string>
  recycleReceivedFiles(ids: string[]): Promise<{ cancelled?: boolean; count: number; errors: string[] }>
  retry(id: string): Promise<string>
  cancel(id: string): Promise<boolean>
  onFilesDropped(callback: (paths: string[]) => void): Promise<() => void>
}

export type InboxScopeMode = 'off' | 'folder' | 'all'

type ElectronPreview = {
  previewCall<T>(command: string, args?: Record<string, unknown>): Promise<T>
  onFilesDropped(callback: (paths: string[]) => void): () => void
}
const electron = (window as Window & { orbitAPI?: ElectronPreview }).orbitAPI
const invoke = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  electron?.previewCall ? electron.previewCall<T>(command, args) : invokeTauri<T>(command, args)

export const desktop: PreviewDesktop = {
  startShare: (address, allowHttp, multiple) => invoke('start_share', { address, allowHttp, multiple }),
  stopShare: () => invoke('stop_share'),
  shareAdd: (roomId, paths) => invoke('share_add', { roomId, paths }),
  shareRetrySave: (roomId, id) => invoke('share_retry_save', { roomId, id }),
  shareMessage: (roomId, text) => invoke('share_message', { roomId, text }),
  importProfile: () => invoke('import_profile'),
  deviceHistory: filters => invoke('device_history', { filters }),
  openReceivedFolder: () => invoke('open_received_folder'),
  changeReceiveDirectory: path => invoke('change_receive_directory', { path }),
  chooseSearchFolder: () => invoke('choose_search_folder'),
  setSearchIndex: enabled => invoke('set_search_index', { enabled }),
  searchLocal: query => invoke('search_local', { query }),
  selectSearchResult: path => invoke('select_search_result', { path }),
  canUpdate: !electron?.previewCall,
  checkUpdate: () => invoke('check_update'),
  downloadUpdate: () => invoke('download_update'),
  applyUpdate: () => invoke('apply_update'),
  snapshot: () => invoke('snapshot'),
  rediscover: () => invoke('rediscover'),
  discover: address => invoke('discover', { address }),
  editDevice: (peerId, patch) => invoke('edit_device', { peerId, patch }),
  searchDeviceFiles: query => invoke('search_device_files', { query }),
  pickFolder: () => invoke('pick_folder'),
  pickFiles: () => invoke('pick_files'),
  sendText: (peerId, text) => invoke('send_text', { peerId, text }),
  pair: peerId => invoke('pair', { peerId }),
  setTrust: (peerId, autoReceive, revoke) => invoke('set_trust', { peerId, autoReceive, revoke }),
  sendFiles: (peerId, paths) => invoke('send_files', { peerId, paths }),
  decide: (id, accept, remember) => invoke('decide', { id, accept, remember }),
  conversationRecords: (peerId, query, offset) => invoke('conversation_records', { peerId, query, offset }),
  openTransferFile: (id, reveal) => invoke('open_transfer_file', { id, reveal }),
  transferRows: filters => invoke('transfer_rows', { filters }),
  removeTransferRecord: id => invoke('remove_transfer_record', { id }),
  hasInboxMcp: !electron?.previewCall,
  inboxScope: mode => invoke('inbox_scope', { mode }),
  inboxMcpConfig: () => invoke('inbox_mcp_config'),
  inboxGrant: (scope, id, grant) => invoke('inbox_grant', { scope, id, grant }),
  previewTransferFile: id => invoke('preview_transfer_file', { id }),
  copyTransferImage: id => invoke('copy_transfer_image', { id }),
  copyText: text => electron?.previewCall ? navigator.clipboard.writeText(text) : invoke('copy_clipboard_text', { text }),
  clipboardFileSelection: () => electron?.previewCall ? Promise.resolve([]) : invoke('clipboard_file_selection'),
  sendPastedImage: async (peerId, file) => {
    const bytes = await file.arrayBuffer()
    if (electron?.previewCall) return invoke('send_pasted_image', { peerId, mime: file.type, bytes: new Uint8Array(bytes) })
    return invokeTauri('send_pasted_image', bytes, {
      headers: { 'x-locallink-peer': peerId, 'x-locallink-image': file.type },
    })
  },
  recycleReceivedFiles: ids => invoke('recycle_received_files', { ids }),
  retry: id => invoke('retry', { id }),
  cancel: id => invoke('cancel', { id }),
  onFilesDropped: async callback => electron?.previewCall
    ? electron.onFilesDropped(callback)
    : listen<string[]>('preview-files-dropped', event => callback(event.payload)),
}
