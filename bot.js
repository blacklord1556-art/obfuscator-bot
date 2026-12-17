'use strict'
// Obfuscator / Deobfuscator Telegram bot.
//
// Users tap Obfuscate or Deobfuscate, then send JavaScript as a message or
// a .js/.txt file. The bot replies with the result as a .js file.
//
// The bot token lives in .env (TELEGRAM_BOT_TOKEN). If it is missing, this
// process serves a small token-gated setup page on SETUP_PORT instead, so
// the token can be pasted in a browser and never has to travel through chat.
const fs = require('fs')
const path = require('path')
const http = require('http')
const crypto = require('crypto')
const TelegramBot = require('node-telegram-bot-api')
const obfuscator = require('javascript-obfuscator')
const { deobfuscate } = require('./lib/deobfuscate')

const DIR = __dirname
const ENV_FILE = path.join(DIR, '.env')
const SETUP_PORT = Number(process.env.SETUP_PORT || 8790)
const SETUP_HOST = process.env.SETUP_HOST || '0.0.0.0'

function loadEnvFile() {
  const env = {}
  try {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
      if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
    }
  } catch (_e) { /* no .env yet */ }
  return env
}

function saveToken(token) {
  const env = loadEnvFile()
  env.TELEGRAM_BOT_TOKEN = token.trim()
  fs.writeFileSync(ENV_FILE, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 })
}

function getSetupToken() {
  if (process.env.SETUP_TOKEN) return process.env.SETUP_TOKEN
  const f = path.join(DIR, 'data-setup-token.txt')
  try {
    return fs.readFileSync(f, 'utf8').trim()
  } catch (_e) {
    const t = crypto.randomBytes(16).toString('hex')
    fs.mkdirSync(DIR, { recursive: true })
    fs.writeFileSync(f, t, { mode: 0o600 })
    return t
  }
}

// ------------------------------------------------------------ setup page
function setupPage(message) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Obfuscator Bot — setup</title>
<style>body{font-family:sans-serif;background:#0b1120;color:#e2e8f0;max-width:560px;margin:40px auto;padding:0 16px}
input,button{width:100%;padding:12px;margin:8px 0;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#fff;font-size:16px;box-sizing:border-box}
button{background:#10b981;border:none;font-weight:700;cursor:pointer}
p{color:#94a3b8;line-height:1.5}.ok{color:#10b981}.err{color:#f87171}</style></head>
<body><h2>Obfuscator Bot — setup</h2>
<p>Paste the bot token from @BotFather. It is saved on this machine only, and the bot restarts itself right after.</p>
${message ? `<p class="${message.ok ? 'ok' : 'err'}">${message.text}</p>` : ''}
<form method="POST" action="/save">
<input type="password" name="setupToken" placeholder="Setup token" required>
<input type="password" name="botToken" placeholder="Telegram bot token (123456:ABC...)" required>
<button type="submit">Save token &amp; start bot</button></form>
<p>1. Open Telegram, message <b>@BotFather</b>, send <b>/newbot</b> and follow it.<br>
2. Copy the token it gives you and paste it above.</p>
</body></html>`
}

function serveSetup() {
  const setupToken = getSetupToken()
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(setupPage(null))
      return
    }
    if (req.method === 'POST' && req.url === '/save') {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        const p = new URLSearchParams(body)
        if (p.get('setupToken') !== setupToken) {
          res.writeHead(403, { 'Content-Type': 'text/html' })
          res.end(setupPage({ ok: false, text: 'Wrong setup token.' }))
          return
        }
        const token = (p.get('botToken') || '').trim()
        if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
          res.writeHead(400, { 'Content-Type': 'text/html' })
          res.end(setupPage({ ok: false, text: 'That does not look like a Telegram bot token.' }))
          return
        }
        saveToken(token)
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(setupPage({ ok: true, text: 'Token saved. The bot is starting now — open Telegram and send /start to your bot.' }))
        console.log('token saved via setup page, restarting')
        setTimeout(() => process.exit(0), 800)
      })
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  server.listen(SETUP_PORT, SETUP_HOST, () => {
    console.log(`no TELEGRAM_BOT_TOKEN yet — setup page at http://${SETUP_HOST}:${SETUP_PORT}`)
    console.log(`setup token: ${setupToken}`)
  })
}

// ------------------------------------------------------------ bot work
const OBFUSCATE_OPTS = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  selfDefending: false,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  unicodeEscapeSequence: false,
}

function doObfuscate(code) {
  return obfuscator.obfuscate(code, OBFUSCATE_OPTS).getObfuscatedCode()
}

const MODES = {
  obf: { label: 'Obfuscate', verb: 'obfuscated' },
  deob: { label: 'Deobfuscate', verb: 'deobfuscated' },
}
const KEYBOARD = {
  reply_markup: {
    inline_keyboard: [[
      { text: '🔒 Obfuscate', callback_data: 'mode:obf' },
      { text: '🔓 Deobfuscate', callback_data: 'mode:deob' },
    ]],
  },
}
const WELCOME = `Send me JavaScript and I will obfuscate it or make obfuscated code readable again.

Tap a button, then send the code as a message or as a .js / .txt file. I reply with the result as a file.

/obfuscate — obfuscate the next code you send
/deobfuscate — deobfuscate the next code you send

Note: deobfuscation makes the code readable, but it cannot bring back the original variable names or comments.`

