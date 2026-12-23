// Credentials and balances belong to one site. Keep model IDs and labels in
// the server-side catalog so the UI never sends a display name as a model.
export const linkCreditSites = [
  { name: '广州', url: 'https://api.linkcretech.com/v1' },
  { name: '硅谷', url: 'https://api-us.linkcretech.com/v1' },
]

export const linkCreditProvider = { id: 'linkcredit', name: 'LinkCredit · GPT' }

// The ledger stores four decimal places of a point. Use integers so input
// such as 0.000001 yuan survives the round trip through the price editor.
export function listPricePoints(value, ratio = 100) {
  const input = String(value ?? '').trim()
  if (!/^\d{1,8}(\.\d{1,6})?$/.test(input) || !Number.isSafeInteger(ratio) || ratio <= 0) return null
  const [whole, fraction = ''] = input.split('.')
  const scaled = BigInt(whole + fraction.padEnd(6, '0')) * BigInt(ratio)
  if (scaled % 100n || scaled / 100n > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(scaled / 100n) / 10000
}

export function listPriceYuan(points, ratio = 100) {
  if (points == null) return ''
  return (Number(points) / ratio).toFixed(6).replace(/\.?0+$/, '')
}

export function gptPriceBookMatches(book, row) {
  return book.provider === linkCreditProvider.id || (!book.provider && book.items?.some(item =>
    item.service_type === row.service_type && row.connections.some(c => c.billing_key === item.model)))
}
