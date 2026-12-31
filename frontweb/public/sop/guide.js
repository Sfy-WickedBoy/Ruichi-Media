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
  const fullTitle = heading.textContent
  link.textContent = heading.matches('h3') ? fullTitle.split(' · ')[0] : fullTitle
  link.dataset.level = heading.tagName[1]
  const [number, ...title] = heading.textContent.split(' ')
  const prefix = document.createElement('span')
  prefix.textContent = number
  heading.replaceChildren(prefix, title.join(' '))

  let text = fullTitle
  for (let el = heading.nextElementSibling; el && !el.matches('h2,h3,h4'); el = el.nextElementSibling) {
    if (el.matches('nav')) continue
    text += ' ' + el.textContent
    for (const step of el.querySelectorAll('[data-label]')) text += ' ' + step.dataset.label
  }
  return { heading, link, title: fullTitle.toLowerCase(), text: text.toLowerCase() }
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
  const direct = [], related = []
  for (const { text, title, link } of chapters) {
    link.hidden = !words.every(word => text.includes(word))
    const group = words.every(word => title.includes(word)) ? direct : related
    group.push(link)
  }
  links.replaceChildren(...direct, ...related)
  byId('no-match').hidden = chapters.some(item => !item.link.hidden)
  links.scrollTop = 0
  if (!search.value) revealLink()
}

search.addEventListener('input', filterLinks)
search.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) links.querySelector('a:not([hidden])')?.click()
})
links.addEventListener('click', event => {
  const link = event.target.closest('a')
  if (!link) return
  if (search.value) {
    search.value = ''
    filterLinks()
  }
  if (drawer.open) drawer.close()
  const heading = byId(link.hash.slice(1))
  heading.tabIndex = -1
  heading.focus({ preventScroll: true })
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

// A restored scroll position can precede layout of the copy and step controls.
// Correct only a partly obscured destination, leaving later reading positions alone.
window.addEventListener('pageshow', () => {
  const target = byId(location.hash.slice(1))
  if (!target?.matches('main h2, main h3, main h4')) return
  requestAnimationFrame(() => {
    const top = target.getBoundingClientRect().top
    if (top >= 0 && top < document.querySelector('.mast').getBoundingClientRect().bottom) {
      target.scrollIntoView({ block: 'start' })
    }
  })
})

for (const button of document.querySelectorAll('[data-copy]')) {
  const sample = byId(button.dataset.copy)
  const label = button.textContent
  let reset
  button.hidden = false
  button.setAttribute('aria-live', 'polite')
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(sample.innerText)
      button.textContent = '已复制'
    } catch {
      const range = document.createRange()
      range.selectNodeContents(sample)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      button.textContent = '已选中，请复制'
    }
    clearTimeout(reset)
    reset = setTimeout(() => { button.textContent = label }, 2600)
  })
}

// Routes use an 800-unit wide view of each screenshot. The control point
// bends the line around fields, and the final tangent sets the arrow direction.
function addArrow(screen, route, color, aspect) {
  const [x, y, cx, cy, endX, endY] = route.split(' ').map(Number)
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'flow')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 800 ' + 800 * aspect)
  svg.dataset.color = color
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', `M${x} ${y} Q${cx} ${cy} ${endX} ${endY}`)
  const tip = document.createElementNS(svg.namespaceURI, 'path')
  const angle = Math.atan2(endY - cy, endX - cx) * 180 / Math.PI
  tip.setAttribute('transform', `translate(${endX} ${endY}) rotate(${angle})`)
  tip.setAttribute('d', 'M-10 -5 L0 0 L-10 5')
  svg.append(path, tip)
  screen.append(svg)
}

