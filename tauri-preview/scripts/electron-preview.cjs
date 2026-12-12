'use strict';

// Explicit development entry point. The stable Electron app keeps its existing entry point.
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');

const root = path.resolve(__dirname, '..');
const profileArg = process.argv.find(arg => arg.startsWith('--preview-profile='));
const profile = profileArg
  ? path.resolve(profileArg.slice('--preview-profile='.length))
  : path.join(app.getPath('appData'), 'LocalLink-electron-vue-preview');
app.setPath('userData', profile);

let window, worker, selected = new Set();
let sequence = 0;
const pending = new Map();

function deliver(command, args = {}) {
  if (!worker || worker.exitCode !== null) throw new Error('The transfer service is stopped');
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('The transfer service stopped responding'));
    }, command === 'import_profile' ? 300000 : 25000);
    pending.set(id, { resolve, reject, timer });
    worker.stdin.write(JSON.stringify({ id, method: command, args }) + '\n', error => {
      if (!error) return;
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    });
  });
}

function remember(paths) {
  selected = new Set(paths);
  return paths;
}

async function select(properties, title) {
  const pick = await dialog.showOpenDialog(window, { properties, title });
  return pick.canceled ? [] : pick.filePaths;
}

function validateSelection(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.some(file => !selected.has(file))) {
    throw new Error('Select the files again before sending');
  }
}

async function flatten(paths) {
  const entries = new Map();
  async function visit(file, folder) {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink()) throw new Error('Symbolic links are not supported');
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(file)) await visit(path.join(file, name), folder);
    } else if (stat.isFile()) {
      const name = path.relative(folder, file).split(path.sep).join('/');
      if (name.length > (entries.get(file)?.length || 0)) entries.set(file, name);
    }
  }
  for (const file of paths) await visit(file, path.dirname(file));
  if (!entries.size) throw new Error('Only empty folders selected');
  return [...entries].map(([file, name]) => ({ path: file, name }));
}

const operations = {
  snapshot: () => deliver('snapshot'),
  rediscover: () => deliver('rediscover'),
  discover: args => deliver('discover', args),
  send_text: args => deliver('send_text', args),
  pair: args => deliver('pair', args),
  set_trust: args => deliver('set_trust', args),
  start_share: args => deliver('start_share', args),
  stop_share: () => deliver('stop_share'),
  share_message: args => deliver('share_message', args),
  device_history: ({ filters }) => deliver('device_history', filters),
  set_search_index: args => deliver('search_index', args),
  search_local: args => deliver('search', args),
  decide: args => deliver('decide', args),
  cancel: args => deliver('cancel', args),
  retry: args => deliver('retry', args),
  pick_files: async () => remember(await select(['openFile', 'multiSelections'])),
  pick_folder: async () => remember(await select(['openDirectory'])),
  send_files: async ({ peerId, paths }) => {
    validateSelection(paths);
    return deliver('send', { peerId, files: await flatten(paths) });
  },
  share_add: async ({ roomId, paths }) => {
    validateSelection(paths);
    if ((await Promise.all(paths.map(file => fs.lstat(file)))).some(stat => !stat.isFile())) {
      throw new Error('Choose files for browser sharing');
    }
    return deliver('share_add', { roomId, paths });
  },
  choose_search_folder: async () => {
    const [folder] = await select(['openDirectory'], 'Choose a search folder');
    return folder ? deliver('search_folder', { path: folder }) : null;
  },
  select_search_result: async ({ path: file }) => remember([await deliver('authorize_search_result', { path: file })]),
  open_received_folder: async () => {
    const { receiveDir } = await deliver('snapshot');
    const failure = await shell.openPath(receiveDir);
    if (failure) throw new Error(failure);
  },
  import_profile: async () => {
    const confirmation = await dialog.showMessageBox(window, {
      type: 'warning',
      message: 'Close LocalLink Electron before importing its profile',
      detail: 'The copy will activate after restart. Use only one client at a time with this identity.',
      buttons: ['Cancel', 'Choose profile folder'],
      defaultId: 0,
      cancelId: 0,
    });
    if (confirmation.response !== 1) return null;
    const [folder] = await select(['openDirectory'], 'Choose Electron profile folder');
    return folder ? deliver('import_profile', { path: folder }) : null;
  },
};

app.whenReady().then(async () => {
  await fs.mkdir(profile, { recursive: true });
  worker = spawn(process.execPath, [path.join(root, 'sidecar/worker.cjs'), profile], {
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '',
      NODE_PATH: path.join(root, 'sidecar/node_modules'),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const lines = readline.createInterface({ input: worker.stdout });
  lines.on('line', line => {
    const reply = JSON.parse(line);
    const job = pending.get(reply.id);
    if (!job) return;
    pending.delete(reply.id);
    clearTimeout(job.timer);
    if (reply.error) job.reject(new Error(reply.error));
    else job.resolve(reply.value);
  });
  worker.on('exit', () => {
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(new Error('The transfer service is stopped'));
    }
    pending.clear();
  });

  window = new BrowserWindow({
    title: 'LocalLink Electron Vue Preview',
    width: 1040,
    height: 720,
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  ipcMain.handle('preview:call', (event, command, args = {}) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        typeof command !== 'string' || !Object.hasOwn(operations, command)) {
      throw new Error('Unknown or unauthorized preview command');
    }
    return operations[command](args);
  });
  ipcMain.handle('preview:dragged-files', (event, paths) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        !Array.isArray(paths) || !paths.every(item => typeof item === 'string' && path.isAbsolute(item))) return;
    window.webContents.send('preview:files-dropped', remember(paths));
  });
  await window.loadFile(path.join(root, '.build/electron-renderer/electron-preview.html'));
}).catch(error => {
  console.error(error);
  app.exit(1);
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => worker?.stdin.end());
