// Servizio mail del Roma Club (Google Apps Script), versione 10.
// Si pubblica dall'account che spedisce le mail (romaclubmadrid.prenotazioni).
// - Nuova richiesta: avvisa il presidente.
// - Accetta / Rifiuta: invia la mail al richiedente (solo il presidente).
// - Ogni 15 minuti: manda le informazioni a chi ha prenotato, 6 ore prima della partita.
// - Ogni ora: cancella dati e mail delle partite iniziate da oltre 24 ore.
// Usare solo in un account dedicato: la pulizia sposta nel Cestino TUTTA la posta vecchia.

// 1) Presidente: riceve gli avvisi e le risposte, ed è l'unico che può inviare mail dalla pagina
const ADMIN_EMAIL = "romaclubmadrid@gmail.com";
// Stessa casella, con etichetta nell'indirizzo: serve a riconoscere avvisi e risposte
const CLUB_MAIL = ADMIN_EMAIL.replace("@", "+prenotazioni@");

// 2) Chiave API riservata allo script (NON scriverla nel repo: incollala solo su script.google.com)
const FIREBASE_API_KEY = "API_KEY";

const PROJECT_ID = "prenotazioni-roma-club-madrid";
const DATA_HOURS = 24;   // dopo l'inizio della partita
const MAIL_DAYS = 60;
const REMINDER_HOURS = 6;   // prima dell'inizio della partita
const CLUB = "Roma Club Madrid";   // nome del mittente
const SIGN = CLUB + " 'Daniele De Rossi'";   // firma se in Impostazioni non è scritta

// Limiti contro gli abusi
const MAX_PER_EMAIL_PER_HOUR = 3;
const MAX_NOTICES_PER_DAY = 60;
// Indirizzi esenti dai limiti (per le prove), in minuscolo: ["prova@esempio.com"]
const EXEMPT_EMAILS = [];

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const action = String(req.action || "send");
    if (action === "newRequest") return out(newRequest(String(req.requestId || "")));
    if (!checkAdmin(req.idToken)) return out({ok: false, error: "non autorizzato"});
    if (action === "send") return out(sendPlain(req));
    return out({ok: false, error: "azione sconosciuta"});
  } catch (err) {
    return out({ok: false, error: String(err)});
  }
}

function checkAdmin(idToken) {
  if (!idToken) return false;
  const r = UrlFetchApp.fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FIREBASE_API_KEY,
    {method: "post", contentType: "application/json", payload: JSON.stringify({idToken: idToken}), muteHttpExceptions: true}
  );
  if (r.getResponseCode() !== 200) return false;
  const u = (JSON.parse(r.getContentText()).users || [])[0];
  return !!(u && u.emailVerified && String(u.email).toLowerCase() === ADMIN_EMAIL.toLowerCase());
}

// ---- Mail al richiedente (solo presidente) ----
function sendPlain(req) {
  const to = String(req.to || "").trim();
  const subject = String(req.subject || "").slice(0, 200);
  const body = String(req.body || "").slice(0, 5000);
  if (!EMAIL_RE.test(to)) return {ok: false, error: "destinatario non valido"};
  if (!subject || !body) return {ok: false, error: "messaggio vuoto"};
  MailApp.sendEmail({to: to, subject: subject, body: body, replyTo: clubMail(req.matchDate, req.matchTime),
    name: String(req.name || "Roma Club").slice(0, 80)});
  return {ok: true};
}