// Keep captions inside the picture and clear of other outlined controls.
// A label that cannot fit on a small phone retains its clickable number.
function positionCaptions(screen) {
  const width = screen.clientWidth
  const height = screen.clientHeight
  if (!width || !height) return
  const marks = [...screen.querySelectorAll('.box')]
  const occupied = marks.map(box => ({
    x: box.offsetLeft, y: box.offsetTop, w: box.offsetWidth, h: box.offsetHeight,
  }))
  const gap = width < 320 ? 2 : width < 600 ? 4 : 7
  marks.forEach((box, i) => {
    const tag = box.firstElementChild
    const { x, y, w, h } = occupied[i]
    const midX = x + w / 2
    const midY = y + h / 2
    for (const compact of [false, true]) {
      tag.classList.toggle('compact', compact)
      const tw = tag.offsetWidth
      const th = tag.offsetHeight
      const left = Math.max(2, Math.min(midX - tw / 2, width - tw - 2))
      const top = Math.max(2, Math.min(midY - th / 2, height - th - 2))
      const positions = {
        l: [x - tw - gap, top], r: [x + w + gap, top],
        t: [left, y - th - gap], b: [left, y + h + gap],
      }
      for (const side of [box.dataset.side, 'r', 'l', 'b', 't']) {
        const [tx, ty] = positions[side]
        if (tx < 1 || ty < 1 || tx + tw >= width || ty + th >= height) continue
        if (occupied.some(r => tx < r.x + r.w + 1 && tx + tw > r.x - 1 &&
          ty < r.y + r.h + 1 && ty + th > r.y - 1)) continue
        tag.style.left = tx - x + 'px'
        tag.style.top = ty - y + 'px'
        occupied.push({ x: tx, y: ty, w: tw, h: th })
        return
      }
    }
    tag.style.left = tag.style.top = '0'
  })
}
const resizeScreens = new ResizeObserver(entries => {
  for (const entry of entries) positionCaptions(entry.target)
})

// Each rectangle is measured in the original screenshot's pixels, before scaling.
const viewer = byId('viewer')
const pan = byId('pan')
const controls = byId('focus-tools')
const toggleMarks = byId('toggle-marks')
let frame, imageWidth, imageHeight, boxes, active, scale

function showMarks(visible) {
  frame.classList.toggle('unmarked', !visible)
  toggleMarks.textContent = visible ? '隐藏标注' : '显示标注'
  toggleMarks.setAttribute('aria-pressed', String(visible))
}
toggleMarks.onclick = () => showMarks(frame.classList.contains('unmarked'))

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
  controls.querySelector('span').textContent = index < 0 ? '全图' :
    (index + 1) + ' / ' + boxes.length + '　' + boxes[index].dataset.label
  byId('prev').disabled = index < 1
  byId('next').disabled = index === boxes.length - 1
  if (index < 0) return zoom(fitWidth(), .5, .5)
  showMarks(true)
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
  controls.hidden = toggleMarks.hidden = !boxes.length
  showMarks(true)
  pan.replaceChildren(frame)
  viewer.showModal()
  resizeScreens.observe(frame)
  focusBox(index)
  pan.focus({ preventScroll: true })
}
viewer.addEventListener('close', () => resizeScreens.unobserve(frame))

for (const screen of document.querySelectorAll('figure .screen')) {
  const steps = screen.closest('figure').querySelector('.steps')
  const img = screen.querySelector('img')
  const width = Number(img.getAttribute('width'))
  const height = Number(img.getAttribute('height'))
  screen.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    const target = event.target.closest('.box')
    openImage(screen, target ? Number(target.dataset.color) - 1 : -1)
  })
  if (!steps) continue
  steps.classList.add('enhanced')
  ;[...steps.children].forEach((step, i) => {
    const [x, y, w, h, side] = step.dataset.box.split(' ')
    const box = document.createElement('span')
    box.className = 'box'
    box.dataset.side = side
    box.dataset.label = step.dataset.label
    box.dataset.box = step.dataset.box
    box.setAttribute('aria-hidden', 'true')
    Object.assign(box.style, {
      left: x / width * 100 + '%', top: y / height * 100 + '%',
      width: w / width * 100 + '%', height: h / height * 100 + '%',
    })
    const number = i + 1
    box.dataset.color = step.dataset.color = number
    const tag = document.createElement('span')
    tag.className = 'caption'
    tag.appendChild(document.createElement('b')).textContent = number
    tag.appendChild(document.createElement('span')).textContent = step.dataset.label
    box.append(tag)
    if (step.dataset.arrow) addArrow(screen, step.dataset.arrow, number, height / width)
    screen.append(box)
    const button = document.createElement('button')
    button.setAttribute('aria-label', '放大第 ' + number + ' 处标注，' + step.dataset.label)
    button.appendChild(document.createElement('span')).textContent = number
    button.addEventListener('click', () => openImage(screen, i))
    step.prepend(button)
  })
  resizeScreens.observe(screen)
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
