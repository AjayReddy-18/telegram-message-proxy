// Only the public route goes through Render's inbound HTTP router.
function startKeepAlive(server, env = process.env, request = fetch) {
  if (env.KEEP_ALIVE !== 'true' || env.RENDER !== 'true') return
  const host = env.RENDER_EXTERNAL_HOSTNAME
  if (!/^[a-z0-9-]+\.onrender\.com$/i.test(host || '')) {
    console.warn('Keep-alive disabled: missing or invalid Render hostname')
    return
  }

  const timer = setInterval(async () => {
    try {
      const response = await request('https://' + host + '/live', {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000)
      })
      await response.body?.cancel()
      if (!response.ok) console.warn('Keep-alive HTTP status', response.status)
    } catch {
      console.warn('Keep-alive request failed')
    }
  }, 10 * 60 * 1000)
  timer.unref()
  server.once('close', () => clearInterval(timer))
}

module.exports = {startKeepAlive}