// ---- Nuova richiesta: avviso al presidente ----
function newRequest(id) {
  if (!/^[a-z0-9]{8,32}$/.test(id)) return {ok: false, error: "richiesta non valida"};
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty("sent_" + id)) return {ok: true, already: true};

    const rq = fsGet("requests/" + id);
    if (!rq || rq.status !== "pending") return {ok: false, error: "richiesta non trovata"};
    const email = String(rq.email || "").trim().toLowerCase();

    const cache = CacheService.getScriptCache();
    const ek = "em_" + Utilities.base64EncodeWebSafe(email).slice(0, 60);
    const exempt = EXEMPT_EMAILS.indexOf(email) !== -1;
    const cnt = Number(cache.get(ek) || 0);
    if (!exempt && cnt >= MAX_PER_EMAIL_PER_HOUR) return {ok: false, error: "troppe richieste da questo indirizzo"};
    const dk = "day_" + Utilities.formatDate(new Date(), "Europe/Madrid", "yyyy-MM-dd");
    const dcnt = Number(props.getProperty(dk) || 0);
    if (!exempt && dcnt >= MAX_NOTICES_PER_DAY) return {ok: false, error: "limite giornaliero raggiunto"};

    const m = fsGet("matches/" + rq.matchId);
    if (!m) return {ok: false, error: "partita non trovata"};

    notify(String(m.title || ""), String(rq.nome || ""), String(rq.cognome || ""), clubMail(m.date, m.time));
    props.setProperty("sent_" + id, "1");
    props.setProperty(dk, String(dcnt + 1));
    cache.put(ek, String(cnt + 1), 3600);
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function notify(match, nome, cognome, to) {
  MailApp.sendEmail({
    to: to || CLUB_MAIL,
    subject: "Nuova prenotazione: " + match,
    body: "Hai ricevuto una richiesta di prenotazione per " + match + " da " + nome + " " + cognome + ".",
    name: "Prenotazioni Roma Club"
  });
}

// Da eseguire dall'editor: concede i permessi e invia un avviso di prova
function provaAvviso() {
  UrlFetchApp.fetch("https://www.googleapis.com", {muteHttpExceptions: true});
  notify("Partita di prova", "Mario", "Rossi");
}

// ---- Mail automatica prima della partita ----
// Il testo si scrive nella pagina (Impostazioni): non va nel codice, contiene l'indirizzo.
// Da eseguire una volta dall'editor: programma il controllo ogni 15 minuti
function attivaPromemoria() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "promemoria") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("promemoria").timeBased().everyMinutes(15).create();
}

// Manda a te (presidente) la mail di prova con il testo salvato
function provaPromemoria() {
  const text = testoPromemoria();
  if (!text) throw new Error("Il testo è vuoto: scrivilo in Impostazioni e salva.");
  inviaPromemoria(ADMIN_EMAIL, "Mario", {title: "Partita di prova", date: "", time: "20:45"}, text,
    {"Solo consumazione -> 5€": 2, "Consumazione + panino -> x€": 1});
}

function testoPromemoria() {
  const d = fsAuth("get", "projects/" + PROJECT_ID + "/databases/(default)/documents/private?pageSize=10");
  const doc = (d.documents || []).filter(function (x) { return /\/private\/reminder$/.test(x.name); })[0];
  return doc ? str(doc, "text").trim() : "";
}

function str(doc, key) {
  const v = doc.fields && doc.fields[key];
  return v && v.stringValue ? v.stringValue : "";
}

// Somma le opzioni scelte in una prenotazione dentro "totale"
function sommaOpzioni(doc, totale) {
  const list = (((doc.fields || {}).choices || {}).arrayValue || {}).values || [];
  list.forEach(function (v) {
    const f = (v.mapValue || {}).fields || {};
    const name = f.name && f.name.stringValue;
    const qty = Number(f.qty && (f.qty.integerValue || f.qty.doubleValue)) || 0;
    if (name && qty > 0) totale[name] = (totale[name] || 0) + qty;
  });
}

