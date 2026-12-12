import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const root = fileURLToPath(new URL('../', import.meta.url))
const input = Object.create(null)
async function addDirectory(name, source) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const item = path.join(source, entry.name)
    const target = name + '/' + entry.name
    if (entry.isDirectory()) await addDirectory(target, item)
    if (entry.isFile()) await add(target, item)
  }
}

async function add(name, source) {
  input[name] = await readFile(source)
}

for (const folder of ['everything-es', 'everything-engine']) {
  await addDirectory(folder, path.join(root, '../desktop/vendor/', folder))
}
await add('LocalLink-LICENSE.txt', path.join(root, '../LICENSE'))
await add('LocalSend-LICENSE.txt', path.join(root, 'src-tauri/vendor/localsend/LICENSE'))

const everything = zipSync(input, { level: 6 })
const output = path.join(root, '.build')
await mkdir(output, { recursive: true })
const components = Object.fromEntries(Object.entries(input).map(([name, bytes]) => [name, bytes.length]))
await Promise.all([
  writeFile(path.join(output, 'everything.zip'), everything),
  writeFile(path.join(output, 'components.json'), JSON.stringify({
    everythingZipBytes: everything.length,
    extractedBytes: Object.values(components).reduce((sum, size) => sum + size, 0),
    components,
  }, null, 2)),
])
console.log('Embedded Everything and notices: ' + everything.length + ' bytes')
