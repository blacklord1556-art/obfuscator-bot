'use strict'
// Deobfuscator for JavaScript.
//
// What it does, in order:
//   1. Beautifies the code (js-beautify).
//   2. Resolves string-array indirection (the `_0xabc(0x1)` calls that
//      javascript-obfuscator produces): it finds the string array and the
//      decoder function, runs just that prelude in an isolated Function,
//      and replaces every call that has constant numeric arguments with the
//      real string literal. Base64 / RC4 string encoding is handled too,
//      because the real decoder does the decoding.
//   3. Renames unreadable hex identifiers (_0xab12...) to v1, v2, ... —
//      outside string literals only, so string contents are never touched.
//   4. Decodes \xNN and \uNNNN escapes inside string literals.
//
// It cannot recover the original variable names or comments — no
// deobfuscator can. What comes out is readable, working code.
const { js: beautify } = require('js-beautify')

// ---------------------------------------------------------------- strings
// Split code into string-literal segments and everything else, so later
// passes never rewrite text inside a string.
function splitStrings(code) {
  const parts = []
  let cur = ''
  let i = 0
  const push = (type, text) => { if (text) parts.push({ type, text }) }
  while (i < code.length) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      push('code', cur); cur = ''
      const quote = ch
      let s = ch
      i++
      while (i < code.length) {
        const c = code[i]
        s += c
        if (c === '\\') { if (i + 1 < code.length) { s += code[i + 1]; i += 2 } else i++ }
        else if (c === quote) { i++; break }
        else if (quote === '`' && c === '$' && code[i + 1] === '{') {
          // template literal interpolation — treat the ${...} as code
          s += '{'; i += 2
          let depth = 1
          while (i < code.length && depth > 0) {
            const d = code[i]
            s += d
            if (d === '{') depth++
            else if (d === '}') depth--
            i++
          }
        } else i++
      }
      push('str', s)
    } else if (ch === '/' && code[i + 1] === '/') {
      // line comment — keep as code, it never holds identifiers to rename
      cur += ch; i++
      while (i < code.length && code[i] !== '\n') { cur += code[i]; i++ }
    } else if (ch === '/' && code[i + 1] === '*') {
      cur += ch; i++
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) { cur += code[i]; i++ }
      if (i < code.length) { cur += '*/'; i += 2 }
    } else {
      cur += ch; i++
    }
  }
  push('code', cur)
  return parts
}

function decodeEscapesInString(str) {
  const quote = str[0]
  const body = str.slice(1, -1)
  if (!/\\(x|u)[0-9a-fA-F]/.test(body)) return str
  let out = ''
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && (body[i + 1] === 'x' || body[i + 1] === 'u')) {
      const len = body[i + 1] === 'x' ? 2 : 4
      const hex = body.slice(i + 2, i + 2 + len)
      if (/^[0-9a-fA-F]+$/.test(hex) && hex.length === len) {
        out += String.fromCharCode(parseInt(hex, 16))
        i += 1 + len
        continue
      }
    }
    out += body[i]
  }
  // Re-escape anything that would break the literal
  out = out.replace(/\\/g, '\\\\').replace(new RegExp('\\' + quote, 'g'), '\\' + quote)
  return quote + out + quote
}

// ------------------------------------------------------- bracket matching
function extractDelimited(code, openIdx) {
  const pairs = { '{': '}', '[': ']', '(': ')' }
  const open = code[openIdx]
  const close = pairs[open]
  if (!close) return null
  let depth = 0
  for (let i = openIdx; i < code.length; i++) {
    const c = code[i]
    if (c === "'" || c === '"' || c === '`') {
      const q = c; i++
      while (i < code.length && code[i] !== q) { if (code[i] === '\\') i++; i++ }
    } else if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return code.slice(openIdx, i + 1)
    }
  }
  return null
}
const extractBraced = extractDelimited

