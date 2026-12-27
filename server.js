const http = require('node:http')
const {timingSafeEqual} = require('node:crypto')
const {connect} = require('./telegram')

function mockReply(message) {
  return {response:message, messages:[message], messageCount:1}
}

function createServer(send, key, timeout = 30000) {
  if (!/^[!-~]{32,128}$/.test(key || '')) throw Error('Invalid API_KEY')
  const auth = Buffer.from('Bearer ' + key)
  let busy = false, retryAt = 0, reset = 0, count = 0
  return http.createServer({requestTimeout:10000, headersTimeout:5000}, async (req,res) => {
    function respond(status, data) {
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify(data))
    }
    const fail = (status,error) => respond(status,{error})
    const retryAfter = Math.ceil((retryAt - Date.now()) / 1000)
    if (req.method === 'GET' && req.url === '/health')
      return retryAfter > 0 ? respond(503,{status:'cooldown',retryAfter})
        : respond(200,{status:busy ? 'busy' : 'ready'})
    if (req.method !== 'POST' || req.url !== '/api/message') return fail(404,'not_found')
    const token = Buffer.from(req.headers.authorization || '')
    if (token.length !== auth.length || !timingSafeEqual(token,auth)) return fail(401,'unauthorized')
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
      return fail(415,'expected_json')
    let message
    try {
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 32768) return fail(413,'body_too_large')
        chunks.push(chunk)
      }
      // Use the original numeric token so long numbers don't lose digits.
      const body = JSON.parse(Buffer.concat(chunks).toString(), (key, value, context) =>
        key === 'message' && typeof value === 'number' ? context.source : value)
      message = body?.message
      if (typeof message !== 'string' || !message.trim())
        return fail(400,'invalid_message')
    } catch { return fail(400,'invalid_json') }
    if (retryAfter > 0) return respond(429,{error:'telegram_wait',retryAfter})
    if (busy) return fail(429,'busy')
    if (Date.now() >= reset) {reset = Date.now()+60000; count = 0}
    if (++count > 10) return fail(429,'rate_limited')
    busy = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(),timeout)
    try {
      const response = await send(message,controller.signal)
      if (req.headers.accept === 'text/plain') {
        const text = typeof response === 'string' ? response : response.messages.join('\n')
        res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'})
        return res.end(text)
      }
      respond(200, typeof response === 'string' ? {success:true,response} : {success:true,...response})
    } catch (error) {
      if (controller.signal.aborted) return respond(504,{error:'telegram_timeout'})
      if (Number.isSafeInteger(error?.seconds) && error.seconds > 0) {
        retryAt = Date.now() + error.seconds * 1000
        return respond(429,{error:'telegram_wait',retryAfter:error.seconds})
      }
      fail(502,'telegram_error')
    } finally {
      clearTimeout(timer)
      busy = false
    }
  })
}

async function main() {
  const {MODE,API_KEY,PORT='3000'} = process.env
  if (!['mock','telegram'].includes(MODE)) throw Error()
  const send = MODE === 'mock' ? mockReply : await connect()
  createServer(send,API_KEY).listen(Number(PORT),'127.0.0.1',() =>
    console.log(MODE + ' message proxy on http://127.0.0.1:' + PORT))
}
if (require.main === module) main().catch(() => {
  console.error('Startup failed. Check .env, dependencies, session and bot access.')
  process.exit(1)
})
module.exports = {createServer, mockReply}
