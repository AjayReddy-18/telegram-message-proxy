const {createPager, navigation} = require('./pagination')
const fs = require('node:fs')

function clientFor(session) {
  const id = Number(process.env.TG_API_ID)
  const hash = process.env.TG_API_HASH
  if (!Number.isSafeInteger(id) || id <= 0 || !/^[a-f0-9]{32}$/i.test(hash || ''))
    throw Error('Invalid Telegram configuration')
  const { TelegramClient } = require('telegram')
  const { StringSession } = require('telegram/sessions')
  const client = new TelegramClient(new StringSession(session), id, hash, {
    // Login can require a second request after Telegram redirects to another data center.
    requestRetries: session ? 1 : 5, floodSleepThreshold: 0
  })
  client.setLogLevel('none')
  return client
}

// Register before sending. A fast bot may answer before sendMessage resolves.
function exchange(client, bot, filter, mode, message, signal, pager, page) {
  return new Promise((resolve, reject) => {
    let sent, done = false
    const early = []
    const filters = Array.isArray(filter) ? filter : [filter]
    const replies = new Map()
    let timer
    function flush() {
      const events = [...replies.values()]
      const messages = events.map(m => m.message)
      const pagination = pager?.publish(events, sent.id)
      finish(null, {response:messages[0], messages, messageCount:messages.length, pagination})
    }
    function finish(error, result) {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const event of filters) client.removeEventHandler(handle, event)
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(result)
    }
    function abort() {
      if (replies.size) return flush()
      finish(Error('Timeout'))
    }
    function handle({message: m}) {
      if (done || m.out || m.peerId?.userId?.toString() !== bot.id.toString() ||
          typeof m.message !== 'string' || !m.message) return
      if (!sent) {
        if (early.length < 50) early.push(m)
        return
      }
      if (page) {
        // An edit keeps its ID. A replacement must be newer and show the requested page.
        const nav = navigation(m)
        if (m.id < page.id || nav?.current !== page.target || nav.total !== page.total) return
        if (m.id !== page.id && m.replyTo?.replyToMsgId &&
            ![page.id, sent.id].includes(m.replyTo.replyToMsgId)) return
        // A replacement may follow a transient edit of the original message.
        if (replies.size && !replies.has(m.id) && m.id === page.id) return
        replies.clear()
        replies.set(m.id, m)
        clearTimeout(timer)
        timer = setTimeout(flush, 250)
        return
      }
      if (m.id <= sent.id) return
      const reply = m.replyTo?.replyToMsgId
      if (reply && reply !== sent.id && !replies.has(reply)) return
      if (mode === 'direct' && !reply) return
      if (mode === 'direct' || mode === 'next') return finish(null, m.message)
      // A short quiet period lets the bot send multiple texts or edit a placeholder.
      replies.set(m.id, m)
      clearTimeout(timer)
      timer = setTimeout(flush, 750)
    }
    for (const event of filters) client.addEventHandler(handle, event)
    signal.addEventListener('abort', abort, {once:true})
    if (page) {
      sent = {id:page.requestId}
      // The edit can arrive before the callback acknowledgement.
      Promise.resolve().then(() => {
        const {Api} = require('telegram')
        return client.invoke(new Api.messages.GetBotCallbackAnswer({
          peer:bot, msgId:page.id, data:page.data
        }))
      }).catch(err => {
        if (err.errorMessage !== 'BOT_RESPONSE_TIMEOUT') finish(err)
      })
      return
    }
    Promise.resolve().then(() => client.sendMessage(bot, {
      message, parseMode: false, linkPreview: false
    })).then(result => {
      if (!result?.id) throw Error('Missing message ID')
      sent = result
      for (const m of early) handle({message:m})
    }).catch(err => finish(err))
  })
}

async function connect() {
  const name = process.env.TG_BOT?.replace(/^@/, '')
  const mode = process.env.REPLY_MODE || 'raw'
  if (!/^[a-z][a-z0-9_]{3,31}$/i.test(name || '') || !['direct','next','raw'].includes(mode))
    throw Error('Invalid bot or reply mode')
  const client = clientFor((process.env.TG_SESSION || fs.readFileSync('.session','utf8')).trim())
  const { NewMessage } = require('telegram/events')
  await client.connect()
  if (!await client.checkAuthorization()) throw Error('Login required')
  const bot = await client.getEntity('@' + name)
  if (!bot.bot) throw Error('Expected bot')
  const { EditedMessage } = require('telegram/events/EditedMessage')
  console.log('Telegram reply mode:', mode)
  return createRelay(client,bot,mode,NewMessage,EditedMessage)
}

function createRelay(client,bot,mode,NewMessage,EditedMessage) {
  const pager = createPager()
  return (message, signal, cursor) => {
    const page = cursor && pager.take(cursor)
    if (cursor && !page) throw Error('invalid_cursor')
    if (!cursor) pager.reset()
    const filters = [new NewMessage({incoming:true})]
    if (mode !== 'direct' && mode !== 'next') filters.push(new EditedMessage({incoming:true}))
    return exchange(client, bot, filters, mode, message, signal, pager, page)
  }
}
module.exports = {clientFor, connect, exchange, createRelay}
