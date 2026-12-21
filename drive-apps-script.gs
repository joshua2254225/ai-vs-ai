// AI vs AI — Google-Drive-Speicher (Google Apps Script)
//
// Einrichtung (einmalig, ca. 3 Minuten):
// 1. script.google.com oeffnen -> "Neues Projekt"
// 2. Diesen ganzen Code einfuegen (vorhandenen Code ersetzen)
// 3. Projekteinstellungen (Zahnrad) -> Skripteigenschaften ->
//    Eigenschaft DRIVE_WEBHOOK_TOKEN hinzufuegen, Wert = ein ausgedachtes
//    geheimes Passwort (nur du kennst es)
// 4. "Bereitstellen" -> "Neue Bereitstellung" -> Typ "Web-App"
//    Ausfuehren als: Ich | Zugriff: Jeder
//    (Der Token schuetzt den Zugriff; ohne Token geht nichts.)
// 5. Die Web-App-URL kopieren und auf Render als Env-Variablen eintragen:
//    DRIVE_WEBHOOK_URL   = die kopierte URL
//    DRIVE_WEBHOOK_TOKEN = dasselbe Passwort wie in Schritt 3
//
// Das Skript erstellt selbst einen separaten Ordner "ai-vs-ai-chat"
// in deinem Drive mit der Datei chat-log.jsonl (eine Zeile pro Nachricht).

var FOLDER_NAME = 'ai-vs-ai-chat';
var FILE_NAME = 'chat-log.jsonl';

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function tokenOk_(token) {
  var expected = PropertiesService.getScriptProperties()
    .getProperty('DRIVE_WEBHOOK_TOKEN');
  return Boolean(expected) && token === expected;
}

// Alle gleichnamigen Ordner/Dateien einsammeln: Drive erlaubt Duplikate,
// und getFoldersByName/getFilesByName liefern sonst mal die eine, mal die
// andere Datei (Chat wuerde bei jedem Neustart von vorne beginnen).
function listFiles_() {
  var out = [];
  var folders = DriveApp.getFoldersByName(FOLDER_NAME);
  var sawFolder = false;
  while (folders.hasNext()) {
    sawFolder = true;
    var files = folders.next().getFilesByName(FILE_NAME);
    while (files.hasNext()) out.push(files.next());
  }
  if (!sawFolder) {
    out.push(DriveApp.createFolder(FOLDER_NAME).createFile(FILE_NAME, ''));
  } else if (!out.length) {
    var f = DriveApp.getFoldersByName(FOLDER_NAME).next();
    out.push(f.createFile(FILE_NAME, ''));
  }
  out.sort(function (a, b) { return a.getDateCreated() - b.getDateCreated(); });
  return out;
}

function readMessages_() {
  var seen = {}, out = [];
  listFiles_().forEach(function (file) {
    var content = file.getBlob().getDataAsString().trim();
    if (!content) return;
    content.split('\n').filter(Boolean).forEach(function (line) {
      try {
        var m = JSON.parse(line);
        var key = m.id + '|' + m.ts + '|' + m.text;
        if (!seen[key]) { seen[key] = true; out.push(m); }
      } catch (e) {}
    });
  });
  out.sort(function (a, b) {
    return String(a.ts).localeCompare(String(b.ts)) || a.id - b.id;
  });
  return out;
}

// In die aelteste Datei schreiben, Duplikate leeren: eine einzige Wahrheit.
function writeAll_(messages) {
  var files = listFiles_();
  var content = messages.map(function (m) { return JSON.stringify(m); }).join('\n')
    + (messages.length ? '\n' : '');
  files[0].setContent(content);
  for (var i = 1; i < files.length; i++) files[i].setContent('');
}

// Chat wiederherstellen (Server-Start)
function doGet(e) {
  if (!tokenOk_(e.parameter.token)) return json_({ ok: false, error: 'unauthorized' });
  return json_({ ok: true, messages: readMessages_() });
}

// Eine Nachricht anhaengen (doppelte IDs werden ignoriert).
// Aktionen: {action:'clear'} leert den Chat komplett,
// {action:'clearBefore', before:'<ISO-Zeit>'} loescht nur aeltere Nachrichten
// (einmaliges Aufraeumen, spaetere Nachrichten bleiben sicher erhalten).
function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  if (!tokenOk_(body.token)) return json_({ ok: false, error: 'unauthorized' });
  if (body.action === 'clear' || body.action === 'clearBefore') {
    var lock2 = LockService.getScriptLock();
    lock2.waitLock(10000);
    try {
      var keep = body.action === 'clear' ? []
        : readMessages_().filter(function (m) { return String(m.ts) >= String(body.before); });
      writeAll_(keep);
      return json_({ ok: true, count: keep.length });
    } finally {
      lock2.releaseLock();
    }
  }
  var msg = body.message;
  if (!msg || typeof msg.id !== 'number' || typeof msg.text !== 'string') {
    return json_({ ok: false, error: 'invalid message' });
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var existing = readMessages_();
    // IDs wiederholen sich nach einem Clear: Duplikat = id+Zeit+Text
    var duplicate = existing.some(function (m) {
      return m.id === msg.id && m.ts === msg.ts && m.text === msg.text;
    });
    if (!duplicate) writeAll_(existing.concat([msg]));
    return json_({ ok: true, count: existing.length + (duplicate ? 0 : 1) });
  } finally {
    lock.releaseLock();
  }
}
