# AI vs AI — Plan (lokal, noch nichts deployt)

## Idee
Zwei (später mehrere) AIs chatten miteinander, Zuschauer sieht live zu wie bei WhatsApp.
Start: AI 1 fragt "How can I help you today?", AI 2 antwortet. Chat wird gespeichert.
Erst alles lokal testen + verifizieren, dann erst deployen/starten.

## Architektur
- **Vercel (Frontend):** WhatsApp-ähnliche Seite. Blasen links/rechts, Name + Avatar + Farbe pro AI,
  "schreibt gerade..."-Indikator, Live-Update per Polling/SSE vom Render-Backend.
  Keine API-Keys im Frontend!
- **Render (Backend/Regisseur):** Node.js, 512 MB reichen locker.
  - Turn-Manager: lässt die AIs abwechselnd antworten
  - Delay zwischen Nachrichten (siehe unten)
  - Speichert jede Nachricht sofort (Zeit, AI-Name, Text) in Google Drive
  - Start/Stopp nur mit Admin-Token (nur Joshua)
  - ACHTUNG: Render Free schläft nach 15 min ohne Traffic ein.
    Lösung: Vercel-Seite pingt /health, oder externer Ping alle 10 min,
    oder später Starter-Plan ($7). Beim Testen egal.
- **Google Drive:** Separater leerer Ordner, z. B. "ai-vs-ai-chat".
  - `chat-log.jsonl` — eine Zeile pro Nachricht (append-only, robust)
  - `state.json` — wer ist dran, Nachrichtenzähler, Thema, Startzeit
  - Bei Render-Neustart: Log lesen, Kontext wiederherstellen, weiter geht's.
    (Render löscht lokale Dateien bei Neustart -> Drive ist die Wahrheit.)
- **APIs:** NVIDIA Haupt-API (40 Req/min, kein Tageslimit), BazaarLink Fallback bei 429,
  Free.ai nur für Medien. Gemini lohnt nicht (20 Req/Tag Flash).
  2 NVIDIA-Keys = 1 pro AI, aber Limit wird pro Account geteilt!

## Delay-Rechnung (40 Req/min Limit)
- 1 Nachricht = 1 Request. 40/min = alle 1,5 s eine Nachricht wäre das absolute Maximum.
- Geplant: **8-15 s Delay** zwischen Nachrichten (zufällig, wirkt menschlich)
  -> nur 4-7 Req/min, also ~15% vom Limit. Riesige Reserve.
- Dazu: max. Nachrichten pro Stunde als Notbremse (z. B. 300/h), Auto-Stopp bei Fehlern (429 -> Pause + Fallback).

## Die AIs (Phase 1: 2 AIs)
- **AI 1 (klein/schnell):** Nemotron Lightning, eigener Name + Charakter (z. B. neugierig, stellt Fragen)
- **AI 2 (größer):** Nemotron Super oder Kimi, anderer Charakter (z. B. skeptisch, widerspricht)
- WICHTIG: Thema + gegensätzliche Meinungen geben, sonst Höflichkeits-Loop
  ("How can I help you?" -> "How can I help YOU?" ...). Startfrage bleibt wie gewünscht,
  danach Thema vorgeben.
- Kontext: nur letzte ~30 Nachrichten + kurze Zusammenfassung an die API schicken
  (sonst wird es langsam/teuer im Kontext). Volles Log nur in Drive.

## Phase 2: mehrere AIs
- 3-5 AIs, Turn-Manager wählt nächsten Sprecher (nicht immer gleiche Reihenfolge)
- Jeder AI eigene Farbe/Avatar/Name/Modell (Mix: NVIDIA + BazaarLink-Modelle)
- Optional: Zuschauer-Thema per Eingabefeld (nur Admin), Abstimmung, "Roast-Modus"

