const byId = id => document.getElementById(id)
const drawer = byId('drawer')
const nav = byId('contents')
const links = byId('links')
const search = nav.querySelector('input')
const narrow = matchMedia('(max-width: 1020px)')

// Headings are the single source for navigation, deep links and local search.
const chapters = [...document.querySelectorAll('main h2, main h3, main h4')].map(heading => {
  const link = document.createElement('a')
  link.href = '#' + heading.id
  link.textContent = heading.textContent
  link.dataset.level = heading.tagName[1]
  const [number, ...title] = heading.textContent.split(' ')
  const prefix = document.createElement('span')
  prefix.textContent = number
  heading.replaceChildren(prefix, title.join(' '))

  let text = link.textContent
  for (let el = heading.nextElementSibling; el && !el.matches('h2,h3,h4'); el = el.nextElementSibling) {
    text += ' ' + el.textContent
  }
  return { heading, link, text: text.toLowerCase() }
})
links.replaceChildren(...chapters.map(item => item.link))

let current
function syncNavigation() {
  const marker = document.querySelector('.mast').offsetHeight + 40
  const last = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2
  let chapter = chapters[0]
  for (const item of chapters) {
    if (!last && item.heading.getBoundingClientRect().top > marker) break
    chapter = item
  }
  if (current === chapter) return
  current?.link.removeAttribute('aria-current')
  current = chapter
  current.link.setAttribute('aria-current', 'location')
  if (!narrow.matches && !search.value) revealLink()
}

function revealLink() {
  const row = current.link.getBoundingClientRect()
  const area = links.getBoundingClientRect()
  if (row.top < area.top || row.bottom > area.bottom) links.scrollTop += row.top - area.top - area.height / 3
}

function filterLinks() {
  const words = search.value.toLowerCase().trim().split(/\s+/)
  for (const { text, link } of chapters) link.hidden = !words.every(word => text.includes(word))
  byId('no-match').hidden = chapters.some(item => !item.link.hidden)
  links.scrollTop = 0
  if (!search.value) revealLink()
}

search.addEventListener('input', filterLinks)
search.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) links.querySelector('a:not([hidden])')?.click()
})
links.addEventListener('click', event => {
  if (!event.target.closest('a')) return
  search.value = ''
  filterLinks()
  if (drawer.open) drawer.close()
})
byId('menu').addEventListener('click', () => {
  drawer.append(nav)
  drawer.showModal()
  if (!search.value) revealLink()
})
drawer.addEventListener('close', () => byId('sidebar').append(nav))
drawer.addEventListener('click', event => {
  if (event.clientX > drawer.getBoundingClientRect().right) drawer.close()
})
narrow.addEventListener('change', () => {
  if (drawer.open) drawer.close()
})
document.querySelectorAll('[data-close]').forEach(button => {
  button.addEventListener('click', () => button.closest('dialog').close())
})
window.addEventListener('scroll', syncNavigation, { passive: true })
window.addEventListener('resize', syncNavigation)
syncNavigation()

const copy = byId('copy')
copy.hidden = false
copy.addEventListener('click', async () => {
  const sample = byId('sample')
  try {
    await navigator.clipboard.writeText(sample.innerText)
    copy.textContent = '已复制'
  } catch {
    const range = document.createRange()
    range.selectNodeContents(sample)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    copy.textContent = '已选中，请复制'
  }
  setTimeout(() => { copy.textContent = '复制剧本' }, 2600)
})

// Each rectangle is measured in the original screenshot's pixels, before scaling.
const viewer = byId('viewer')
const pan = byId('pan')
const controls = byId('focus-tools')
let frame, imageWidth, imageHeight, boxes, active, scale

function fitWidth() {
  return Math.min(pan.clientWidth, pan.clientHeight * imageWidth / imageHeight, imageWidth)
}

