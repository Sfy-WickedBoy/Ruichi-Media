import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

test('ToolWorkbench uses three scrollable panels and a single result scroll area', async () => {
  const source = await fs.readFile(path.join(here, '../src/views/ToolWorkbench.vue'), 'utf8')
  const desktop = source.split('@media (max-width: 900px)')[0]

  assert.match(desktop, /\.tool-workbench\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\);[^}]*height:\s*100dvh;/)
  assert.match(desktop, /\.tool-layout\s*\{[^}]*grid-template-columns:[^;]*minmax\(0, 1fr\);/)
  assert.match(desktop, /\.tool-form,\s*\.run-history,\s*\.result\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/)
  assert.match(desktop, /\.result :deep\(\.markdown-result\)\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/)
})

test('ToolWorkbench mobile layout returns panels to normal document flow', async () => {
  const source = await fs.readFile(path.join(here, '../src/views/ToolWorkbench.vue'), 'utf8')

  assert.match(source, /@media \(max-width: 900px\)\s*\{[\s\S]*?\.tool-workbench\s*\{[\s\S]*?height:\s*auto;[\s\S]*?overflow:\s*visible;/)
  assert.match(source, /@media \(max-width: 900px\)\s*\{[\s\S]*?\.tool-layout\s*\{[\s\S]*?height:\s*auto;[\s\S]*?overflow:\s*visible;/)
  assert.match(source, /@media \(max-width: 900px\)\s*\{[\s\S]*?\.tool-form,[\s\S]*?\.run-history,[\s\S]*?\.result\s*\{[\s\S]*?max-height:\s*none;[\s\S]*?overflow:\s*visible;/)
  const mobile = source.split('@media (max-width: 900px)')[1]
  assert.match(mobile, /\.result :deep\(\.tool-result-renderer\)\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/)
  assert.match(mobile, /\.result :deep\(pre\)\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*auto;/)
})
