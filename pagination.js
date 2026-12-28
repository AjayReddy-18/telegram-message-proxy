const {randomUUID} = require('node:crypto')

// Only accept a dedicated navigation row. Never accept callback bytes from HTTP.
function navigation(message) {
  for (const {buttons} of message.replyMarkup?.rows || []) {
    if (buttons.length !== 3) continue
    const [left, label, right] = buttons
    const match = label.text.trim().match(/^(\d+)\s*(?:[\\/]|of)\s*(\d+)$/i)
    if (!match) continue
    const current = Number(match[1]), total = Number(match[2])
    if (!Number.isSafeInteger(total) || current < 1 || current > total) continue
    function callback(button, pattern) {
      if (button.className === 'KeyboardButtonCallback' && !button.requiresPassword &&
          pattern.test(button.text.replace(/\uFE0F/g,'').trim()) && button.data?.length)
        return button.data
    }
    const previous = current > 1 && callback(left,/^(?:⬅|←|◀|<|«|prev(?:ious)?)$/i)
    const next = current < total && callback(right,/^(?:➡|→|▶|>|»|next)$/i)
    return {current,total,previous,next}
  }
}

function createPager() {
  let active
  function publish(messages, requestId) {
    for (const [index,message] of messages.entries()) {
      const nav = navigation(message)
      if (!nav) continue
      const pagination = {page:nav.current,totalPages:nav.total,messageIndex:index,
        previousCursor:nav.previous ? randomUUID() : null,
        nextCursor:nav.next ? randomUUID() : null}
      active = {nav,pagination,requestId,id:message.id,expires:Date.now()+300000}
      return pagination
    }
  }
  function take(cursor) {
    if (!active || Date.now() >= active.expires || !cursor) return
    const {nav,pagination,id,requestId} = active
    const step = cursor === pagination.nextCursor ? 1 :
      cursor === pagination.previousCursor ? -1 : 0
    if (!step) return
    active = undefined
    return {id,requestId,data:step > 0 ? nav.next : nav.previous,
      target:nav.current+step,total:nav.total}
  }
  return {publish,take,reset(){active=undefined}}
}

module.exports = {createPager,navigation}
