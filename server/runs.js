'use strict';
// Steuert einen Durchlauf: Nachricht speichern, Kontext bauen, Anbieter starten,
// Antwort streamen, Dateiänderungen sichern und den Arbeitsstand aktualisieren.
const { fsp, path, newId, nowIso, resolveInside, writeTextAtomic, truncate } = require('./util');
const ws = require('./workspace');
const ctx = require('./context');
const importer = require('./importer');
const sortieren = require('./sortieren');
const word = require('./word');
const abgabe = require('./abgabe');
const stil = require('./stil');
const schreibskills = require('./schreibskills');
const erstellen = require('./erstellen');
const ordnung = require('./ordnung');
const extract = require('./extract');
const { kindOf } = require('./extract');
const { GRUENDLICHKEIT } = require('./providers/models');

// Ein Chat-Entwurf (Text in der Antwort statt in einer Datei) braucht mindestens so viele Wörter, damit die App
// die Schreib-Skills einfordert. Normale Chat-Antworten sind kürzer (höchstens 40 Wörter).
const CHAT_ENTWURF_WOERTER = 60;
const MAX_NACHARBEIT = 2; // Überarbeitungsdurchläufe nach dem Scan, je Antwort
const MAX_ARG_PROMPT = 24000;
const RETRY_DELAY_MS = Number(process.env.MANGO_RETRY_DELAY_MS || 3000);