// ------------------------------------------------- string-array resolver
// javascript-obfuscator output looks like: a string-array getter function,
// a rotation IIFE that shuffles it, a decoder function that indexes it
// (often via base64/RC4 decoding), and the real code calling the decoder
// with numeric arguments — sometimes through a local alias like
// `const _0xabc = _0xdef`. We rebuild that prelude from the code's own
// top-level statements, run it in an isolated Function, then call the
// decoder with the same numeric arguments the code uses and inline the
// real strings. The rest of the code is never executed.
function splitTopLevel(code) {
  const stmts = []
  let depth = { p: 0, b: 0, s: 0 }
  let cur = ''
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch
      cur += ch; i++
      while (i < code.length) {
        cur += code[i]
        if (code[i] === '\\') { if (i + 1 < code.length) { cur += code[i + 1]; i += 2 } else i++ }
        else if (code[i] === q) { i++; break }
        else i++
      }
      continue
    }
    if (ch === '(') depth.p++
    else if (ch === ')') depth.p--
    else if (ch === '{') depth.b++
    else if (ch === '}') depth.b--
    else if (ch === '[') depth.s++
    else if (ch === ']') depth.s--
    cur += ch
    i++
    // Split on ';' at top level. Also split after the closing brace of a
    // plain function declaration — but NOT after an IIFE's function body,
    // because the call `(...)` still follows the '}'.
    if (depth.p === 0 && depth.b === 0 && depth.s === 0) {
      if (ch === ';') {
        if (cur.trim()) stmts.push(cur.trim())
        cur = ''
      } else if (ch === '}' && /^\s*function\b/.test(cur)) {
        if (cur.trim()) stmts.push(cur.trim())
        cur = ''
      }
    }
  }
  if (cur.trim()) stmts.push(cur.trim())
  return stmts
}

