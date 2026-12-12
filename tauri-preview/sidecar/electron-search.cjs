'use strict';

const fs = require('node:fs');
const path = require('node:path');

exports.open = function open(db, settings, desktop, dataDir) {
  const finder = require(path.join(desktop, 'lib/local-search.cjs'));
  const { createEngine } = require(path.join(desktop, 'lib/bundled-everything.cjs'));
  const es = path.join(desktop, 'vendor/everything-es/es.exe');
  const engineFile = path.join(desktop, 'vendor/everything-engine/Everything.exe');
  const engine = createEngine(engineFile, path.join(dataDir, 'search-index'));
  db.exec('CREATE TABLE IF NOT EXISTS local_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const get = db.prepare('SELECT value FROM local_settings WHERE key=?');
  const put = db.prepare('INSERT INTO local_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  let searchFolder = get.get('searchFolder')?.value || settings.get('search.manualFolder') || '';
  let useIndex = (get.get('searchIndex')?.value ?? String(settings.get('search.useIndex') !== false)) === 'true';
  let results = new Set();

  return {
    snapshot: () => ({ searchFolder, searchIndex: useIndex }),
    stop: engine.stop,
    async dispatch(method, args) {
      switch (method) {
        case 'search_folder': {
          const directory = await fs.promises.realpath(args.path);
          if (!(await fs.promises.stat(directory)).isDirectory()) throw new Error('Choose a search folder');
          put.run('searchFolder', directory);
          searchFolder = directory;
          results.clear();
          return directory;
        }
        case 'search_index': {
          if (typeof args.enabled !== 'boolean') throw new Error('Invalid search preference');
          put.run('searchIndex', String(args.enabled));
          useIndex = args.enabled;
          results.clear();
          if (!useIndex) engine.stop();
          return null;
        }
        case 'search': {
          if (typeof args.query !== 'string') throw new Error('Enter a filename');
          results.clear();
          const backend = process.platform === 'win32' && useIndex && fs.existsSync(es) ? { command: es, engine } : null;
          const result = await finder.search(searchFolder, args.query, backend);
          results = new Set(result.results.map(file => file.path));
          return result;
        }
        case 'authorize_search_result':
          if (!results.has(args.path)) throw new Error('Search for this item again');
          return (await finder.validate(searchFolder, args.path, true)).path;
        default:
          throw new Error('Unknown search command');
      }
    },
  };
};
