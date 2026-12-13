import test from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compileScript, parse } from 'vue/compiler-sfc'

const root = new URL('../src/', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')

test('all SFC template components resolve after removing blanket UI and icon registration', () => {
  const bootstrap = read('main.js')
  const globalComponents = new Set(bootstrap.match(/for \(const component of \[([\s\S]*?)\]/)[1].match(/El\w+/g))
  const builtins = new Set(['RouterView', 'RouterLink', 'Teleport', 'Transition', 'TransitionGroup', 'KeepAlive', 'Suspense'])
  const missing = []
  const files = globSync('**/*.vue', { cwd: fileURLToPath(root) })
  assert.ok(files.length > 30)
  for (const filename of files) {
    const { descriptor, errors } = parse(read(filename.replaceAll('\\', '/')), { filename })
    assert.deepEqual(errors, [], filename)
    const locals = descriptor.scriptSetup ? compileScript(descriptor, { id: filename }).bindings : {}
    const markup = descriptor.template?.content.replace(/<!--[\s\S]*?-->/g, '') || ''
    for (const [, tag] of markup.matchAll(/<([A-Z]\w*|el-[a-z-]+)(?=[\s/>])/g)) {
      const name = tag.replace(/^el-/, 'El-').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
      if (!locals[name] && !builtins.has(name) && !globalComponents.has(name)) missing.push(filename + ': ' + tag)
    }
  }
  assert.deepEqual([...new Set(missing)], [])
})

test('the media prompt accepts the same selected-id Set as the editor it wraps', () => {
  assert.match(read('views/ToolMediaGeneration.vue'), /chosenAssetIds = computed\(\(\) => new Set\(/)
  for (const name of ['toolMedia/ToolMediaPrompt.vue', 'OmniAssetPromptEditor.vue']) {
    assert.match(read('components/' + name), /chosenIds: \{ type: Set,/)
  }
})