function findStringArray(code) {
  const re = /(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*\[/g
  let m
  while ((m = re.exec(code)) !== null) {
    const openIdx = code.indexOf('[', m.index)
    const arrSrc = extractBraced(code, openIdx)
    if (!arrSrc) continue
    const inner = arrSrc.slice(1, -1).trim()
    if (!inner || !/^[`'"]/.test(inner)) continue
    try {
      const values = eval(arrSrc) // eslint-disable-line no-eval
      if (Array.isArray(values) && values.length > 0 && values.every(v => typeof v === 'string')) return true
    } catch (_e) { /* not a plain string array */ }
  }
  return false
}

function resolveStringArray(code) {
  if (!findStringArray(code)) return { code, resolved: 0 }
  const stmts = splitTopLevel(code)
  const preludeStmts = stmts.filter(s =>
    /^\s*function\b/.test(s) ||
    /^\s*\(function\b/.test(s) ||
    /^\s*(?:var|let|const)\s+[A-Za-z_$][\w$]*\s*=\s*function\b/.test(s) ||
    /^\s*(?:var|let|const)\s+[A-Za-z_$][\w$]*\s*=\s*\[/.test(s))
  if (!preludeStmts.length) return { code, resolved: 0 }
  // Definitions first, IIFEs last: the rotation IIFE runs immediately and
  // calls the decoder, so every helper it can reach must already exist.
  const isIife = s => /^\s*\(function\b/.test(s)
  const ordered = [...preludeStmts.filter(s => !isIife(s)), ...preludeStmts.filter(isIife)]
  const fnNames = []
  for (const s of ordered) {
    let m = /^\s*function\s+([A-Za-z_$][\w$]*)/.exec(s)
    if (m) fnNames.push(m[1])
    m = /^\s*(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*function\b/.exec(s)
    if (m) fnNames.push(m[1])
  }
  if (!fnNames.length) return { code, resolved: 0 }
  // Run the prelude in a vm context with a hard timeout: the rotation
  // IIFE is a `while` loop that only ends when its checksum matches, and
  // a hostile or broken input must never hang the bot. On timeout (or any
  // error) fall back to beautify + rename only.
  let sandbox
  try {
    const vm = require('node:vm')
    const ctx = vm.createContext({ console, decodeURIComponent, parseInt, parseFloat, String, Number, Math, JSON, Array, Object, Boolean, RegExp, Error })
    sandbox = vm.runInNewContext(
      ordered.join('\n') + '\nthis.__out = {' + [...new Set(fnNames)].join(',') + '};',
      ctx, { timeout: 5000 }) || ctx.__out
  } catch (_e) {
    if (process.env.DEOB_DEBUG) console.error('prelude eval failed:', _e.message)
    return { code, resolved: 0 }
  }
  if (process.env.DEOB_DEBUG) console.error('sandbox fns:', Object.keys(sandbox).join(','))
  if (process.env.DEOB_DEBUG) {
    const aliasNames = Object.keys(sandbox).filter(k => !fnNames.includes(k))
    console.error('aliases:', aliasNames.join(','))
  }
  // Local aliases: const _0xabc = _0xdef (the decoder behind another name).
  // Both declared (`const _0xabc = _0xdef;`) and bare (`_0xabc = _0xdef;`) forms.
  const aliasRes = [
    /(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*[,;]/g,
    /(?:^|[;,{]\s*)([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*[,;]/g,
  ]
  for (const re of aliasRes) {
    let am
    while ((am = re.exec(code)) !== null) {
      if (typeof sandbox[am[2]] === 'function' && !sandbox[am[1]]) sandbox[am[1]] = sandbox[am[2]]
    }
  }
  // Do not touch calls inside the rotation IIFE: it shuffles the array
  // while it runs, so a call there only has the right value in the
  // half-rotated state. Resolving it with the final state would corrupt
  // the checksum and the rotation itself.
  const rot = splitTopLevel(code).find(s => /^\s*\(function\b/.test(s) && /while/.test(s) && /shift/.test(s))
  const PLACEHOLDER = '/*__ROT_IIFE__*/'
  let working = code
  if (rot) working = code.replace(rot, PLACEHOLDER)
  // Replace decoder calls with the real strings. The call regex runs on
  // the whole code (not on string-split parts, because an RC4 call like
  // _0xabc(0x1, 'key') carries its key as a string literal, which the
  // splitter would cut the call in half around). Matches that start inside
  // a string literal are skipped via the string spans.
  const strParts = splitStrings(working)
  const strSpans = []
  {
    let off = 0
    for (const p of strParts) {
      if (p.type === 'str') strSpans.push([off, off + p.text.length])
      off += p.text.length
    }
  }
  const inString = (pos) => strSpans.some(([a, b]) => pos >= a && pos < b)
  let resolved = 0
  // RC4-encoded arrays call the decoder with a string key as 2nd arg:
  // _0xabc(0x123, 'key'). Numeric args and quoted-string args both count.
  const callRe = /\b([A-Za-z_$][\w$]*)\s*\(\s*(0x[0-9a-fA-F]+|\d+)\s*(?:,\s*(0x[0-9a-fA-F]+|\d+|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*)?\)/g
  const out = working.replace(callRe, (whole, name, a1, a2, offset) => {
    if (inString(offset)) return whole
    // Only call _0x… functions: those are the obfuscator's decoder (and
    // its aliases). Never call the user's own functions — they may have
    // side effects.
    if (!/^_0x[a-fA-F0-9]{3,}$/.test(name)) return whole
    const fn = sandbox[name]
    if (typeof fn !== 'function') return whole
    try {
      let second
      if (a2 === undefined) second = undefined
      else if (/^0x|^\d+$/.test(a2)) second = Number(a2)
      else second = JSON.parse(a2.replace(/^'|'$/g, '"').replace(/\\'/g, "'"))
      const v = second === undefined ? fn(Number(a1)) : fn(Number(a1), second)
      if (process.env.DEOB_DEBUG) console.error('call', name, a1, a2, '->', typeof v, JSON.stringify(v).slice(0, 40))
      if (typeof v === 'string') {
        resolved++
        return JSON.stringify(v)
      }
    } catch (_e) {
      if (process.env.DEOB_DEBUG) console.error('call', name, a1, a2, 'THREW', _e.message)
    }
    return whole
  })
  if (rot) return { code: out.replace(PLACEHOLDER, rot), resolved }
  return { code: out, resolved }
}

// ---------------------------------------------------------- identifier rename
function renameHexIdentifiers(code) {
  const parts = splitStrings(code)
  const map = new Map()
  let n = 0
  const re = /\b_0x[a-fA-F0-9]{3,}\b/g
  return parts.map(part => {
    if (part.type !== 'code') return part.text
    return part.text.replace(re, name => {
      if (!map.has(name)) map.set(name, 'v' + (++n))
      return map.get(name)
    })
  }).join('')
}

function deobfuscate(code) {
  if (!code || !code.trim()) throw new Error('No code to deobfuscate.')
  let out = beautify(code, { indent_size: 2, max_preserve_newlines: 2 })
  let totalResolved = 0
  for (let pass = 0; pass < 3; pass++) {
    const r = resolveStringArray(out)
    totalResolved += r.resolved
    out = r.code
    if (!r.resolved) break
    out = beautify(out, { indent_size: 2, max_preserve_newlines: 2 })
  }
  out = renameHexIdentifiers(out)
  // decode \xNN / \uNNNN escapes inside string literals
  out = splitStrings(out).map(p => (p.type === 'str' ? decodeEscapesInString(p.text) : p.text)).join('')
  out = beautify(out, { indent_size: 2, max_preserve_newlines: 2 })
  return { code: out, stringsResolved: totalResolved }
}

module.exports = { deobfuscate }
