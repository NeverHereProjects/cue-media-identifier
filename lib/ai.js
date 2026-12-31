/**
 * AI provider abstraction for CUE.
 *
 * Cloud mode (no PC required): set AI_API_KEY, AI_PROVIDER, AI_MODEL.
 *   AI_PROVIDER = anthropic | openai | openrouter | google
 * Local mode (PC must be running): uses the local OpenCode CLI (big-pickle).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const KEY = process.env.AI_API_KEY || '';
const PROVIDER = (process.env.AI_PROVIDER || 'anthropic').toLowerCase();
const MODEL = process.env.AI_MODEL || (
  PROVIDER === 'anthropic' ? 'claude-sonnet-4-5'
    : PROVIDER === 'openrouter' ? 'anthropic/claude-sonnet-4.5'
      : PROVIDER === 'google' ? 'gemini-3.5-flash-lite'
        : 'gpt-4o-mini'
);
// Google retired gemini-2.5-flash for new users (404); remap known-deprecated names.
const MODEL_ALIASES = {
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite'
};
const EFFECTIVE_MODEL = PROVIDER === 'google' ? (MODEL_ALIASES[MODEL] || MODEL) : MODEL;

function discoverCli() {
  if (process.env.OPENCODE_CLI && fs.existsSync(process.env.OPENCODE_CLI)) return process.env.OPENCODE_CLI;
  const roots = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'rune-opencode.stable', 'cli') : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'rune-opencode.stable', 'cli') : null,
    path.join(process.env.HOME || '', '.local', 'share', 'opencode')
  ].filter(Boolean);
  const found = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root)) {
      const exe = path.join(root, entry, process.platform === 'win32' ? 'opencode-cli.exe' : 'opencode-cli');
      if (fs.existsSync(exe)) found.push({ file: exe, mtime: fs.statSync(exe).mtimeMs });
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found.length ? found[0].file : (process.platform === 'win32' ? 'opencode-cli.exe' : 'opencode-cli');
}
const CLI = discoverCli();

async function fetchText(url, options, timeoutMs = 60000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...options, signal: controller.signal });
    const text = await r.text();
    if (!r.ok) throw new Error(`${PROVIDER} API ${r.status}: ${text.slice(0, 240)}`);
    return text;
  } finally { clearTimeout(timer); }
}

async function askCloud(prompt) {
  if (PROVIDER === 'anthropic') {
    const raw = await fetchText('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 600,
        temperature: 0,
        system: 'You are CUE, an exacting music and film identification engine. Always respond with only the requested JSON object.',
        messages: [{ role: 'user', content: prompt }]
      })
    });
    const data = JSON.parse(raw);
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  }

  if (PROVIDER === 'google') {
    // New AQ. keys require header auth; send both header and query param for compatibility.
    const raw = await fetchText(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(EFFECTIVE_MODEL)}:generateContent?key=${encodeURIComponent(KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0, maxOutputTokens: 600 } })
    });
    const data = JSON.parse(raw);
    return ((data.candidates || [])[0]?.content?.parts || []).map(p => p.text || '').join('\n');
  }

  // openai / openrouter (OpenAI-compatible chat completions)
  const base = PROVIDER === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1';
  const raw = await fetchText(base + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': 'Bearer ' + KEY,
      ...(PROVIDER === 'openrouter' ? { 'HTTP-Referer': 'https://www.cue.find.io', 'X-Title': 'CUE' } : {})
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 600,
      messages: [
        { role: 'system', content: 'You are CUE, an exacting music and film identification engine. Always respond with only the requested JSON object.' },
        { role: 'user', content: prompt }
      ]
    })
  });
  const data = JSON.parse(raw);
  return (data.choices || [])[0]?.message?.content || '';
}

function runCli(prompt, timeoutMs = 65000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(CLI, ['run', prompt], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      if (!settled) { settled = true; child.kill('SIGKILL'); reject(new Error('AI request timed out')); }
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) return reject(new Error('AI CLI failed: ' + String(stderr).slice(0, 200)));
      resolve(stdout);
    });
  });
}

const queue = [];
let active = 0;
const CONCURRENCY = 2;
function askLocal(prompt) {
  return new Promise((resolve, reject) => {
    queue.push({ prompt, resolve, reject });
    const pump = () => {
      while (active < CONCURRENCY && queue.length) {
        const job = queue.shift();
        active++;
        runCli(job.prompt).then(job.resolve, job.reject).finally(() => { active--; pump(); });
      }
    };
    pump();
  });
}

async function askAI(prompt) {
  if (KEY) return askCloud(prompt);
  return askLocal(prompt);
}

/**
 * Send an audio clip (base64) for identification.
 * Google (Gemini audio) and OpenAI/OpenRouter (input_audio) are supported.
 * Anthropic's API does not accept audio input.
 */
async function askAIAudio(audioBase64, mimeType, prompt) {
  if (!KEY) throw new Error('Audio recognition needs a cloud AI key (set AI_API_KEY on the host).');
  if (PROVIDER === 'google') {
    const raw = await fetchText(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(EFFECTIVE_MODEL)}:generateContent?key=${encodeURIComponent(KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: audioBase64 } }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 900 }
      })
    }, 90000);
    const data = JSON.parse(raw);
    return ((data.candidates || [])[0]?.content?.parts || []).map(p => p.text || '').join('\n');
  }
  if (PROVIDER === 'openai' || PROVIDER === 'openrouter') {
    const base = PROVIDER === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1';
    const format = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : mimeType.includes('webm') ? 'webm' : 'mp3';
    const raw = await fetchText(base + '/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer ' + KEY,
        ...(PROVIDER === 'openrouter' ? { 'HTTP-Referer': 'https://www.cue.find.io', 'X-Title': 'CUE' } : {})
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        max_tokens: 900,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'input_audio', input_audio: { data: audioBase64, format } }
          ]
        }]
      })
    }, 90000);
    const data = JSON.parse(raw);
    return (data.choices || [])[0]?.message?.content || '';
  }
  throw new Error(`Audio recognition is not supported by provider "${PROVIDER}". Use google or openai.`);
}

function canAudio() {
  return Boolean(KEY && (PROVIDER === 'google' || PROVIDER === 'openai' || PROVIDER === 'openrouter'));
}

function info() {
  return KEY
    ? { mode: 'cloud', engine: `Cloud AI (${PROVIDER}: ${EFFECTIVE_MODEL})`, localCli: false, canAudio: canAudio() }
    : { mode: 'local', engine: 'OpenCode AI (big-pickle)', localCli: fs.existsSync(CLI), canAudio: false };
}

module.exports = { askAI, askAIAudio, canAudio, info, queueLength: () => queue.length, activeCount: () => active };
