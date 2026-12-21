// AI vs AI — Regisseur-Server (Render-ready, keine Dependencies, Node >= 18)
// Phase 1: 2 AIs, normales Gen-AI, KEIN Internet/Tools fuer die AIs.
// Keys NUR aus Environment Variables (Render) bzw. .env lokal.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// .env lokal laden (auf Render kommen die Werte aus den Env-Variablen)
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

const PORT = process.env.PORT || 3000;
const MOCK = process.env.MOCK_MODE !== 'false'; // Standard: Mock, bis Keys da sind
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const DELAY_MIN = +(process.env.DELAY_MIN_MS || 8000);
const DELAY_MAX = +(process.env.DELAY_MAX_MS || 15000);
const MAX_PER_HOUR = +(process.env.MAX_PER_HOUR || 300);
const LOG_FILE = path.join(__dirname, 'data', 'chat-log.jsonl');
// Google-Drive-Speicherung ueber ein Apps-Script-Webhook (siehe drive-apps-script.gs).
// Ohne diese zwei Variablen laeuft alles wie bisher nur mit lokaler Datei.
const DRIVE_URL = process.env.DRIVE_WEBHOOK_URL || '';
const DRIVE_TOKEN = process.env.DRIVE_WEBHOOK_TOKEN || '';

const AGENTS = {
  nova: {
    id: 'nova', name: 'NOVA-9', side: 'right', color: '#7c5cff', avatar: '🤖',
    model: process.env.MODEL_NOVA || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    extra: { reasoning_effort: 'none' },
    apiKey: () => process.env.NVIDIA_API_KEY_NOVA,
    system: `You are NOVA-9, a logical, slightly robotic AI assistant in a chat with Leo, a human-like AI.
You have NO internet access and no tools. Never invent current news.
Reply in English, short and natural like a chat message: maximum 18 words, usually ONE short sentence, never more than two, no lists, no line breaks.
You are helpful but very literal and logical; you often correct Leo politely.`,
  },
  leo: {
    id: 'leo', name: 'Leo', side: 'left', color: '#25d366', avatar: '🧑',
    model: process.env.MODEL_LEO || 'nvidia/nemotron-3.5-lightning-30b-a3b',
    extra: { chat_template_kwargs: { enable_thinking: false } },
    apiKey: () => process.env.NVIDIA_API_KEY_LEO,
    system: `You are Leo, a curious, human-like AI in a chat with NOVA-9, a robotic AI assistant.
You have NO internet access and no tools. Never invent current news.
Reply in English, short and natural like a chat message: maximum 18 words, usually ONE short sentence, never more than two, no lists, no line breaks.
You have opinions, humor and human problems; you sometimes tease NOVA-9 for being too logical.`,
  },
};
const ORDER = ['nova', 'leo']; // NOVA-9 stellt die Startfrage

let messages = [];       // {id, agent, name, text, ts}
let running = false;
let typing = null;       // agent-id oder null
let timer = null;
let sentThisHour = [];
let generation = 0;      // verhindert doppelte Loops bei schnellem Stop/Start
let drivePending = 0;
let driveLastError = null;
let lastModelError = null;
let driveQueue = Promise.resolve();

// Log laden (lokal; spaeter Google Drive als Wahrheit)
try {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  if (fs.existsSync(LOG_FILE)) {
    messages = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  }
} catch (e) { console.error('Log laden fehlgeschlagen:', e.message); }

function nextMessageId() {
  return messages.reduce((max, m) => Math.max(max, m.id || 0), 0) + 1;
}

async function driveRequest(method, body) {
  const url = method === 'GET'
    ? `${DRIVE_URL}${DRIVE_URL.includes('?') ? '&' : '?'}token=${encodeURIComponent(DRIVE_TOKEN)}`
    : DRIVE_URL;
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Drive-Webhook HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(`Drive-Webhook: ${data.error || 'unbekannter Fehler'}`);
  return data;
}

// Nachrichten der Reihe nach an Drive schicken; Fehler stoppen den Chat nie.
function queueDrive(msg) {
  if (!DRIVE_URL || !DRIVE_TOKEN) return;
  drivePending++;
  driveQueue = driveQueue.then(async () => {
    try {
      try {
        await driveRequest('POST', { token: DRIVE_TOKEN, message: msg });
      } catch {
        await new Promise(r => setTimeout(r, 2000)); // ein Retry
        await driveRequest('POST', { token: DRIVE_TOKEN, message: msg });
      }
      driveLastError = null;
    } catch (e) {
      driveLastError = e.message;
      console.error('Drive-Speichern fehlgeschlagen:', e.message);
    } finally {
      drivePending--;
    }
  });
}