function autoTitle(text, attachments) {
  let t = String(text || '').split('\n').find((l) => l.trim()) || '';
  t = t.replace(/[#*_`>[\]]/g, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(hallo|hi|hey|moin|guten (morgen|tag|abend))[,!.\s]+/i, '');
  t = t.replace(/^(kannst du( mir)?|könntest du( mir)?|bitte|hilf mir( bitte)?( dabei)?,?|ich (möchte|will|brauche|würde gern(e)?))\s+/i, '');
  t = t.replace(/^(mir\s+)?(dabei\s+)?helfen,?\s+/i, '');
  t = t.replace(/[?!.:,;]+$/, '').trim();
  t = t.split(/(?<=[^\s.]{2})[.!?](?=\s+[A-ZÄÖÜ]|$)/)[0].trim(); // erster Satz (Abkürzungen wie „z. B.“ bleiben)
  // „ein Exposé zu schreiben (und …)“ → „Exposé schreiben“
  const zu = /^(?:(?:ein|eine|einen|mein|meine|meinen|die|das|den|der)\s+)?(.{3,40}?)\s+zu\s+([\wäöüß]+)(?:\s+und\b.*)?$/i.exec(t);
  if (zu) t = `${zu[1]} ${zu[2]}`;
  if (!t && attachments && attachments.length) t = `Datei: ${attachments[0].name}`;
  if (!t) return 'Neuer Chat';
  if (t.length > 48) {
    t = t.slice(0, 48);
    const cut = t.lastIndexOf(' ');
    if (cut > 24) t = t.slice(0, cut);
    t = `${t}…`;
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function errorHint(kind, providerState, model = '') {
  if ((kind === 'anmeldung' || kind === 'vertrauen') && providerState && providerState.hint) return providerState.hint;
  if (kind === 'modell') {
    const name = providerState ? providerState.name : 'dem Anbieter';
    return {
      text: model
        ? `Das Modell „${model}“ ist bei ${name} nicht verfügbar oder für dein Konto nicht freigeschaltet. Wähle ein anderes Modell.`
        : `${name} meldet ein Problem mit dem Modell. Wähle ein Modell aus.`,
      aktion: 'modell',
    };
  }
  if (kind === 'limit') return { text: 'Der Anbieter ist gerade überlastet oder dein Nutzungslimit ist erreicht. Warte etwas oder wechsle den Anbieter.' };
  if (kind === 'netz') return { text: 'Keine Verbindung zum Anbieter. Prüfe die Internetverbindung und versuche es erneut.' };
  return null;
}

// Schreibaufgaben erkennen: dann erinnert die App ausdrücklich an die Schreib-Skills.
const SCHREIBAUFGABE = /(schreib|formulier|eintrag|trag\b.*\bein|ergänz|überarbeit|umschreib|verbesser|korrigier|kürz|lerntagebuch|expos[eé]|kapitel|einleitung|fazit|schluss|absatz|e-?mail|mail an|text|entwurf|zusammenfass|reflexion|präsentation|praesentation|folie|powerpoint|pptx|\bpdf\b|\bword\b|\bexcel\b|dokument|erstell|handout|thesenpapier|bericht|brief|anschreiben|notiz)/i;

// Wörter einer Chat-Antwort ohne Steuerblöcke.
function chatWoerter(text) {
  return String(text || '').replace(/```[\s\S]*?(?:```|$)/g, ' ').split(/\s+/).filter((w) => /[\wäöüß]/i.test(w)).length;
}

// Texte, die der Assistent in diesem Durchlauf in Dateien geschrieben hat (nur neuer Text).
async function geschriebeneTexte(project, { dateien, ergebnisse, changes, before, ausgenommen }) {
  const out = [];
  for (const t of stil.textAusWord(dateien)) {
    const r = (ergebnisse || []).find((x) => x.datei === t.datei);
    if (r && r.ok) out.push(t);
  }
  for (const c of changes) {
    if (!['neu', 'geaendert'].includes(c.aktion) || !/\.(md|txt)$/i.test(c.path) || !/^(0[1-8]_[^/]+|abgabe)\//.test(c.path)) continue;
    if (ausgenommen.has(c.path)) continue;
    const jetzt = await fsp.readFile(path.join(project.workspace, ...c.path.split('/')), 'utf8').catch(() => '');
    const alt = before.get(c.path);
    const text = stil.neueZeilen(alt && alt.content ? alt.content.toString('utf8') : '', jetzt);
    if (text.trim()) out.push({ datei: c.path, text });
  }
  return out;
}

// Gefundene Stellen, die nach der Überarbeitung noch unverändert in der Datei stehen. Nur harte Treffer (Chatbot-Reste,
// falsche Anführungszeichen) gelten als offen; bei Prüfhinweisen entscheidet der Assistent im Zusammenhang.
async function nochVorhanden(project, funde) {
  const offen = [];
  const norm = (t) => String(t).replace(/[*_]/g, '').replace(/\s+/g, ' ');
  for (const f of funde) {
    const buf = await fsp.readFile(path.join(project.workspace, ...f.datei.split('/'))).catch(() => null);
    if (!buf) continue;
    let text = '';
    try { text = /\.docx$/i.test(f.datei) ? extract.docxToText(buf) : buf.toString('utf8'); } catch { continue; }
    const jetzt = norm(text);
    for (const st of f.stellen.filter((x) => x.hart)) {
      if (jetzt.includes(norm(st.satz.replace(/…$/, '')).slice(0, 60))) offen.push({ datei: f.datei, ...st });
    }
  }
  return offen;
}

// Ergebnisse eines zweiten Word-Durchlaufs je Datei zusammenführen.
function wordZusammenfuehren(msg, neu) {
  msg.word = msg.word || [];
  for (const r of neu) {
    const alt = msg.word.find((x) => x.datei === r.datei);
    if (!alt) { msg.word.push(r); continue; }
    alt.ok += r.ok;
    alt.gesamt += r.gesamt;
    alt.fehler = [...(alt.fehler || []), ...(r.fehler || [])];
    alt.version = alt.version || r.version;
    if (r.gesperrt) Object.assign(alt, { gesperrt: true, hinweis: r.hinweis });
  }
}

// Ergebnis der Word-Änderungen in die Dateiliste übernehmen; gesperrte Dateien für „Erneut eintragen“ merken.
function merkeWord(msg, dateien, changes) {
  const offen = [];
  for (const r of msg.word) {
    if (r.gesperrt) offen.push(dateien.find((d) => d.datei === r.datei));
    if (!r.ok) continue;
    const known = changes.find((c) => c.path === r.datei);
    const aktion = r.aktion === 'neu' ? 'neu' : 'geaendert';
    if (known) Object.assign(known, { aktion, version: r.version || known.version });
    else changes.push({ path: r.datei, aktion, kind: kindOf(r.datei), version: r.version || undefined });
  }
  msg.wordOffen = offen.filter(Boolean);
  if (!msg.wordOffen.length) delete msg.wordOffen;
}

// Die App legt Dateien unter Umständen an einem anderen Ort ab als genannt (Ordner ergänzt, Name mit _v2): Die Einträge übernehmen den
// tatsächlichen Pfad aus dem Ergebnis, damit die Prüfung der Texte die richtige Datei findet.
function dateinamenAbgleichen(dateien, ergebnisse) {
  dateien.forEach((d, i) => { if (ergebnisse[i] && ergebnisse[i].datei && ergebnisse[i].datei !== d.datei) d.datei = ergebnisse[i].datei; });
}

class RunManager {
  // bereit: liefert ein Promise, das nach laufenden Anbieterprüfungen erfüllt ist.
  // modellAbgelehnt(anbieter, id): ein automatisch gewähltes Modell wurde abgelehnt.
  constructor({ providers, settings, bereit = async () => {}, modellAbgelehnt = async () => {} }) {
    this.providers = providers;
    this.settings = settings; // Funktion, liefert aktuelle Einstellungen
    this.bereit = bereit;
    this.modellAbgelehnt = modellAbgelehnt;
    this.runs = new Map();
  }

  isRunning(chatId) {
    return this.runs.has(chatId);
  }

  runningChats() {
    return [...this.runs.keys()];
  }

  subscribe(chatId, send) {
    const run = this.runs.get(chatId);
    if (!run) return null;
    run.subscribers.add(send);
    send({ type: 'snapshot', message: run.message });
    return () => run.subscribers.delete(send);
  }

  // Gesperrte Word-Änderungen einer Antwort erneut eintragen (Datei war z. B. in Word geöffnet).
  async wordErneut(project, chatId, messageId) {
    if (this.runs.has(chatId)) throw Object.assign(new Error('In diesem Chat läuft gerade eine Antwort.'), { status: 409 });
    const chat = project.getChat(chatId);
    const msg = chat.messages.find((m) => m.id === messageId);
    if (!msg || !msg.wordOffen || !msg.wordOffen.length) throw Object.assign(new Error('Es gibt nichts mehr einzutragen.'), { status: 400 });
    const neu = await abgabe.anwenden(project, msg.wordOffen);
    const rest = msg.word.filter((r) => !msg.wordOffen.some((d) => d.datei === r.datei));
    const offen = msg.wordOffen;
    msg.word = [...rest, ...neu];
    merkeWord(msg, offen, msg.files || (msg.files = []));
    await project.saveChat(chat);
    return msg;
  }

  // Aufräumen rückgängig machen (verschobene und archivierte Dateien zurückholen).
  async aufraeumenRueckgaengig(project, chatId, messageId) {
    if (this.runs.has(chatId)) throw Object.assign(new Error('In diesem Chat läuft gerade eine Antwort.'), { status: 409 });
    const chat = project.getChat(chatId);
    const msg = chat.messages.find((m) => m.id === messageId);
    if (!msg || !msg.aufgeraeumt || !msg.aufgeraeumt.some((r) => r.ok)) throw Object.assign(new Error('Es gibt nichts rückgängig zu machen.'), { status: 400 });
    const r = await ordnung.rueckgaengig(project, msg.aufgeraeumt);
    msg.aufgeraeumt = msg.aufgeraeumt.map((x) => (x.ok ? { ...x, ok: false, zurueck: true } : x));
    msg.aufgeraeumtZurueck = { zurueck: r.zurueck, fehler: r.fehler };
    await project.saveChat(chat);
    return msg;
  }

  stop(chatId) {
    const run = this.runs.get(chatId);
    if (!run) return false;
    run.stopRequested = true;
    if (run.handle) run.handle.cancel();
    return true;
  }

  async prepareAttachments(project, list) {
    const out = [];
    for (const item of (list || []).slice(0, 20)) {
      let rel;
      if (item.staged) rel = await ws.finalizeAttachment(project.workspace, item.staged);
      else if (item.path) {
        const abs = resolveInside(project.workspace, item.path);
        if (!abs) throw Object.assign(new Error('Ungültiger Dateipfad'), { status: 400 });
        rel = item.path.replace(/\\/g, '/');
      } else continue;
      const abs = resolveInside(project.workspace, rel);
      const st = await fsp.stat(abs).catch(() => null);
      const info = await ws.ensureExtract(project.workspace, rel);
      out.push({
        path: rel, name: path.basename(rel), kind: info.kind, size: st ? st.size : 0,
        lesbar: st ? info.lesbar : 'nein', hinweis: st ? info.hinweis || '' : 'Datei fehlt', extrakt: info.extrakt || '',
      });
    }
    return out;
  }

  async start(project, chatId, { text, attachments, importId }, send) {
    if (this.runs.has(chatId)) throw Object.assign(new Error('In diesem Chat läuft bereits eine Antwort.'), { status: 409 });
    const chat = project.getChat(chatId);
    // Läuft noch die Anbieterprüfung (z. B. direkt nach dem Start), erst deren Auswahl abwarten.
    await this.bereit();
    if (this.runs.has(chatId)) throw Object.assign(new Error('In diesem Chat läuft bereits eine Antwort.'), { status: 409 });
    const providerId = this.settings().provider;
    let model = ((this.settings().modelle || {})[providerId]) || '';
    let effort = GRUENDLICHKEIT[this.settings().gruendlichkeit] || '';
    // KI-Scan: Die Person schaltet ihn im Eingabefeld ein und aus; die Wahl gilt für diese Antwort (Prompt, Pflichtschritte, Prüfung durch Mango).
    const scanAn = this.settings().scanAn !== false;
    const selbstGewaehlt = !!(this.settings().modellGewaehlt || {})[providerId];
    const pstate = this.providers.state[providerId];
    if (!this.providers.usable(providerId)) {
      const err = new Error(`${pstate.name}: ${pstate.label || pstate.detail || 'nicht verfügbar'}`);
      err.status = 409; err.hint = pstate.hint || null; err.code = 'anbieter';
      throw err;
    }
    // Übernahme einer bestehenden Arbeit: Inventar muss vorliegen.
    let inv = null;
    if (importId) {
      inv = await importer.loadInventory(project, importId);
      if (!inv) throw Object.assign(new Error('Die Übernahme wurde noch nicht vorbereitet.'), { status: 400 });
      if (!inv.anzahl) throw Object.assign(new Error('Es wurden keine Dateien übernommen.'), { status: 400 });
    }
    const weiteres = !!(inv && project.data.uebernahme && project.data.uebernahme.importId !== inv.id);
    const cleanText = String(text || '').trim() || (inv
      ? (weiteres ? 'Hier ist neues Material zu meiner Facharbeit. Sortiere es bitte ein und aktualisiere meinen Stand.' : 'Sortiere bitte alles ein, was ich schon gemacht habe, und bring meinen Arbeitsstand auf den neuesten Stand.')
      : '');
    if (!cleanText && !(attachments && attachments.length)) throw Object.assign(new Error('Die Nachricht ist leer.'), { status: 400 });

    // Platz reservieren, bevor asynchron gearbeitet wird.
    const run = { subscribers: new Set(), message: null, handle: null, stopRequested: false };
    this.runs.set(chatId, run);
    if (send) run.subscribers.add(send);
    const broadcast = (ev) => { for (const s of run.subscribers) { try { s(ev); } catch { /* Verbindung weg */ } } };

    try {
      const atts = await this.prepareAttachments(project, attachments);
      const earlier = chat.messages.slice();
      const userMsg = { id: newId(), role: 'user', text: cleanText, attachments: atts, createdAt: nowIso() };
      const msg = {
        id: newId(), role: 'assistant', provider: providerId, model: '', modelWahl: model, text: '', status: 'laeuft',
        activity: [], files: [], updates: null, createdAt: nowIso(),
      };
      if (inv) {
        userMsg.import = {
          id: inv.id, ordner: inv.ordner, anzahl: inv.anzahl, bytes: inv.bytes,
          ordnerAnzahl: inv.ordnerListe.length, unlesbar: inv.unlesbar.length,
          nichtUebernommen: (inv.nichtUebernommen || []).length,
        };
        msg.mode = 'import';
      }
      run.message = msg;
      if (chat.titleAuto && !earlier.some((m) => m.role === 'user')) chat.title = inv ? (weiteres ? 'Neues Material einsortiert' : 'Bisherige Arbeit einsortiert') : autoTitle(cleanText, atts);
      chat.messages.push(userMsg, msg);
      chat.updatedAt = nowIso();
      await project.saveChat(chat);
      broadcast({ type: 'start', userMessage: userMsg, message: msg, chat: { id: chat.id, title: chat.title, updatedAt: chat.updatedAt } });

      // Projektkontext: nur senden, wenn er sich seit der letzten Nachricht geändert hat.
      const files = await ws.listFiles(project.workspace);
      const context = await ctx.buildContext(project, files, new Date(), {
        abgabe: await abgabe.listeFuerKontext(project, files),
        ordnung: ordnung.kontextText(await ordnung.pruefen(project, files)),
      });
      const sess = chat.sessions[providerId] || {};
      let sessionId = sess.id || null;
      let resume = !!sessionId;
      let history = !sessionId && earlier.length ? ctx.historyTranscript(earlier) : '';
      const schreibaufgabe = !inv && SCHREIBAUFGABE.test(cleanText);
      // Regeln der App; enthalten sie den Wortlaut der Schreib-Skills (Normalfall), liest die KI sie vor allem anderen.
      // DeepSeek bekommt eigene Regeln (gleiche Skills, der Scan läuft dort als Werkzeug), die anderen Anbieter die mit der Mango-Prüfung.
      const regelnName = schreibskills.hatScanWerkzeug(providerId) ? 'regeln-deepseek.md' : 'regeln.md'; // Anbieter mit Scan-Werkzeug
      let rulesFile = path.join(ws.internalDir(project.workspace), regelnName);
      let rulesText = await fsp.readFile(rulesFile, 'utf8').catch(() => '');
      if (!rulesText && regelnName !== 'regeln.md') { rulesFile = path.join(ws.internalDir(project.workspace), 'regeln.md'); rulesText = await fsp.readFile(rulesFile, 'utf8').catch(() => ''); }
      const skillsImKontext = rulesText.includes(schreibskills.BLOCK_TITEL);
      const buildPrompt = (unchanged) => ctx.buildPrompt({
        context: context.text, contextUnchanged: unchanged, attachments: atts, history, schreibaufgabe, skillsImKontext, anbieter: providerId, scanAn, dateiWunsch: !inv && erstellen.dateiWunsch(cleanText),
        text: inv ? `${cleanText}\n\n${importer.importPrompt(inv, { bisher: project.data.uebernahme })}` : cleanText || 'Bitte sieh dir die angehängten Dateien an.',
      });
      let prompt = buildPrompt(!!sessionId && sess.contextHash === context.hash);
      userMsg.gesendet = prompt;

      const before = await ws.snapshot(project.workspace);
      const started = Date.now();

      let saveTimer = null;
      const scheduleSave = () => {
        if (saveTimer) return;
        saveTimer = setTimeout(() => { saveTimer = null; project.saveChat(chat).catch(() => {}); }, 1500);
      };
      let still = false; // Überarbeitungsdurchlauf: Text nicht anzeigen, nur Arbeitsschritte
      const skillsGeladen = new Set(); // Skills, die der Assistent in diesem Durchlauf geladen hat
      if (skillsImKontext) {
        // Der Wortlaut steht am Anfang der Regeln: Das ist der erste „Arbeitsschritt“ jeder Antwort.
        for (const s of schreibskills.ALLE) skillsGeladen.add(s);
        msg.activity.push({ kind: 'skill', label: 'Liest die Schreib-Skills (Schreiben, Umschreiben, Prüfen)', skill: 'schreib-skills' });
      }
      const onEvent = (ev) => {
        if (ev.type === 'init') {
          if (ev.model) msg.model = ev.model;
        } else if (ev.type === 'text') {
          if (still) return;
          msg.text += ev.delta;
          broadcast({ type: 'text', delta: ev.delta });
          scheduleSave();
        } else if (ev.type === 'activity') {
          if (ev.item && ev.item.skill) skillsGeladen.add(ev.item.skill);
          if (ev.item && ev.item.werkzeug) skillsGeladen.add(ev.item.werkzeug);
          if (msg.activity.length < 200) msg.activity.push(ev.item);
          broadcast({ type: 'activity', item: ev.item });
          scheduleSave();
        }
      };

      const launch = async (p) => {
        let finalPrompt = p;
        if (providerId === 'antigravity' && p.length > MAX_ARG_PROMPT) {
          const file = path.join(ws.internalDir(project.workspace), 'nachrichten', `${userMsg.id}.md`);
          await writeTextAtomic(file, p);
          finalPrompt = `Die vollständige Nachricht mit Projektkontext und Anhängen steht in der Datei .facharbeit/nachrichten/${userMsg.id}.md. Lies sie vollständig und antworte darauf.`;
        }
        if (providerId === 'claude' && !sessionId) { sessionId = newId(); resume = false; }
        run.handle = this.providers.run(providerId, {
          cwd: project.workspace, prompt: finalPrompt, sessionId, resume, rulesText, rulesFile, onEvent, model, effort,
        });
        if (run.stopRequested) run.handle.cancel();
        return run.handle.done;
      };

      let res = await launch(prompt);
      // Sitzung nicht mehr vorhanden: einmal mit neuer Sitzung und Chatverlauf wiederholen.
      if (res.error && !msg.text && !run.stopRequested && (res.errorKind === 'sitzung' || res.errorKind === 'sitzung_belegt')) {
        if (res.errorKind === 'sitzung_belegt') { resume = true; } else {
          sessionId = null; resume = false; history = earlier.length ? ctx.historyTranscript(earlier) : '';
          prompt = buildPrompt(false);
          userMsg.gesendet = prompt;
        }
        msg.activity.push({ kind: 'info', label: 'Sitzung neu gestartet' });
        res = await launch(prompt);
      }
      // Verbindungsabbruch oder leere Antwort (z. B. bei Antigravity): einmal kurz warten und neu senden.
      if (res.error && res.retryable && !run.stopRequested && !res.canceled) {
        msg.activity.push({ kind: 'info', label: `${pstate.name} hat abgebrochen (${String(res.error).split('\n')[0].slice(0, 120)}) – neuer Versuch` });
        Object.assign(msg, { text: '' });
        broadcast({ type: 'snapshot', message: msg });
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        if (!run.stopRequested) {
          if (!sess.id) { sessionId = null; resume = false; }
          res = await launch(prompt);
        }
      }
      // Modell abgelehnt: einmal so wiederholen, wie die CLI im Terminal startet (ohne --model und
      // --effort). Ein automatisch gewähltes Modell nimmt die App danach aus der Auswahl, ein selbst
      // gewähltes bleibt und wird unter der Antwort gemeldet.
      if (res.error && res.errorKind === 'modell' && !run.stopRequested && (model || effort)) {
        const abgelehnt = model;
        model = '';
        effort = '';
        // Die abgelehnte Anfrage hat keinen Verlauf erzeugt: Eine bestehende Sitzung läuft weiter,
        // sonst beginnt eine neue (bei Claude mit neuer Sitzungs-ID).
        if (!sess.id) { sessionId = null; resume = false; }
        Object.assign(msg, { text: '', modelWahl: '', modellErsatz: abgelehnt || null });
        msg.activity.push({ kind: 'info', label: abgelehnt ? `Modell „${abgelehnt}“ nicht verfügbar – Voreinstellung von ${pstate.name}` : `Neuer Versuch mit der Voreinstellung von ${pstate.name}` });
        broadcast({ type: 'snapshot', message: msg });
        res = await launch(prompt);
        if (!res.error && abgelehnt && !selbstGewaehlt) await this.modellAbgelehnt(providerId, abgelehnt).catch(() => {});
        if (selbstGewaehlt) msg.modellSelbst = true;
      }
      if (res.denied && res.denied.length) msg.activity.push({ kind: 'info', label: `Nicht erlaubt: ${res.denied.join(', ')}` });
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }

      // Dateiänderungen erfassen und vorherige Fassungen sichern.
      let changes = [];
      try { changes = await ws.diffAndBackup(project.workspace, before); } catch (err) { changes = []; msg.activity.push({ kind: 'info', label: `Dateiabgleich fehlgeschlagen: ${err.message}` }); }
      // Originale (mitgebrachte Dateien, Anhänge) bleiben unverändert: Änderungen zurückholen.
      changes = await ws.restoreChanges(project.workspace, changes);

      // Einsortieren: Der Assistent nennt Quelle und Ziel, die App kopiert bzw. wandelt wortgetreu um.
      const sp = sortieren.parsePlan(res.text || msg.text);
      let einsortiert = [];
      if (sp.plan.length && !res.canceled) {
        einsortiert = await sortieren.applyPlan(project, sp.plan);
        for (const r of einsortiert) {
          if (r.fehler) continue;
          const known = changes.find((c) => c.path === r.nach);
          if (known) Object.assign(known, { aktion: r.ersetzt ? 'geaendert' : 'neu', version: r.version || known.version });
          else changes.push({ path: r.nach, aktion: r.ersetzt ? 'geaendert' : 'neu', kind: kindOf(r.nach), version: r.version || undefined });
        }
      }
      if (sp.invalid) msg.activity.push({ kind: 'info', label: 'Einsortier-Plan war nicht lesbar und wurde ignoriert' });

      // Word-Dateien: Der Assistent nennt die Änderungen, die App trägt sie formatgetreu ein.
      let wp = word.parseBlock(sp.text);
      if (wp.dateien.length && !res.canceled) {
        msg.word = await abgabe.anwenden(project, wp.dateien);
        dateinamenAbgleichen(wp.dateien, msg.word);
        merkeWord(msg, wp.dateien, changes);
      }
      if (wp.invalid) msg.activity.push({ kind: 'info', label: 'Word-Änderungen waren nicht lesbar und wurden ignoriert' });

      // Dateien aus dem Chat (Word, PDF, PowerPoint, Excel): Ist die Datei nicht entstanden (Block nicht lesbar, Fehler beim Erzeugen
      // oder die KI behauptet, es nicht zu können), bekommt die KI einen zweiten Versuch. Scheitert auch der, steht es unter der Antwort.
      if (!inv && !res.canceled && !res.error && !run.stopRequested) {
        const dateiGrund = (blockText, wpAlt, ergebnisse) => {
          const kaputt = (ergebnisse || []).filter((r) => r.aktion === 'neu' && !r.ok && !r.gesperrt);
          if (kaputt.length) return kaputt.map((r) => `${r.datei}: ${r.hinweis || 'Fehler beim Erzeugen'}`).join('; ');
          if (wpAlt.invalid && /```\s*erstellen/i.test(blockText)) return 'Der Block war nicht lesbar. Schreib die Datei in der Kopfzeile (datei="…") und den Inhalt als Markdown in den Block.';
          if (erstellen.dateiWunsch(cleanText) && !wpAlt.dateien.some((d) => d.neu) && (erstellen.verweigertDatei(blockText) || erstellen.behauptetDatei(blockText))) return 'Es kam kein Block mit der Datei.';
          return '';
        };
        const grund = dateiGrund(sp.text, wp, msg.word);
        if (grund) {
          const info = { kind: 'info', label: 'Datei wird noch einmal erstellt' };
          msg.activity.push(info);
          broadcast({ type: 'activity', item: info });
          const alterText = msg.text;
          Object.assign(msg, { text: '' });
          broadcast({ type: 'snapshot', message: msg });
          sessionId = res.sessionId || sessionId;
          resume = true;
          const res2 = await launch(erstellen.nachholenPrompt({ grund: grund.startsWith('Es kam kein Block') ? '' : grund })).catch((err) => ({ error: err.message }));
          const neuerText = res2.text || msg.text;
          if (res2.error || res2.canceled || !neuerText.trim()) {
            Object.assign(msg, { text: alterText });
            broadcast({ type: 'snapshot', message: msg });
            msg.activity.push({ kind: 'info', label: 'Zweiter Versuch für die Datei nicht abgeschlossen' });
            msg.dateiHinweis = erstellen.fehlerHinweis(grund.startsWith('Es kam kein Block') ? '' : grund);
          } else {
            if (res2.sessionId) res.sessionId = res2.sessionId;
            const wp2 = word.parseBlock(sortieren.parsePlan(neuerText).text);
            let ergebnisse2 = [];
            if (wp2.dateien.length) {
              ergebnisse2 = await abgabe.anwenden(project, wp2.dateien);
              dateinamenAbgleichen(wp2.dateien, ergebnisse2);
              // Gescheiterte Einträge des ersten Versuchs verschwinden, die Ergebnisse des zweiten kommen dazu.
              msg.word = [...(msg.word || []).filter((r) => r.ok || r.aktion !== 'neu'), ...ergebnisse2];
              merkeWord(msg, wp2.dateien, changes);
            }
            wp = { text: wp2.text, invalid: wp2.invalid, dateien: [...wp.dateien, ...wp2.dateien] };
            const grund2 = dateiGrund(neuerText, wp2, ergebnisse2) || (!wp2.dateien.some((d) => d.neu) ? 'Es kam wieder kein Block mit der Datei.' : '');
            if (grund2) msg.dateiHinweis = erstellen.fehlerHinweis(grund2.startsWith('Es kam') ? '' : grund2);
          }
        }
      }

      // Schreib-Skills (human-voice bzw. humanize-rewrite, ai-tell-audit) sind bei jedem Text Pflicht. Was der Assistent in Dateien
      // geschrieben hat, lässt Mango durch den Scan von ai-tell-audit laufen; auffällige Stellen überarbeitet er einmal selbst
      // (in derselben Sitzung, ohne neue Antwort). Wurden die Skills (bei DeepSeek: das Scan-Werkzeug) nicht genutzt, holt er das nach.
      let restText = wp.text;
      if (!inv && !res.canceled && !res.error && !run.stopRequested) {
        const ausgenommen = new Set(einsortiert.filter((r) => !r.fehler).map((r) => r.nach));
        const texte = await geschriebeneTexte(project, { dateien: wp.dateien, ergebnisse: msg.word, changes, before, ausgenommen });
        if (texte.length) {
          // Nur auffällige Texte (harte Treffer, mehrere Stellen oder Urteil „reads as AI“) gehen zur Überarbeitung zurück.
          const auffaellig = (liste) => !scanAn ? [] : liste.map((t) => ({ datei: t.datei, ...stil.bewerten(t.text) })).filter((f) => f.schwer).map((f) => ({ datei: f.datei, stellen: f.stellen }));
          const zaehle = (liste) => liste.reduce((n, f) => n + f.stellen.length, 0);
          const fehlendTexte = () => schreibskills.fehlend(skillsGeladen, providerId, { scan: scanAn }).map((a) => a.text);
          const funde = auffaellig(texte);
          const gefunden = zaehle(funde);
          // Pflicht-Skills: Wurden sie nicht geladen, holt der Assistent das in einem stillen Durchlauf nach.
          let fehlend = fehlendTexte();
          const fehlteAnfangs = fehlend.length > 0;
          msg.stil = { scan: scanAn, gefunden, rest: 0, durchlaeufe: 0, offen: [], skills: schreibskills.geladene(skillsGeladen, providerId), vollstaendig: !fehlend.length, nachgeholt: false };
          // Nach jeder Überarbeitung scannt Mango die neue Fassung noch einmal. Bleibt sie auffällig, folgt ein zweiter Durchlauf.
          let aktuell = funde;
          let dateienNr = texte.map((t) => t.datei);
          let alleWord = wp.dateien;
          while ((aktuell.length || fehlend.length) && msg.stil.durchlaeufe < MAX_NACHARBEIT) {
            msg.stil.durchlaeufe += 1;
            const n = zaehle(aktuell);
            const info = { kind: 'info', label: msg.stil.durchlaeufe > 1 ? `Scan: ${n} ${n === 1 ? 'Stelle bleibt' : 'Stellen bleiben'} auffällig, zweiter Durchlauf` : (n ? `Scan: ${n} ${n === 1 ? 'Stelle' : 'Stellen'} zum Prüfen` : 'Schreib-Skills nachholen und Text prüfen') };
            msg.activity.push(info);
            broadcast({ type: 'activity', item: info });
            const extrakte = {};
            for (const d of dateienNr) {
              if (!/\.docx$/i.test(d)) continue;
              const e = await ws.ensureExtract(project.workspace, d).catch(() => null);
              if (e && e.extrakt) extrakte[d] = e.extrakt;
            }
            const before2 = await ws.snapshot(project.workspace);
            sessionId = res.sessionId || sessionId;
            resume = true;
            still = true;
            const res2 = await launch(stil.korrekturPrompt(aktuell, extrakte, { fehlendeSkills: fehlend, dateien: dateienNr, anbieter: providerId })).catch((err) => ({ error: err.message }));
            still = false;
            if (res2.error || res2.canceled) {
              msg.activity.push({ kind: 'info', label: 'Überarbeitung nach dem Scan nicht abgeschlossen' });
              break;
            }
            if (res2.sessionId) res.sessionId = res2.sessionId;
            let ch2 = [];
            try { ch2 = await ws.restoreChanges(project.workspace, await ws.diffAndBackup(project.workspace, before2)); } catch { ch2 = []; }
            for (const c of ch2) if (!changes.some((x) => x.path === c.path)) changes.push(c);
            const wp2 = word.parseBlock(res2.text || '');
            let ergebnisse2 = [];
            if (wp2.dateien.length) {
              ergebnisse2 = await abgabe.anwenden(project, wp2.dateien);
              wordZusammenfuehren(msg, ergebnisse2);
              alleWord = [...alleWord, ...wp2.dateien];
              merkeWord(msg, alleWord, changes);
            }
            // Die neue Fassung scannen: Was in diesem Durchlauf geschrieben wurde, wird wie der erste Text geprüft.
            const neu = await geschriebeneTexte(project, { dateien: wp2.dateien, ergebnisse: ergebnisse2, changes: ch2, before: before2, ausgenommen });
            aktuell = auffaellig(neu);
            dateienNr = aktuell.map((f) => f.datei);
            fehlend = fehlendTexte();
            msg.stil.nachgeholt = fehlteAnfangs;
            msg.stil.skills = schreibskills.geladene(skillsGeladen, providerId);
            msg.stil.vollstaendig = !fehlend.length;
          }
          msg.stil.rest = zaehle(aktuell);
          if (msg.stil.durchlaeufe) msg.stil.offen = await nochVorhanden(project, [...funde, ...aktuell]);
        } else if (schreibaufgabe && chatWoerter(wp.text) >= CHAT_ENTWURF_WOERTER) {
          // Entwurf im Chat statt in einer Datei: Auch dafür sind die Skills Pflicht und der Scan läuft. Fehlen Skills oder ist
          // der Entwurf auffällig, gibt der Assistent die Antwort mit der neuen Fassung noch einmal aus (sie ersetzt die erste).
          // Auch die neue Fassung wird gescannt, höchstens zweimal.
          const chatBewerten = (text) => (scanAn ? stil.bewerten(text.replace(/```[\s\S]*?(?:```|$)/g, ' ')) : { stellen: [], schwer: false, urteil: '' });
          let fehlend = schreibskills.fehlend(skillsGeladen, providerId, { scan: scanAn }).map((a) => a.text);
          const fehlteAnfangs = fehlend.length > 0;
          let bew = chatBewerten(wp.text);
          msg.stil = { scan: scanAn, gefunden: bew.schwer ? bew.stellen.length : 0, rest: 0, durchlaeufe: 0, offen: [], skills: schreibskills.geladene(skillsGeladen, providerId), vollstaendig: !fehlend.length, nachgeholt: false, chat: true };
          while ((fehlend.length || bew.schwer) && msg.stil.durchlaeufe < MAX_NACHARBEIT) {
            msg.stil.durchlaeufe += 1;
            const info = { kind: 'info', label: msg.stil.durchlaeufe > 1 ? 'Scan: Text bleibt auffällig, zweiter Durchlauf' : (fehlend.length ? 'Schreib-Skills nachholen und Text neu schreiben' : 'Scan: Text überarbeiten') };
            msg.activity.push(info);
            broadcast({ type: 'activity', item: info });
            const alterText = msg.text;
            Object.assign(msg, { text: '' });
            broadcast({ type: 'snapshot', message: msg });
            sessionId = res.sessionId || sessionId;
            resume = true;
            const res2 = await launch(stil.chatNachholenPrompt(fehlend, providerId, bew.schwer ? bew.stellen : [], { scan: scanAn })).catch((err) => ({ error: err.message }));
            const neuerText = res2.text || msg.text;
            if (res2.error || res2.canceled || !neuerText.trim()) {
              Object.assign(msg, { text: alterText });
              broadcast({ type: 'snapshot', message: msg });
              msg.activity.push({ kind: 'info', label: 'Neufassung mit den Schreib-Skills nicht abgeschlossen' });
              break;
            }
            if (res2.sessionId) res.sessionId = res2.sessionId;
            // Blöcke aus der neuen Antwort wurden schon aus der ersten angewendet: nur entfernen.
            restText = word.parseBlock(sortieren.parsePlan(neuerText).text).text;
            bew = chatBewerten(restText);
            fehlend = schreibskills.fehlend(skillsGeladen, providerId, { scan: scanAn }).map((a) => a.text);
            msg.stil.nachgeholt = fehlteAnfangs;
            msg.stil.skills = schreibskills.geladene(skillsGeladen, providerId);
            msg.stil.vollstaendig = !fehlend.length;
          }
          msg.stil.rest = bew.schwer ? bew.stellen.length : 0;
        }
      }

      // Aufräumen: Der Assistent nennt Verschieben und Archivieren, die App führt es sicher aus (nichts wird gelöscht).
      const ap = ordnung.parsePlan(restText);
      if (ap.plan.length && !res.canceled) {
        msg.aufgeraeumt = await ordnung.anwenden(project, ap.plan);
        for (const r of msg.aufgeraeumt) {
          if (!r.ok) continue;
          const i = changes.findIndex((c) => c.path === r.von);
          if (i < 0) continue;
          if (r.aktion === 'verschieben') changes[i] = { ...changes[i], path: r.nach };
          else changes.splice(i, 1);
        }
      }
      if (ap.invalid) msg.activity.push({ kind: 'info', label: 'Aufräum-Plan war nicht lesbar und wurde ignoriert' });
      if (!res.canceled) {
        const auto = await ordnung.autoAufraeumen(project).catch(() => null);
        if (auto && (auto.reste || auto.leereOrdner)) {
          msg.aufgeraeumtAuto = auto;
          msg.activity.push({ kind: 'info', label: `Aufgeräumt: ${[auto.reste && `${auto.reste} ${auto.reste === 1 ? 'Rest' : 'Reste'}`, auto.leereOrdner && `${auto.leereOrdner} leere${auto.leereOrdner === 1 ? 'r Ordner' : ' Ordner'}`].filter(Boolean).join(', ')}` });
        }
      }

      const parsed = ctx.parseUpdate(ap.text);
      const filesAfter = await ws.listFiles(project.workspace);
      let applied = null;
      if (!res.canceled && parsed.update) applied = await ctx.applyUpdate(project, parsed.update, filesAfter, { nurLeereFelder: !!inv });
      if (parsed.invalid) msg.activity.push({ kind: 'info', label: 'Arbeitsstand-Block war nicht lesbar und wurde ignoriert' });

      let finalText = parsed.text;
      if (inv) {
        const ir = importer.parseResult(finalText);
        finalText = ir.text;
        if (ir.invalid) msg.activity.push({ kind: 'info', label: 'Übernahme-Block war nicht lesbar' });
        if (ir.result && !res.canceled && !res.error) await importer.saveSummary(project, inv, ir.result);
        msg.importErgebnis = importer.displayResult(inv, !res.canceled && !res.error ? ir.result : null, einsortiert);
      } else if (einsortiert.length) {
        msg.einsortiert = einsortiert;
      }

      msg.text = finalText;
      msg.files = changes.slice(0, 100);
      msg.updates = applied && (applied.aufgaben.length || applied.vorschlaege.length || applied.projekt.length || applied.merken.length || applied.konflikte.length) ? applied : null;
      msg.durationMs = Date.now() - started;
      if (run.stopRequested || res.canceled) msg.status = 'abgebrochen';
      else if (res.error) {
        msg.status = 'fehler';
        msg.error = truncate(res.error, 1200);
        msg.errorKind = res.errorKind;
      } else msg.status = 'fertig';

      if (res.sessionId && !(res.error && ['sitzung', 'anmeldung', 'modell'].includes(res.errorKind))) {
        chat.sessions[providerId] = { id: res.sessionId, contextHash: context.hash };
      }
      this.providers.noteResult(providerId, res, project.workspace);
      if (msg.status === 'fehler') msg.hinweis = errorHint(res.errorKind, this.providers.state[providerId], model);
      chat.updatedAt = nowIso();
      await project.saveChat(chat);
      broadcast({ type: 'done', message: msg, chat: { id: chat.id, title: chat.title, updatedAt: chat.updatedAt }, providers: this.providers.publicState(), settings: this.settings() });
    } catch (err) {
      if (run.message) {
        run.message.status = 'fehler';
        run.message.error = err.message;
        await project.saveChat(chat).catch(() => {});
        broadcast({ type: 'done', message: run.message, chat: { id: chat.id, title: chat.title, updatedAt: chat.updatedAt } });
      } else {
        throw err;
      }
    } finally {
      this.runs.delete(chatId);
      for (const s of run.subscribers) { try { s(null); } catch { /* beendet */ } }
    }
  }
}

module.exports = { RunManager, autoTitle };