function startBot(token) {
  const bot = new TelegramBot(token, { polling: true })
  const state = new Map() // chatId -> { mode, pending }

  const get = (chatId) => {
    if (!state.has(chatId)) state.set(chatId, {})
    return state.get(chatId)
  }

  bot.onText(/\/start|\/help/, (msg) => {
    bot.sendMessage(msg.chat.id, WELCOME, KEYBOARD)
  })
  bot.onText(/\/obfuscate/, (msg) => {
    const s = get(msg.chat.id)
    s.mode = 'obf'
    bot.sendMessage(msg.chat.id, '🔒 Obfuscate mode. Send the JavaScript now (message or .js file).')
    if (s.pending) processPending(msg.chat.id)
  })
  bot.onText(/\/deobfuscate/, (msg) => {
    const s = get(msg.chat.id)
    s.mode = 'deob'
    bot.sendMessage(msg.chat.id, '🔓 Deobfuscate mode. Send the obfuscated JavaScript now (message or .js file).')
    if (s.pending) processPending(msg.chat.id)
  })

  bot.on('callback_query', (q) => {
    const m = /^mode:(obf|deob)$/.exec(q.data || '')
    if (!m) return
    const s = get(q.message.chat.id)
    s.mode = m[1]
    bot.answerCallbackQuery(q.id)
    bot.sendMessage(q.message.chat.id, `${MODES[m[1]].label} mode. Send the JavaScript now (message or .js file).`)
    if (s.pending) processPending(q.message.chat.id)
  })

  bot.on('message', async (msg) => {
    if (msg.text && msg.text.startsWith('/')) return
    const chatId = msg.chat.id
    const s = get(chatId)
    if (msg.document) {
      const name = msg.document.file_name || 'code.js'
      if (!/\.(js|mjs|txt)$/i.test(name)) {
        bot.sendMessage(chatId, 'Send a .js or .txt file please.')
        return
      }
      if (!s.mode) {
        s.pending = { kind: 'file', fileId: msg.document.file_id, fileName: name }
        bot.sendMessage(chatId, `Got ${name}. Which one?`, KEYBOARD)
        return
      }
      await processFile(chatId, msg.document.file_id, name)
      return
    }
    if (msg.text && msg.text.trim()) {
      if (!s.mode) {
        s.pending = { kind: 'text', content: msg.text }
        bot.sendMessage(chatId, 'Got your code. Which one?', KEYBOARD)
        return
      }
      await processText(chatId, msg.text, s.mode)
    }
  })

  async function processPending(chatId) {
    const s = get(chatId)
    const p = s.pending
    s.pending = null
    if (!p) return
    if (p.kind === 'text') await processText(chatId, p.content, s.mode)
    else await processFile(chatId, p.fileId, p.fileName)
  }

  async function processText(chatId, code, mode) {
    try {
      const result = run(mode, code)
      await sendResult(chatId, mode, code, result)
    } catch (e) {
      bot.sendMessage(chatId, `❌ Could not ${MODES[mode].label.toLowerCase()} that code: ${e.message}`)
    }
  }

  async function processFile(chatId, fileId, fileName) {
    const s = get(chatId)
    try {
      const link = await bot.getFileLink(fileId)
      const res = await fetch(link)
      if (!res.ok) throw new Error('Telegram would not give me the file.')
      const code = await res.text()
      const result = run(s.mode, code)
      await sendResult(chatId, s.mode, code, result, fileName)
    } catch (e) {
      bot.sendMessage(chatId, `❌ ${e.message}`)
    }
  }

  function run(mode, code) {
    if (!code || !code.trim()) throw new Error('nothing to process.')
    if (mode === 'obf') return { code: doObfuscate(code), note: null }
    const r = deobfuscate(code)
    return {
      code: r.code,
      note: r.stringsResolved
        ? `Resolved ${r.stringsResolved} hidden string${r.stringsResolved === 1 ? '' : 's'} from the string array.`
        : 'No string array found — just beautified and renamed.',
    }
  }

  async function sendResult(chatId, mode, input, result, fileName) {
    const outName = (fileName ? fileName.replace(/\.(js|mjs|txt)$/i, '') : 'code') +
      (mode === 'obf' ? '.obfuscated.js' : '.deobfuscated.js')
    const caption = `✅ ${MODES[mode].label}d — ${input.length} chars in, ${result.code.length} chars out.` +
      (result.note ? `\n${result.note}` : '')
    await bot.sendDocument(chatId, Buffer.from(result.code, 'utf8'), { caption }, { filename: outName, contentType: 'text/javascript' })
  }

  bot.on('polling_error', (e) => console.error('polling error:', e.message))
  console.log('obfuscator bot is running (polling)')
  return bot
}

// ------------------------------------------------------------ entry
const env = { ...loadEnvFile(), ...process.env }
const token = (env.TELEGRAM_BOT_TOKEN || '').trim()
if (!token) {
  serveSetup()
} else {
  startBot(token)
}