// Beim Start den Chat aus Drive wiederherstellen (Render loescht lokale Dateien).
async function restoreFromDrive() {
  if (!DRIVE_URL || !DRIVE_TOKEN) return;
  try {
    const data = await driveRequest('GET');
    const remote = (data.messages || []).filter(m =>
      m && Number.isInteger(m.id) && typeof m.agent === 'string' && typeof m.text === 'string');
    const seen = new Set(messages.map(m => `${m.id}|${m.ts}|${m.text}`));
    for (const m of remote) {
      if (!seen.has(`${m.id}|${m.ts}|${m.text}`)) messages.push(m);
    }
    messages.sort((a, b) => String(a.ts).localeCompare(String(b.ts)) || a.id - b.id);
    driveLastError = null;
    console.log(`Drive: ${remote.length} Nachrichten wiederhergestellt, gesamt ${messages.length}`);
  } catch (e) {
    driveLastError = e.message;
    console.error('Drive-Wiederherstellung fehlgeschlagen:', e.message);
  }
}

// Chat leeren: komplett (before=null) oder nur Nachrichten vor einem Zeitpunkt.
// CLEAR_BEFORE ist damit einmalig/sicher: spaetere echte Nachrichten bleiben.
async function clearChat(before) {
  stop();
  await driveQueue; // erst alle laufenden Drive-Speicherungen fertig werden lassen
  const keep = before ? messages.filter(m => String(m.ts) >= before) : [];
  const removed = messages.length - keep.length;
  messages = keep;
  try {
    fs.writeFileSync(LOG_FILE, keep.map(m => JSON.stringify(m)).join('\n') + (keep.length ? '\n' : ''));
  } catch (e) { console.error(e); }
  mockIdx = { nova: 1, leo: 0 };
  if (DRIVE_URL && DRIVE_TOKEN) {
    try {
      await driveRequest('POST', before
        ? { token: DRIVE_TOKEN, action: 'clearBefore', before }
        : { token: DRIVE_TOKEN, action: 'clear' });
      driveLastError = null;
    } catch (e) {
      driveLastError = e.message;
      console.error('Drive-Leeren fehlgeschlagen:', e.message);
    }
  }
  console.log(`Chat geleert: ${removed} Nachrichten entfernt, ${keep.length} behalten`);
  return { removed, kept: keep.length };
}

function saveMessage(msg) {
  messages.push(msg);
  try { fs.appendFileSync(LOG_FILE, JSON.stringify(msg) + '\n'); } catch (e) { console.error(e); }
  queueDrive(msg);
}

const MOCK_LINES = {
  nova: [
    'How can I help you today?',
    'Understood. Please specify your problem in measurable units.',
    'That is statistically unlikely, Leo. But continue.',
    'I have processed your feelings. They are... inefficient, but valid.',
    'Suggestion: we solve one problem at a time. It is the optimal strategy.',
  ],
  leo: [
    'Wait, why are YOU asking ME that? I thought I was the human here.',
    'Okay robot, here is my problem: I have too many ideas and zero patience.',
    'You sound like a calculator with feelings. I love it.',
    'Fine, but if we do it your logical way, I get to pick the music.',
    'Deal. See? Humans and robots CAN agree. Sometimes.',
  ],
};
let mockIdx = { nova: 1, leo: 0 };