function promemoria() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const now = Date.now();
    const soon = fsList("matches").filter(function (d) {
      const t = d.fields && d.fields.startAt && d.fields.startAt.timestampValue;
      return t && now >= Date.parse(t) - REMINDER_HOURS * 3600000 && now < Date.parse(t);
    });
    if (!soon.length) return;
    const text = testoPromemoria();
    if (!text) return;
    const bookings = fsList("bookings");
    const props = PropertiesService.getScriptProperties();
    soon.forEach(function (d) {
      const id = d.name.split("/").pop();
      const m = {title: str(d, "title"), date: str(d, "date"), time: str(d, "time")};
      // Chi l'ha già ricevuta (impronte, non indirizzi). Cambiando data o ora si rimanda.
      const key = "rem_" + id + "_" + m.date + "_" + m.time;
      const sent = JSON.parse(props.getProperty(key) || "[]");
      // Una mail per indirizzo, con le opzioni di tutte le sue prenotazioni sommate
      const people = {};
      bookings.forEach(function (b) {
        const email = str(b, "email").trim().toLowerCase();
        if (str(b, "matchId") !== id || !EMAIL_RE.test(email)) return;
        if (!people[email]) people[email] = {nome: str(b, "nome"), opzioni: {}};
        sommaOpzioni(b, people[email].opzioni);
      });
      Object.keys(people).forEach(function (email) {
        const mark = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, email));
        if (sent.indexOf(mark) !== -1 || MailApp.getRemainingDailyQuota() < 1) return;
        try {
          inviaPromemoria(email, people[email].nome, m, text, people[email].opzioni);
          sent.push(mark);
          props.setProperty(key, JSON.stringify(sent));
        } catch (err) {
          console.error("promemoria non inviato: " + err);
        }
      });
    });
  } finally {
    lock.releaseLock();
  }
}

function inviaPromemoria(to, nome, m, text, opzioni) {
  const hm = String(m.time).split(":");
  const ora = ("0" + ((Number(hm[0]) + 23) % 24)).slice(-2) + ":" + hm[1];
  const settings = fsGet("settings/main");
  const righe = Object.keys(opzioni).map(function (n) { return "• " + opzioni[n] + " × " + n; });
  const val = {opzioni: righe.length ? ["Hai scelto:"].concat(righe).join("\n") : "", nome: nome, ora: ora, partita: m.title, firma: (settings && settings.signature) || SIGN};
  MailApp.sendEmail({
    to: to,
    subject: "Info per " + m.title,
    body: text.replace(/\{(nome|ora|partita|firma|opzioni)\}/g, function (x, k) { return val[k]; }).replace(/\n{3,}/g, "\n\n"),
    replyTo: clubMail(m.date, m.time),
    name: CLUB
  });
}

// ---- Pulizia automatica ----
// Da eseguire una volta dall'editor: programma la pulizia ogni ora
function attivaPulizia() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "pulizia") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("pulizia").timeBased().everyHours(1).create();
}

// Mostra cosa verrebbe cancellato, senza cancellare
function anteprima() {
  pulisciDati(false);
  pulisciMail(false);
}

function pulizia() {
  pulisciPromemoria();
  pulisciDati(true);
  pulisciMail(true);
}

// Toglie i segni "già inviata" delle partite passate
function pulisciPromemoria() {
  const props = PropertiesService.getScriptProperties();
  const limit = Utilities.formatDate(new Date(Date.now() - 2 * 86400000), "Europe/Madrid", "yyyy-MM-dd");
  Object.keys(props.getProperties()).forEach(function (k) {
    const x = /^rem_.*_(\d{4}-\d{2}-\d{2})_/.exec(k);
    if (x && x[1] < limit) props.deleteProperty(k);
  });
}

