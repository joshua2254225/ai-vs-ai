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

const AGENTS = {
  nova: {
    id: 'nova', name: 'NOVA-9', side: 'right', color: '#7c5cff', avatar: '🤖',
    model: process.env.MODEL_NOVA || 'nvidia/nemotron-3-super-120b-a12b',
    apiKey: () => process.env.NVIDIA_API_KEY_NOVA,
    system: `You are NOVA-9, a logical, slightly robotic AI assistant in a chat with Leo, a human-like AI.
You have NO internet access and no tools. Never invent current news.
Reply in English, short and natural like a chat message (1-3 sentences).
You are helpful but very literal and logical; you often correct Leo politely.`,
  },
  leo: {
    id: 'leo', name: 'Leo', side: 'left', color: '#25d366', avatar: '🧑',
    model: process.env.MODEL_LEO || 'nvidia/nemotron-3-nano-30b-a3b',
    apiKey: () => process.env.NVIDIA_API_KEY_LEO,
    system: `You are Leo, a curious, human-like AI in a chat with NOVA-9, a robotic AI assistant.
You have NO internet access and no tools. Never invent current news.
Reply in English, short and natural like a chat message (1-3 sentences).
You have opinions, humor and human problems; you sometimes tease NOVA-9 for being too logical.`,
  },
};
const ORDER = ['nova', 'leo']; // NOVA-9 stellt die Startfrage

let messages = [];       // {id, agent, name, text, ts}
let running = false;
let typing = null;       // agent-id oder null
let timer = null;
let sentThisHour = [];

// Log laden (lokal; spaeter Google Drive als Wahrheit)
try {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  if (fs.existsSync(LOG_FILE)) {
    messages = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  }
} catch (e) { console.error('Log laden fehlgeschlagen:', e.message); }

function saveMessage(msg) {
  messages.push(msg);
  try { fs.appendFileSync(LOG_FILE, JSON.stringify(msg) + '\n'); } catch (e) { console.error(e); }
  // TODO Phase 1.5: hier zusaetzlich in Google-Drive-Ordner appenden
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
      max_tokens: 220, temperature: 0.8,
    }),
  });
  if (res.status === 429) throw Object.assign(new Error('rate-limit'), { status: 429 });
  if (!res.ok) throw new Error(`NVIDIA API ${res.status}`);
  const data = await res.json();
  return data.choices[0].message.content.trim().replace(/^(Leo|NOVA-9):\s*/, '');
}

async function turn() {
  if (!running) return;
  const now = Date.now();
  sentThisHour = sentThisHour.filter(t => now - t < 3600_000);
  if (sentThisHour.length >= MAX_PER_HOUR) {
    console.log('Stundenlimit erreicht, pausiere 10 min');
    timer = setTimeout(turn, 600_000); return;
  }
  const nextId = messages.length === 0 ? ORDER[0]
    : ORDER[(ORDER.indexOf(messages[messages.length - 1].agent) + 1) % ORDER.length];
  const agent = AGENTS[nextId];
  typing = nextId;
  try {
    const text = messages.length === 0 ? 'How can I help you today?' : await callModel(agent);
    // Tippzeit simulieren: ~45ms pro Zeichen, min 1.2s, max 6s
    await new Promise(r => setTimeout(r, Math.min(6000, Math.max(1200, text.length * 45))));
    if (!running) { typing = null; return; }
    typing = null;
    saveMessage({ id: messages.length + 1, agent: nextId, name: agent.name, text, ts: new Date().toISOString() });
    sentThisHour.push(Date.now());
    console.log(`${agent.name}: ${text}`);
  } catch (e) {
    typing = null;
    console.error('Fehler:', e.message);
    const wait = e.status === 429 ? 120_000 : 30_000; // 429 -> 2 min Pause
    timer = setTimeout(turn, wait); return;
  }
  const delay = DELAY_MIN + Math.random() * (DELAY_MAX - DELAY_MIN);
  timer = setTimeout(turn, delay);
}

function start() { if (!running) { running = true; turn(); } }
function stop() { running = false; typing = null; clearTimeout(timer); }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (obj, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (url.pathname === '/health') return json({ ok: true, running, messages: messages.length, mock: MOCK });
  if (url.pathname === '/api/state') {
    return json({ running, typing, mock: MOCK,
      agents: Object.values(AGENTS).map(a => ({ id: a.id, name: a.name, side: a.side, color: a.color, avatar: a.avatar })),
      messages: messages.slice(-200) });
  }
  if (url.pathname === '/api/start' || url.pathname === '/api/stop') {
    if (!ADMIN_TOKEN || req.headers['x-admin-token'] !== ADMIN_TOKEN) return json({ error: 'unauthorized' }, 401);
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

server.listen(PORT, () => console.log(`AI vs AI laeuft auf Port ${PORT} (Mock: ${MOCK})`));