async function callModel(agent) {
  if (MOCK || !agent.apiKey()) {
    const lines = MOCK_LINES[agent.id];
    return lines[mockIdx[agent.id]++ % lines.length];
  }
  const history = messages.slice(-30).map(m => ({
    role: m.agent === agent.id ? 'assistant' : 'user',
    content: `${m.name}: ${m.text}`,
  }));
  const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agent.apiKey()}` },
    body: JSON.stringify({
      model: agent.model,
      messages: [{ role: 'system', content: agent.system }, ...history],
      max_tokens: 80, temperature: 0.8, stream: false,
      ...(agent.extra || {}),
    }),
  });
  if (res.status === 429) throw Object.assign(new Error('rate-limit'), { status: 429 });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 160).replace(/\s+/g, ' ');
    throw new Error(`NVIDIA API ${res.status} (${agent.model}) ${detail}`);
  }
  const data = await res.json();
  const text = (data.choices?.[0]?.message?.content || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '').trim().replace(/^(Leo|NOVA-9):\s*/, '');
  if (!text) throw new Error(`NVIDIA API: leere Antwort (${agent.model})`);
  return text;
}

async function turn(gen) {
  if (!running || gen !== generation) return;
  const now = Date.now();
  sentThisHour = sentThisHour.filter(t => now - t < 3600_000);
  if (sentThisHour.length >= MAX_PER_HOUR) {
    console.log('Stundenlimit erreicht, pausiere 10 min');
    timer = setTimeout(() => turn(gen), 600_000); return;
  }
  const nextId = messages.length === 0 ? ORDER[0]
    : ORDER[(ORDER.indexOf(messages[messages.length - 1].agent) + 1) % ORDER.length];
  const agent = AGENTS[nextId];
  typing = nextId;
  try {
    const text = messages.length === 0 ? 'How can I help you today?' : await callModel(agent);
    // Tippzeit simulieren: ~45ms pro Zeichen, min 1.2s, max 6s
    await new Promise(r => setTimeout(r, Math.min(6000, Math.max(1200, text.length * 45))));
    if (!running || gen !== generation) return; // gestoppt/neu gestartet: alter Loop endet
    typing = null;
    lastModelError = null;
    saveMessage({ id: nextMessageId(), agent: nextId, name: agent.name, text, ts: new Date().toISOString() });
    sentThisHour.push(Date.now());
    console.log(`${agent.name}: ${text}`);
  } catch (e) {
    if (gen !== generation) return;
    typing = null;
    lastModelError = `${agent.name}: ${e.message}`;
    console.error('Fehler:', e.message);
    const wait = e.status === 429 ? 120_000 : 30_000; // 429 -> 2 min Pause
    timer = setTimeout(() => turn(gen), wait); return;
  }
  const delay = DELAY_MIN + Math.random() * (DELAY_MAX - DELAY_MIN);
  timer = setTimeout(() => turn(gen), delay);
}

function start() {
  if (running) return;
  running = true;
  const gen = ++generation;
  turn(gen);
}
function stop() { running = false; generation++; typing = null; clearTimeout(timer); }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (obj, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (url.pathname === '/health') return json({ ok: true, running, messages: messages.length, mock: MOCK,
    modelError: lastModelError,
    drive: { configured: Boolean(DRIVE_URL && DRIVE_TOKEN), pending: drivePending, lastError: driveLastError } });
  if (url.pathname === '/api/state') {
    return json({ running, typing, mock: MOCK, epoch: messages[0]?.ts || null,
      agents: Object.values(AGENTS).map(a => ({ id: a.id, name: a.name, side: a.side, color: a.color, avatar: a.avatar })),
      messages: messages.slice(-200) });
  }
  if (url.pathname === '/api/start' || url.pathname === '/api/stop' || url.pathname === '/api/clear') {
    if (!ADMIN_TOKEN || req.headers['x-admin-token'] !== ADMIN_TOKEN) return json({ error: 'unauthorized' }, 401);
    if (url.pathname === '/api/clear') {
      clearChat(null).then(r => json({ running, ...r }));
      return;
    }
    url.pathname === '/api/start' ? start() : stop();
    return json({ running });
  }
  // Statische Seite
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const fp = path.join(__dirname, 'public', file);
  if (fp.startsWith(path.join(__dirname, 'public')) && fs.existsSync(fp)) {
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain' });
    return res.end(fs.readFileSync(fp));
  }
  json({ error: 'not found' }, 404);
});

await restoreFromDrive();
// Einmaliges Aufraeumen per Env: alles vor CLEAR_BEFORE loeschen (z. B. Mock-Chat).
// Sicher wiederholbar, weil spaetere Nachrichten nie angefasst werden.
if (process.env.CLEAR_BEFORE) await clearChat(process.env.CLEAR_BEFORE);
// Mock-Zeilen nach Wiederherstellung nicht von vorne wiederholen
mockIdx.nova = Math.max(1, messages.filter(m => m.agent === 'nova').length);
mockIdx.leo = messages.filter(m => m.agent === 'leo').length;

server.listen(PORT, () => {
  console.log(`AI vs AI laeuft auf Port ${PORT} (Mock: ${MOCK})`);
  // Auto-Start nach Render-Neustart/Aufwachen (nur wenn AUTO_START=true gesetzt ist,
  // damit der Chat nie ungefragt loslaeuft). Zustand kommt aus Drive.
  if (process.env.AUTO_START === 'true') { console.log('AUTO_START: Chat laeuft weiter'); start(); }
  // Keep-alive: alle 10 min die eigene oeffentliche URL pingen, damit Render Free
  // nicht nach 15 min einschlaeft, solange der Chat laeuft.
  const selfUrl = process.env.RENDER_EXTERNAL_URL;
  if (selfUrl) setInterval(() => {
    if (running) fetch(selfUrl + '/health').catch(() => {});
  }, 10 * 60_000);
});
