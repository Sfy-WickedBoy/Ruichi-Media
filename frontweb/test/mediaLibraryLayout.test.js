import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = readFileSync(fileURLToPath(new URL('../src/views/MediaLibrary.vue', import.meta.url)), 'utf8')

test('媒体库长列表保持页面滚动和卡片固有高度', () => {
  assert.match(source, /'has-selection': selectedIds\.size > 0/)
  assert.match(source, /grid-template-rows:\s*0 auto minmax\(max-content,\s*auto\) auto var\(--batch-clearance,\s*0px\)/)
  assert.match(source, /\.media-library-page\.has-selection\s*\{[^}]*--batch-clearance:\s*10rem;/)
  assert.match(source, /\.library-header\s*\{[^}]*position:\s*sticky;[^}]*grid-row:\s*1 \/ -1;/)
  assert.doesNotMatch(source, /\.media-library-page\s*\{[^}]*padding-bottom:\s*10rem;/)
  assert.match(source, /\.media-grid\s*\{[\s\S]*grid-auto-rows:\s*max-content;[\s\S]*min-height:\s*fit-content;[\s\S]*overflow:\s*visible;/)
  assert.match(source, /\.media-card\s*\{[\s\S]*align-self:\s*start;[\s\S]*min-block-size:\s*fit-content;[\s\S]*height:\s*auto;/)
})

test('媒体库窄屏批量操作栏可换行并保留左右安全边距', () => {
  assert.match(source, /\.batch-bar\s*\{[^}]*position:\s*fixed;[^}]*left:\s*calc\(var\(--library-rail\) \+ 16px\);[^}]*right:\s*16px;[^}]*margin-inline:\s*auto;/)
  assert.match(source, /\.batch-bar\s*\{[^}]*flex-wrap:\s*wrap;[^}]*max-height:\s*calc\(100dvh - 32px\);[^}]*overflow-y:\s*auto;/)
  assert.match(source, /@media\s*\(max-width:\s*52rem\)[\s\S]*\.batch-bar\s*\{[^}]*left:\s*12px;[^}]*right:\s*12px;[^}]*transform:\s*none;/)
})

test('媒体卡片浮层动作在窄卡中可收缩或换行', () => {
  assert.match(source, /\.overlay-actions\s*\{[\s\S]*flex-wrap:\s*wrap;[\s\S]*gap:\s*4px;[\s\S]*max-width:\s*100%;/)
  assert.match(source, /\.overlay-actions\s+:deep\(\.el-button\s+\+\s+\.el-button\)[\s\S]*margin-inline:\s*0;/)
})
