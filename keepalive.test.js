const test = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {startKeepAlive} = require('./keepalive')

test('keep-alive requires opt-in on Render and stops on close', t => {
  t.mock.timers.enable({apis:['setInterval']})
  const server = new EventEmitter()
  const env = {RENDER_EXTERNAL_HOSTNAME:'example.onrender.com',RENDER:'true'}
  const requests = []
  const request = async (...args) => {requests.push(args); return {ok:true}}
  startKeepAlive(server,env,request)
  startKeepAlive(server,{...env,RENDER:'false',KEEP_ALIVE:'true'},request)
  t.mock.timers.tick(600000)
  assert.equal(requests.length,0)
  startKeepAlive(server,{...env,KEEP_ALIVE:'true'},request)
  t.mock.timers.tick(599999)
  assert.equal(requests.length,0)
  t.mock.timers.tick(1)
  assert.equal(requests.length,1)
  assert.equal(requests[0][0],'https://example.onrender.com/live')
  assert.equal(requests[0][1].headers,undefined)
  assert.equal(requests[0][1].redirect,'error')
  server.emit('close')
  t.mock.timers.tick(600000)
  assert.equal(requests.length,1)
})
