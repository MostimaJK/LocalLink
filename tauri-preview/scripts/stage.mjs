import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const root = fileURLToPath(new URL('../', import.meta.url))
const input = Object.create(null)
async function add(name, source) {
  input[name] = await readFile(source)
}

async function addDirectory(name, source) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const item = path.join(source, entry.name)
    const target = name + '/' + entry.name
    if (entry.isDirectory()) await addDirectory(target, item)
    if (entry.isFile()) await add(target, item)
  }
}

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Staging the preview requires Windows x64 Node.js')
}

await add('node.exe', process.execPath)
const nodeHash = createHash('sha256').update(input['node.exe']).digest('hex')
if (process.version !== 'v24.19.0' || nodeHash !== '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237') {
  throw new Error('Use the official Windows x64 Node.js 24.19.0 executable from nodejs.org')
}
await add('NODE-LICENSE.txt', path.join(root, 'sidecar/NODE-LICENSE.txt'))
await add('LocalLink-LICENSE.txt', path.join(root, '../LICENSE'))
await add('worker.cjs', path.join(root, 'sidecar/worker.cjs'))
await add('profile.cjs', path.join(root, 'sidecar/profile.cjs'))
await add('portable-update.cjs', path.join(root, 'sidecar/portable-update.cjs'))
for (const file of ['localsend.js', 'routes.js', 'bandwidth.js', 'receive-file.js']) {
  const relative = 'desktop/src/js/network/' + file
  await add(relative, path.join(root, '..', relative))
}
for (const file of ['transfer-staging.js', 'browser-share.js', 'browser-room.js', 'share-thumbnail.js', 'update-restart.js', 'update-restart.ps1']) {
  await add('desktop/lib/' + file, path.join(root, '../desktop/lib/', file))
}
await addDirectory('desktop/src/browser-share', path.join(root, '../desktop/src/browser-share'))

// Install only production dependencies in a separate lockfile; Vue and build tools stay out of the EXE.
await addDirectory('node_modules', path.join(root, 'sidecar/node_modules'))
const archive = zipSync(input, { level: 6 })
const runtimeComponents = Object.fromEntries(Object.entries(input).map(([name, bytes]) => [name, bytes.length]))
for (const key of Object.keys(input)) delete input[key]
for (const folder of ['everything-es', 'everything-engine']) {
  await addDirectory(folder, path.join(root, '../desktop/vendor/', folder))
}
const everything = zipSync(input, { level: 6 })
const output = path.join(root, '.build')
await mkdir(output, { recursive: true })
await Promise.all([
  writeFile(path.join(output, 'runtime.zip'), archive),
  writeFile(path.join(output, 'everything.zip'), everything),
])
const searchComponents = Object.fromEntries(Object.entries(input).map(([name, bytes]) => [name, bytes.length]))
const components = { ...runtimeComponents, ...searchComponents }
await writeFile(path.join(output, 'components.json'), JSON.stringify({
  node: process.version,
  runtimeZipBytes: archive.length,
  everythingZipBytes: everything.length,
  extractedBytes: Object.values(components).reduce((sum, size) => sum + size, 0),
  components,
}, null, 2))
console.log('Embedded preview runtime: ' + archive.length + ' bytes')
