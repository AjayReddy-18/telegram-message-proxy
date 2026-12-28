const test = require('node:test')
const assert = require('node:assert/strict')
const {createServer, mockReply} = require('./server')
const {exchange} = require('./telegram')
const key = 'a'.repeat(32)
async function setup(t, send, timeout) {
  const server = createServer(send,key,timeout)
  // Exercise the HTTP request handler without opening a network socket.
  return (message, token=key, accept, body=JSON.stringify({message}), url='/api/message') => new Promise(resolve => {
    const req = require('node:stream').Readable.from([Buffer.from(body)])
    req.method = 'POST'
    req.url = url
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

test('HTTP navigation follows only arrow callbacks, handles edits and replacement messages', async t => {
  const {Api} = require('telegram')
  const {NewMessage} = require('telegram/events')
  const {EditedMessage} = require('telegram/events/EditedMessage')
  const {createRelay} = require('./telegram')
  const handlers = new Map(), calls = []
  const bot = new Api.InputPeerUser({userId:5,accessHash:1})
  bot.id = 5
  function emit(id,text,label,userId=5,replyToMsgId=10) {
    const button = (text,data) => new Api.KeyboardButtonCallback({text,data:Buffer.from(data)})
    const message = {id,peerId:{userId},message:text,replyTo:{replyToMsgId},
      replyMarkup:{rows:[
        {buttons:[button('⬅️','back'),button(label,'noop'),button('➡️','forward')]},
        {buttons:[button('Download','download'),button('Functions','functions')]}
      ]}}
    for (const handler of [...new Set(handlers.values())]) handler({message})
  }
  const client = {
    addEventHandler(fn,event){handlers.set(event,fn)},
    removeEventHandler(fn,event){handlers.delete(event)},
    async sendMessage(){
      emit(11,'  First\n','1\\2')
      return {id:10}
    },
    async invoke(request){
      calls.push([request.msgId,request.data.toString()])
      emit(11,'wrong chat','2/2',6)
      emit(14,'wrong reply','2/2',5,4)
      emit(11,'old page','1/2')
      if (calls.length === 1) emit(11,'  Second ✅\n','2/2')
      else emit(15,'First again','1 of 2',5,11)
    }
  }
  const post = await setup(t,createRelay(client,bot,'raw',NewMessage,EditedMessage),2000)
  const page = (cursor,token=key) => post(null,token,undefined,JSON.stringify({cursor}),'/api/page')
  const first = await (await post('7',key,undefined,JSON.stringify({message:'7',pageLimit:1}))).json()
  assert.equal(first.pagination.page,1)
  assert.equal(first.pagination.totalPages,2)
  assert.equal(first.pagination.previousCursor,null)
  assert.equal(JSON.stringify(first).includes('forward'),false)
  const next = first.pagination.nextCursor
  assert.equal((await page(next,'bad')).status,401)
  assert.equal((await page('download')).status,410)
  assert.equal((await page(null)).status,400)
  assert.deepEqual(calls,[])
  const second = await (await page(next)).json()
  assert.equal(second.response,'  Second ✅\n')
  assert.equal(second.pagination.page,2)
  assert.equal(second.pagination.nextCursor,null)
  assert.equal((await page(next)).status,410)
  const again = await (await page(second.pagination.previousCursor)).json()
  assert.equal(again.response,'First again')
  assert.deepEqual(calls,[[11,'forward'],[11,'back']])
  calls.length = 0
  const both = await (await post('7')).json()
  assert.deepEqual(both.pages,[{page:1,text:'  First\n'},{page:2,text:'  Second ✅\n'}])
  assert.equal(both.pagination.nextCursor,null)
  assert.deepEqual(calls,[[11,'forward']])
  assert.equal(handlers.size,0)
})

test('rejects unrelated controls and expires page cursors',t=>{
  const {createPager,navigation} = require('./pagination')
  const pager = createPager()
  const arrow = {className:'KeyboardButtonCallback',text:'Next',data:Buffer.from('x')}
  const message = {id:4,replyMarkup:{rows:[{buttons:[{text:'Download'},{text:'1/2'},arrow]}]}}
  const cursor = pager.publish([message],3).nextCursor
  t.mock.timers.enable({apis:['Date'],now:1})
  pager.reset()
  assert.equal(pager.take(cursor),undefined)
  const token = pager.publish([message],3).nextCursor
  assert.ok(token)
  t.mock.timers.tick(300001)
  assert.equal(pager.take(token),undefined)
  arrow.text = 'Functions'
  assert.ok(!navigation(message).next)
  arrow.text = '➡️'
  arrow.className = 'KeyboardButtonUrl'
  assert.ok(!navigation(message).next)
})

test('batch keeps the summary separate and leaves a cursor after the limit', async t => {
  const calls = []
  const post = await setup(t,async (message,signal,cursor)=>{
    const page = cursor ? Number(cursor) : 1
    calls.push(page)
    const messages = page === 1 ? ['summary','result 1'] : ['result '+page]
    return {messages,response:messages[0],messageCount:messages.length,
      pagination:{page,totalPages:9,messageIndex:messages.length-1,nextCursor:String(page+1)}}
  })
  const result = await (await post('test')).json()
  assert.deepEqual(calls,[1,2,3,4,5])
  assert.equal(result.response,'summary')
  assert.equal(result.pages[0].text,'result 1')
  assert.equal(result.messageCount,6)
  assert.equal(result.messages[result.pagination.messageIndex],'result 5')
  assert.equal(result.pagination.nextCursor,'6')
  const limited = n => post(null,key,undefined,JSON.stringify({message:'test',pageLimit:n}))
  assert.equal((await (await limited(3)).json()).pages.length,3)
  for (const n of [0,6,2.5,'2']) assert.equal((await limited(n)).status,400)
})

test('a Telegram wait preserves earlier pages and blocks further requests',async t=>{
  const post = await setup(t,async (_,signal,cursor)=>{
    if (cursor) throw Object.assign(Error('wait'),{seconds:15})
    return {messages:['first'],response:'first',messageCount:1,
      pagination:{page:1,totalPages:3,messageIndex:0,nextCursor:'old'}}
  })
  const result = await (await post('test')).json()
  assert.deepEqual(result.pages,[{page:1,text:'first'}])
  assert.equal(result.pagination.nextCursor,null)
  assert.deepEqual(result.pageError,{error:'telegram_wait',retryAfter:15})
  assert.equal((await post('again')).status,429)
})
