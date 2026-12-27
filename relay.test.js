const test = require('node:test')
const assert = require('node:assert/strict')
const {createServer, mockReply} = require('./server')
const {exchange} = require('./telegram')
const key = 'a'.repeat(32)
async function setup(t, send, timeout) {
  const server = createServer(send,key,timeout)
  // Exercise the HTTP request handler without opening a network socket.
  return (message, token=key, accept, body=JSON.stringify({message})) => new Promise(resolve => {
    const req = require('node:stream').Readable.from([Buffer.from(body)])
    req.method = 'POST'
    req.url = '/api/message'
    req.headers = {accept,authorization:'Bearer '+token,'content-type':'application/json'}
    server.emit('request',req,{
      writeHead(status){this.status=status},
      end(body){resolve(new Response(body,{status:this.status}))}
    })
  })
}
test('auth, validation, preservation and rate limit',async t => {
  const post = await setup(t,async text => text)
  assert.equal((await post('hello','bad')).status,401)
  for (const invalid of [' ',null,{},true,[],''])
    assert.equal((await post(invalid)).status,400)
  const text = '  **literal** 👋 '
  assert.deepEqual(await (await post(text)).json(),{success:true,response:text})
  for(let i=0;i<9;i++) assert.equal((await post('x')).status,200)
  assert.equal((await post('x')).status,429)
})
test('rejects overlap',async t => {
  const started = Promise.withResolvers(), result = Promise.withResolvers()
  const post = await setup(t,() => {started.resolve(); return result.promise})
  const first = post('one')
  await started.promise
  assert.equal((await post('two')).status,429)
  result.resolve('one')
  assert.equal((await (await first).json()).response,'one')
})
test('timeout removes listener and allows a new request',async t => {
  let removed = false
  const client = {addEventHandler(){},removeEventHandler(){removed=true},sendMessage:async()=>({id:1})}
  const post = await setup(t,(text,signal)=>text === 'two' ? 'ok' : exchange(client,{id:5},{},'direct',text,signal),20)
  assert.equal((await post('one')).status,504)
  assert.ok(removed)
  assert.equal((await post('two')).status,200)
})
for (const mode of ['direct','next']) test('fast reply filtering in '+mode,async () => {
  let handler
  const client = {
    addEventHandler(fn){handler=fn},
    removeEventHandler(){handler=null},
    async sendMessage(bot,options){
      assert.equal(options.message,'**hello**')
      function emit(userId,id,replyToMsgId,message){
        handler({message:{peerId:{userId},id,replyTo:{replyToMsgId},message}})
      }
      emit(8,15,10,'wrong chat')
      emit(5,9,10,'old')
      emit(5,11,7,'wrong reply')
      emit(5,12,undefined,'plain')
      emit(5,13,10,'matched')
      return {id:10}
    }
  }
  const value = await exchange(client,{id:5},{},mode,'**hello**',AbortSignal.timeout(500))
  assert.equal(value,mode==='direct'?'matched':'plain')
  assert.equal(handler,null)
})
test('transient errors release slot and Telegram wait periods block sends', async t => {
  let calls = 0
  const post = await setup(t,async () => {
    if (++calls === 1) throw Error('offline')
    throw Object.assign(Error('wait'),{seconds:60})
  })
  assert.equal((await post('one')).status,502)
  assert.equal((await post('two')).status,429)
  assert.equal((await post('three')).status,429)
  assert.equal(calls,2)
})
test('mock echoes numbers, commands and free-form text unchanged', async t => {
  const post = await setup(t,mockReply)
  for (const input of [0, 123, '00123', '/start', '  Hi!\n👋  ']) {
    const text = String(input)
    assert.deepEqual(await (await post(input)).json(), {
      success:true,response:text,messages:[text],messageCount:1
    })
  }
  const digits = '1234567890123456789012345'
  const result = await post(undefined,key,'text/plain','{"message":'+digits+'}')
  assert.equal(await result.text(),digits)
})

for (const [input,format,multipart] of [
  ['7','text/plain',true],
  ['1234567890','application/json',true],
  ['!'.repeat(4097),'text/plain',false]
]) test('raw reply for '+input.length+' characters in '+format, async t => {
  let handler
  const first = '  ✅ **hello**\r\nతెలుగు  '
  const second = 'No labels here.'
  const client = {
    addEventHandler(fn) {handler=fn},
    removeEventHandler() {handler=null},
    async sendMessage(bot, options) {
      assert.equal(options.message,input)
      assert.equal(options.parseMode,false)
      function emit(id,message,replyToMsgId) {
        handler({message:{id,message,peerId:{userId:5},replyTo:{replyToMsgId},
          replyMarkup:{rows:[{buttons:[{text:'1/3'}]}]}}})
      }
      emit(11,'wrong target',3)
      emit(12,'loading')
      emit(12,first)
      if (multipart) emit(13,second,12)
      return {id:10}
    }
  }
  const post = await setup(t,(text,signal)=>exchange(client,{id:5},{},'raw',text,signal),2000)
  const result = await post(input,key,format)
  assert.equal(result.status,200)
  if (format === 'application/json') assert.deepEqual(await result.json(),{
    success:true,response:first,messages:[first,second],messageCount:2
  })
  else assert.equal(await result.text(),multipart ? first+'\n'+second : first)
  assert.equal(handler,null)
})