function pulisciDati(cancella) {
  const limit = Date.now() - DATA_HOURS * 3600000;
  const old = {};
  fsList("matches").forEach(function (d) {
    const t = d.fields && d.fields.startAt && d.fields.startAt.timestampValue;
    if (t && Date.parse(t) < limit) old[d.name.split("/").pop()] = d;
  });
  const done = {};
  ["bookings", "requests"].forEach(function (col) {
    let n = 0;
    fsList(col).forEach(function (d) {
      const mid = d.fields && d.fields.matchId && d.fields.matchId.stringValue;
      if (!old[mid]) return;
      n++;
      done[mid] = true;
      if (cancella) fsAuth("delete", d.name);
    });
    console.log(col + (cancella ? " cancellate: " : " da cancellare: ") + n);
  });
  // Segna la partita, così la gestione mostra il totale salvato e non "0 confermati"
  if (cancella) Object.keys(done).forEach(function (mid) {
    fsAuth("patch", old[mid].name + "?updateMask.fieldPaths=cleaned&currentDocument.exists=true",
      {fields: {cleaned: {booleanValue: true}}});
  });
}

// Account dedicato: esamina tutta la posta
function pulisciMail(cancella) {
  let n = 0;
  const threads = [];
  let page;
  do {
    page = GmailApp.search("in:anywhere -in:trash", threads.length, 100);
    Array.prototype.push.apply(threads, page);
  } while (page.length === 100 && threads.length < 1000);
  threads.forEach(function (t) {
    const msgs = t.getMessages();
    const last = msgs.map(tag).sort().pop();
    msgs.forEach(function (m) {
      if (m.isInTrash()) return;
      const k = tag(m) || last;
      // Mail senza data (es. errori di consegna): dopo MAIL_DAYS
      const old = k ? scaduta(k) : m.getDate().getTime() < Date.now() - MAIL_DAYS * 86400000;
      if (!old) return;
      n++;
      if (cancella) m.moveToTrash();
    });
  });
  console.log("mail" + (cancella ? " cestinate: " : " da cestinare: ") + n);
}

// Data e ora della partita scritte nell'indirizzo (...+pAAAAMMGGHHMM@...)
function tag(m) {
  const x = /\+p(\d{12})@/.exec(m.getTo() + " " + m.getReplyTo() + " " + m.getCc());
  return x ? x[1] : "";
}

function scaduta(k) {
  return Utilities.parseDate(k, "Europe/Madrid", "yyyyMMddHHmm").getTime() < Date.now() - DATA_HOURS * 3600000;
}

function clubMail(date, time) {
  const k = (String(date || "") + String(time || "")).replace(/[-:]/g, "");
  return /^\d{12}$/.test(k) ? ADMIN_EMAIL.replace("@", "+p" + k + "@") : CLUB_MAIL;
}

// Chiamate a Firestore con l'identità dell'account dello script (serve il ruolo nel progetto)
function fsAuth(method, name, body) {
  const opt = {method: method, muteHttpExceptions: true,
    headers: {Authorization: "Bearer " + ScriptApp.getOAuthToken(), "x-goog-user-project": PROJECT_ID}};
  if (body) { opt.contentType = "application/json"; opt.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch("https://firestore.googleapis.com/v1/" + name, opt);
  if (r.getResponseCode() !== 200) throw new Error("Firestore " + r.getResponseCode() + ": " + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText() || "{}");
}

function fsList(col) {
  const base = "projects/" + PROJECT_ID + "/databases/(default)/documents/" + col + "?pageSize=300";
  let docs = [], token = "";
  do {
    const j = fsAuth("get", base + (token ? "&pageToken=" + encodeURIComponent(token) : ""));
    docs = docs.concat(j.documents || []);
    token = j.nextPageToken || "";
  } while (token);
  return docs;
}

// Lettura di un documento Firestore via REST (valori semplici)
function fsGet(path) {
  const url = "https://firestore.googleapis.com/v1/projects/" + PROJECT_ID + "/databases/(default)/documents/" + path + "?key=" + FIREBASE_API_KEY;
  const r = UrlFetchApp.fetch(url, {muteHttpExceptions: true});
  if (r.getResponseCode() !== 200) return null;
  const f = JSON.parse(r.getContentText()).fields || {};
  const o = {};
  Object.keys(f).forEach(function (k) { o[k] = f[k].stringValue !== undefined ? f[k].stringValue : null; });
  return o;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
