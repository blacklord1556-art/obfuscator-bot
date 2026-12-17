# Obfuscator Bot (Telegram)

A Telegram bot that obfuscates JavaScript and deobfuscates obfuscated JavaScript. Send it code as a message or a `.js` / `.txt` file — it replies with the result as a `.js` file.

- **Obfuscate** — javascript-obfuscator, medium strength: control-flow flattening, string array with base64 encoding, hex identifiers.
- **Deobfuscate** — beautifies, resolves the string array (replaces `_0xabc(0x1)` calls with the real strings, including base64/RC4 encoded arrays), renames `_0x...` identifiers to `v1, v2, ...`, and decodes `\xNN` / `\uNNNN` escapes. It cannot bring back original variable names or comments — no deobfuscator can.

## Commands

- `/start` — welcome + Obfuscate / Deobfuscate buttons
- `/obfuscate` — obfuscate the next code you send
- `/deobfuscate` — deobfuscate the next code you send

You can also just send code first and pick the mode after — the bot remembers it.

## Run it

```bash
npm install
TELEGRAM_BOT_TOKEN=123456:ABC... node bot.js
```

No token? The bot serves a setup page instead (port 8790 by default): open it, paste the token from @BotFather, and the bot restarts itself.

```bash
# with a custom setup port / token
SETUP_PORT=8790 SETUP_TOKEN=a-long-random-string node bot.js
```

## systemd (always on)

```bash
sudo cp deploy/obfuscator-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now obfuscator-bot
journalctl -u obfuscator-bot -f
```

## Get a bot token

1. Open Telegram, message **@BotFather**, send `/newbot`, follow it.
2. Copy the token it gives you. Never paste it in a chat — put it in the setup page, or in `.env` as `TELEGRAM_BOT_TOKEN=...` on the machine only.