function zoom(width, x, y) {
  const oldWidth = frame.offsetWidth
  const oldHeight = frame.offsetHeight
  const centerX = x ?? Math.min(.5, pan.clientWidth / (2 * oldWidth)) + pan.scrollLeft / oldWidth
  const centerY = y ?? Math.min(.5, pan.clientHeight / (2 * oldHeight)) + pan.scrollTop / oldHeight
  const base = fitWidth()
  scale = Math.max(base, Math.min(width, imageWidth * 2))
  frame.style.width = scale + 'px'
  pan.scrollLeft = centerX * frame.offsetWidth - pan.clientWidth / 2
  pan.scrollTop = centerY * frame.offsetHeight - pan.clientHeight / 2
  byId('minus').disabled = scale <= base
  byId('plus').disabled = scale >= imageWidth * 2
}

function focusBox(index) {
  active = index
  boxes.forEach((box, i) => box.classList.toggle('current', i === index))
  controls.querySelector('span').textContent = index < 0 ? '全图' : '第 ' + (index + 1) + ' / ' + boxes.length + ' 处'
  byId('prev').disabled = index < 1
  byId('next').disabled = index === boxes.length - 1
  if (index < 0) return zoom(fitWidth(), .5, .5)
  const [x, y, w, h] = boxes[index].dataset.box.split(' ').map(Number)
  // A wide field would still be illegible if squeezed into a phone screen.
  // Start at its first line and let the reader pan across the rest.
  const available = Math.max(1, pan.clientWidth - 84)
  const width = Math.min(imageWidth, Math.max(1200, imageWidth * available / w),
    imageWidth * (pan.clientHeight - 36) / h)
  const visibleWidth = Math.min(w, available * imageWidth / width)
  zoom(width, (x + visibleWidth / 2) / imageWidth, (y + h / 2) / imageHeight)
}

function openImage(screen, index = -1) {
  frame = document.createElement('div')
  frame.className = 'screen'
  frame.append(...[...screen.children].map(child => child.cloneNode(true)))
  const img = frame.querySelector('img')
  img.loading = 'eager'
  img.draggable = false
  imageWidth = Number(img.getAttribute('width'))
  imageHeight = Number(img.getAttribute('height'))
  byId('image-title').textContent = img.alt
  boxes = [...frame.querySelectorAll('.box')]
  controls.hidden = !boxes.length
  pan.replaceChildren(frame)
  viewer.showModal()
  focusBox(index)
  pan.focus({ preventScroll: true })
}

for (const screen of document.querySelectorAll('figure .screen')) {
  const steps = screen.closest('figure').querySelector('.steps')
  const img = screen.querySelector('img')
  const width = Number(img.getAttribute('width'))
  const height = Number(img.getAttribute('height'))
  screen.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    openImage(screen)
  })
  if (!steps) continue
  steps.classList.add('enhanced')
  ;[...steps.children].forEach((step, i) => {
    const [x, y, w, h, side] = step.dataset.box.split(' ')
    const box = document.createElement('span')
    box.className = 'box ' + side
    box.dataset.box = step.dataset.box
    box.setAttribute('aria-hidden', 'true')
    Object.assign(box.style, {
      left: x / width * 100 + '%', top: y / height * 100 + '%',
      width: w / width * 100 + '%', height: h / height * 100 + '%',
    })
    const number = i + 1
    box.appendChild(document.createElement('b')).textContent = number
    screen.append(box)
    const button = document.createElement('button')
    button.setAttribute('aria-label', '放大第 ' + number + ' 处标注')
    button.appendChild(document.createElement('span')).textContent = number
    button.addEventListener('click', () => openImage(screen, i))
    step.prepend(button)
  })
}

byId('prev').onclick = () => focusBox(active - 1)
byId('next').onclick = () => focusBox(active + 1)
byId('fit').onclick = () => focusBox(-1)
byId('minus').onclick = () => zoom(scale / 1.5)
byId('plus').onclick = () => zoom(scale * 1.5)
window.addEventListener('resize', () => { if (viewer.open) focusBox(active) })

// Keep native touch scrolling. Mouse users can also drag an enlarged image.
let drag
pan.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'mouse' || event.button !== 0) return
  drag = { x: event.clientX + pan.scrollLeft, y: event.clientY + pan.scrollTop }
  pan.setPointerCapture(event.pointerId)
})
pan.addEventListener('pointermove', event => {
  if (!drag) return
  pan.scrollTo(drag.x - event.clientX, drag.y - event.clientY)
})
pan.addEventListener('lostpointercapture', () => { drag = null })