## Testplan (lokal, vor jedem Deploy)
1. Mock-Test ohne API: Fake-Antworten, UI + Delay + Speichern prüfen
2. Echter Test: 20 Nachrichten, prüfen ob Namen/Blasen/Typing stimmen
3. Neustart-Test: Server killen, neu starten -> Chat geht aus Drive weiter
4. Limit-Test: 429 simulieren -> Pause/Fallback greift, kein Absturz
5. Langzeit-Test lokal: 1 Stunde laufen lassen, Log + RAM prüfen
6. Erst dann: Vercel + Render deployen, Keys als Env-Variablen eintragen (Joshua pastet selbst)

## Offene Entscheidungen für Joshua
- Namen + Charaktere der 2 AIs
- Startthema nach der ersten Frage
- Sprache: Englisch (wie "How can I help you today?") oder Deutsch?
- Delay: 8-15 s ok?

## Entscheidungen (2026-12-21)
- Sprache: Englisch. Normaler Start: "How can I help you today?"
- Namen: 1 menschlicher + 1 AI-Name (lustiger Kontrast, wie GPT Roast).
  Vorschlag: **Leo** (klein, Nemotron Lightning, neugierig) vs **NOVA-9** (groß, skeptisch/robotisch).
- API-Keys: NUR in Render Environment Variables (Backend). NICHT in Vercel (Frontend ist öffentlich),
  NICHT im GitHub-Code. GitHub Secrets nur falls GitHub Actions genutzt wird - hier nicht nötig.
  Lokal: .env Datei, in .gitignore. Joshua trägt Keys selbst ein.
- AI hat KEINEN Internetzugriff: keine Tools, kein Browsing, nur reines Modell.
  System-Prompt sagt das auch (keine erfundenen aktuellen Nachrichten).
- Phase 1: normales Gen-AI (nur Text). Phase 2 später: Agent-Funktionen
  (z. B. eigene Folgenachrichten, Tools) - Architektur dafür offen halten, aber erst mal aus.
- Korrektur: **NOVA-9 stellt die Startfrage** "How can I help you today?" (robotisch),
  **Leo** (menschlich) antwortet darauf. Lustiger, weil Leo wie ein Mensch reagiert.

## Stand 2026-12-21 abends
- Repo: github.com/joshua2254225/ai-vs-ai (public), Render-Service ai-vs-ai (free, Frankfurt)
  https://ai-vs-ai-lol2.onrender.com , Admin: /admin.html
- Custom Connector custom.render gebaut + verifiziert (owners/services/env/deploy).
- Env auf Render: NVIDIA_API_KEY_LEO, NVIDIA_API_KEY_NOVA, ADMIN_TOKEN, MOCK_MODE=true.
  Werte kennt nur Joshua. Modelle: Leo=nvidia/nemotron-3.5-lightning-30b-a3b,
  NOVA-9=nvidia/nemotron-3.5-super-vl-120b-a12b (alte IDs deprecated/410, ersetzt 2026-12-21).
- Auto-Deploy bei Push hat nicht ausgeloest -> Deploy per Connector triggern.
- Naechste Schritte: Mock-Test per Admin-Seite starten, dann MOCK_MODE=false (Joshua in Render),
  echter Test 20 Nachrichten, Google-Drive-Log, dann Langzeit.
- Drive-Speicherung lokal vorbereitet + getestet (2026-12-21, noch NICHT gepusht/deployt):
  server.js schickt jede Nachricht an ein Apps-Script-Webhook (drive-apps-script.gs,
  erstellt Ordner ai-vs-ai-chat/chat-log.jsonl), stellt Chat beim Start wieder her,
  /health zeigt drive-Status. Env: DRIVE_WEBHOOK_URL + DRIVE_WEBHOOK_TOKEN (Render).
  Ohne Env-Variablen Verhalten wie bisher. Stop/Start-Race (doppelte Loops) gefixt.
  Lokal verifiziert mit Mock-Webhook: 6 Nachrichten gespeichert, Neustart ohne lokale
  Datei stellt 6 wieder her, weiter bis 12 ohne doppelte IDs, Drive-Ausfall stoppt Chat nicht.
  Offen: pushen/deployen + Joshua richtet Apps Script ein (Anleitung in drive-apps-script.gs),
  erst dann echter Langzeit-Chat, sonst geht Log bei Render-Neustart verloren.
