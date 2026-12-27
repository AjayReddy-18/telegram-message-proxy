const test = require('node:test')
const assert = require('node:assert/strict')
const {phoneNumber,explain} = require('./login')
const {clientFor} = require('./telegram')

test('normalizes phone input and keeps sensitive error details private', () => {
  assert.equal(phoneNumber('+1 (202) 555-0111'), '+12025550111')
  assert.throws(() => phoneNumber('  '), /INVALID_PHONE_INPUT/)
  assert.match(explain({errorMessage:'API_ID_INVALID'}), /API ID/)
  assert.match(explain({seconds:40}), /40 seconds/)
  assert.doesNotMatch(explain(Error('private +12025550111')), /private|555/)
})

test('GramJS retries code delivery after phone migration without a network connection', async t => {
  const {errors,Api} = require('telegram')
  process.env.TG_API_ID = '12345'
  process.env.TG_API_HASH = 'a'.repeat(32)
  const client = clientFor('')
  client._connectedDeferred.resolve()
  client.isUserAuthorized = async () => false
  client._sender = {addStateToQueue(state) {
    state.reject(new errors.PhoneMigrateError({capture:4}))
  }}
  client._switchDC = async dc => {
    assert.equal(dc,4)
    client._sender = {addStateToQueue(state) {
      state.resolve(new Api.auth.SentCode({phoneCodeHash:'test',type:new Api.auth.SentCodeTypeApp({length:5})}))
    }}
  }
  const result = await client.sendCode({apiId:12345,apiHash:'a'.repeat(32)},'+12025550111')
  assert.equal(result.phoneCodeHash,'test')
})
