const fs = require('node:fs')
const {createInterface} = require('node:readline/promises')
const {Writable} = require('node:stream')
const {clientFor} = require('./telegram')

function phoneNumber(input) {
  const number = input.replace(/[\s()-]/g, '')
  if (!/^\+?[1-9]\d{6,14}$/.test(number)) throw Error('INVALID_PHONE_INPUT')
  return number
}

function explain(error) {
  if (Number.isSafeInteger(error.seconds) && error.seconds > 0)
    return 'Telegram requested a wait of ' + error.seconds + ' seconds before retrying.'
  const code = error.errorMessage || error.code || error.message
  const hints = new Map([
    ['INVALID_PHONE_INPUT', 'Enter your full number including country code, e.g. +91 followed by 10 digits.'],
    ['Invalid Telegram configuration','Check TG_API_ID and TG_API_HASH in .env.'],
    ['SESSION_EXISTS','A .session file already exists. Try npm start.'],
    ['NO_TTY','Run npm run login in an interactive terminal.'],
    ['API_ID_INVALID','Check the API ID and hash pair in .env.'],
    ['PHONE_NUMBER_INVALID','Check the number and country code.'],
    ['PHONE_NUMBER_FLOOD','Stop requesting codes and wait before trying again.'],
    ['PHONE_CODE_INVALID','Use the latest login code.'],
    ['PHONE_CODE_EXPIRED','Request a new login code.'],
    ['PASSWORD_HASH_INVALID','Check your two-step verification password.']
  ])
  if (hints.has(code)) return hints.get(code)
  // Never print raw request objects, phone numbers or exception messages.
  if (/^[A-Z][A-Z_]{2,60}$/.test(code)) return code
  if (/^Request was unsuccessful \d+ time/.test(code)) return 'Telegram request retries exhausted.'
  return 'Unexpected error during ' + (error.request?.className === 'auth.SendCode' ? 'code delivery' : 'authentication') + '.'
}

async function login() {
  if (!process.stdin.isTTY) throw Error('NO_TTY')
  if (fs.existsSync('.session')) throw Error('SESSION_EXISTS')
  const client = clientFor('')
  const rl = createInterface({input:process.stdin, terminal:true,
    output:new Writable({write(chunk, encoding, cb) {cb()}})})
  async function ask(prompt) {
    process.stdout.write(prompt + ' (hidden) ')
    const value = await rl.question('')
    console.log()
    return value
  }
  try {
    await client.start({
      phoneNumber: async () => phoneNumber(await ask('Phone including country code')),
      phoneCode: async () => (await ask('Telegram login code')).trim(),
      password: () => ask('Two-step password'),
      onError: error => { throw error }
    })
    if (!await client.checkAuthorization()) throw Error('SESSION_NOT_AUTHORIZED')
    fs.writeFileSync('.session',client.session.save(),{mode:0o600, flag:'wx'})
    console.log('Session saved locally.')
  } finally {
    rl.close()
    await client.disconnect()
  }
}
if (require.main === module) login().then(() => process.exit(0), error => {
  console.error('Login failed:', explain(error))
  process.exit(1)
})
module.exports = {phoneNumber, explain}
