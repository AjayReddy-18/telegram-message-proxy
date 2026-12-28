# Telegram message proxy

Use Node.js 22.13+ in this directory. One process serves one dedicated Telegram account and one fixed bot. The caller must be a trusted backend. Never embed the bearer key in a website or mobile app.

## Try locally

A private .env with a random bearer key is already in the original workspace. On a fresh checkout, copy .env.example to .env, set permissions to 600 and fill API_KEY with the output of `openssl rand -hex 32`. Use a hex key for the example below.

```sh
npm test
env MODE=mock PORT=3001 npm start
```

From a second terminal in this directory run

```sh
API_KEY=$(sed -n 's/^API_KEY=//p' .env)
curl http://127.0.0.1:3001/api/message \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"message":"Hello 👋"}'
```

For Fish, set the key with `set API_KEY (grep '^API_KEY=' .env | cut -d '=' -f2-)` instead of the shell assignment above.

Mock mode echoes the message unchanged without contacting Telegram.

GET /health reports local relay state only.

## Connect Telegram

1. Confirm that the bot permits automated use and sharing replies. Sign in with a dedicated account in Telegram, start the bot and complete any onboarding. Verify the username and test with harmless text.
2. Run `npm install`. Obtain your own application credentials from https://my.telegram.org under API development tools. Set TG_API_ID, TG_API_HASH and TG_BOT (e.g. @ExampleBot) in .env.
3. Run `npm run login` in a private interactive terminal. Enter the dedicated phone number with country code, login code and two-step password if prompted. Input is hidden. Keep .session private as it grants account access. Revoke the session in Telegram before removing the file to reauthenticate.
4. Stop the mock server, set MODE=telegram and run `npm start`. Repeat the curl test using a message the bot accepts. Environment variables override .env.
5. Keep the server on loopback. For remote access use a TLS reverse proxy, limit callers, disable body and authorization logging, and set its timeout above 30 seconds. Keep .env and .session out of backups shared with others.

## Reply behavior and limits

Send a nonblank string or a JSON number in `message`. Numbers are forwarded as text. Quote numbers with leading zeros, for example `{"message":"00123"}`. Digits, punctuation, single characters and multiline input are forwarded unchanged. The HTTP body limit is 32 KiB. Telegram and the bot may impose their own limits.

Add `-H 'Accept: text/plain'` to the curl example for just the bot text. Multiple messages are joined with a newline. Errors remain JSON.

By default the HTTP response is JSON. In raw mode, `response` holds the first text and `messages` holds each text verbatim. For example, a single reply looks like this.

```json
{"success":true,"response":"Hello 👋","messages":["Hello 👋"],"messageCount":1}
```

- `REPLY_MODE=raw` is the default. The proxy returns bot text without checking its format or contents.
- Raw mode collects new text from the configured bot until 750 ms pass without another text or edit. An edit replaces the earlier text for that message ID. Later updates are missed. The relay ignores replies explicitly targeting unrelated messages.
- Standalone messages can be delayed or unsolicited and may be attributed to the wrong request. Use raw mode or `next` only with one trusted caller.
- `REPLY_MODE=direct` requires a Telegram reply to the outgoing message ID. `REPLY_MODE=next` also accepts standalone text. Both return the first matching new text immediately in `response` and ignore edits.
- All requests share Telegram conversation history and account privileges. Even direct replies can contain prior context. Use a stateless bot and enforce permitted commands in your calling backend before serving independent users. Let users know messages go to Telegram and the third party.
- Invalid input returns 400, 413 or 415. Invalid bearer credentials return 401. One request at a time, up to 10 per minute globally. A 429 means busy or rate limited.
- A Telegram error (502) or timeout (504) releases the request slot automatically. Telegram wait limits return 429 with retryAfter in seconds and expire automatically. Do not blindly resend, since a timed-out message may have arrived.
- Tests use in-memory HTTP requests and simulated Telegram events. They require installed dependencies but no account.

## Telegram pagination

In Telegram mode with REPLY_MODE=raw, POST /api/message with JSON
`{"message":"Hello"}` automatically follows up to four Next arrows for five
pages total. Set `pageLimit` to an integer from 1 to 5 to change the limit.
Use `{"message":"Hello","pageLimit":1}` for manual navigation. Plain text
defaults to one page and joins messages with newlines if a larger limit is set.

For a recognized three-button pager such as ⬅️ | 1\2 | ➡️, a batch includes
the original messages plus each additional page. The pages array excludes
any introductory summary. The pagination object describes the last page
retrieved. Single-page requests and unrecognized keyboards omit pages.

```json
{
  "success": true,
  "response": "Summary",
  "messages": ["Summary", "First page", "Second page"],
  "messageCount": 3,
  "pages": [{"page":1,"text":"First page"},{"page":2,"text":"Second page"}],
  "pagination": {
    "page": 2, "totalPages": 2, "messageIndex": 2,
    "previousCursor": "example-token", "nextCursor": null
  }
}
```

All steps share the 30-second request timeout. If a later step fails, JSON
includes the pages retrieved so far and a pageError object. Check pageError
even on HTTP 200. The plain text format omits errors for partial results.

Pass the returned nextCursor or previousCursor as cursor. A null value
means the direction is unavailable. Use the latest response for each step.

```sh
curl http://127.0.0.1:3000/api/page \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"cursor":"REPLACE_WITH_RETURNED_CURSOR"}'
```

Only the first recognized pager per reply is exposed. POST /api/page invokes
one arrow callback per request. It waits for an edit or a replacement text
with the expected page number and total (1/2, 1\2 or 1 of 2). Missing or
changed counters, popups and file-only responses can time out (504).
Standalone updates can still be misattributed. Use a dedicated chat with
a trusted bot and a single caller. The bot controls what its arrows do.

Cursors expire after five minutes, a new message, a navigation attempt
with a valid cursor, or a restart. HTTP 410 means start a fresh request.
Plain text omits metadata. Mock, direct and next modes do not issue cursors.

## Optional Render keep-alive

Set KEEP_ALIVE=true in the Render service environment to request the public
/live endpoint every 10 minutes while the process is running. The timer is
disabled by default and outside Render. It sends no credentials and never
contacts Telegram. Each check times out after 15 seconds.

Render can still restart or suspend the instance. A sleeping process cannot
wake itself. A full month of uptime can consume 744 of the workspace's
750 shared free instance hours. Check usage before enabling this option.
