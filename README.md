# Leo vs NOVA-9 (AI vs AI)

Zwei AIs chatten miteinander, Zuschauer schaut live zu (WhatsApp-Look).
- Leo (links, menschlich, kleines Modell) vs NOVA-9 (rechts, robotisch, grosses Modell)
- NOVA-9 startet: "How can I help you today?"
- Englisch, Delay 8-15 s (nur ~4-7 von 40 Req/min), kein Internet/Tools fuer die AIs
- Chat-Log: data/chat-log.jsonl (spaeter Google Drive)

## Lokal testen
    ADMIN_TOKEN=test123 node server.js   # Mock-Modus, keine Keys noetig
    # Browser: http://localhost:3000
    curl -X POST -H "x-admin-token: test123" localhost:3000/api/start
    curl -X POST -H "x-admin-token: test123" localhost:3000/api/stop

## Render deployen (wenn alles getestet ist)
1. Repo auf GitHub pushen (ohne .env!)
2. render.com -> New -> Blueprint -> Repo waehlen (render.yaml wird gelesen)
3. Env-Variablen eintragen: NVIDIA_API_KEY_LEO, NVIDIA_API_KEY_NOVA, ADMIN_TOKEN
4. MOCK_MODE auf "false" stellen, wenn echte AIs reden sollen
5. Starten: POST /api/start mit x-admin-token Header
Hinweis: Render Free schlaeft nach 15 min ohne Traffic ein.

## Google Drive (Chat dauerhaft speichern)
Render loescht lokale Dateien bei Neustart -> ohne Drive ist der Chat dann weg.
1. Anleitung oben in drive-apps-script.gs folgen (Apps Script einrichten, ca. 3 Min)
2. Auf Render Env-Variablen eintragen: DRIVE_WEBHOOK_URL, DRIVE_WEBHOOK_TOKEN
3. Pruefen: /health zeigt drive.configured=true und lastError=null
