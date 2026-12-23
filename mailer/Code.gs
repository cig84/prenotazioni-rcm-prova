// Servizio mail del Roma Club (Google Apps Script), versione 3.
// - Invia la risposta automatica a chi fa una richiesta (con il testo scritto dal presidente).
// - Ogni 5 minuti controlla le risposte e invia al presidente una mail riepilogativa (funzione checkReplies).
// - Legge dalla Gmail le risposte dei richiedenti, solo per il presidente.
// - Invia le mail di conferma, solo per il presidente.

// 1) Email dell'account Google del presidente (la stessa di config.js)
const ADMIN_EMAIL = "presidente-precedente@example.com";

// 2) Chiave API riservata allo script (NON scriverla nel repo: incollala solo nello script su script.google.com) (quella nuova, limitata a Identity Toolkit API e Cloud Firestore API)
const FIREBASE_API_KEY = "API_KEY";

// 3) Dati del progetto e indirizzo della pagina
const PROJECT_ID = "prenotazioni-roma-club-madrid";
const SITE_URL = "https://cig84.github.io/prenotazioni-rcm-prova/";

// Limiti contro gli abusi
const MAX_PER_EMAIL_PER_HOUR = 3;
const MAX_AUTO_MAILS_PER_DAY = 60;
// Indirizzi esenti dai limiti (per le prove), in minuscolo: ["prova@esempio.com"]
const EXEMPT_EMAILS = [];

const DEFAULT_REPLY = "Ciao {nome}, sono Francesca, la presidentessa del Club, piacere! :)\nAbbiamo ricevuto la tua richiesta di {posti} per {partita} di {data} alle {ora}.\n\nTi spiego come funziona e, se mi confermi, vi aggiungo in lista e mando tutte le info del caso.\n\nCi ritroviamo in un bar molto centrale e facile da raggiungere. La fermata della metro più vicina è Príncipe Pío (Metro linea 10 e 6, Ramal Opera-Principe Pío e Cercanias Renfe).\n\nPer domani sera ci saranno le seguenti modalità di ingresso:\n\n{opzioni}\n\nPer completare la prenotazione rispondi a questa mail confermando che parteciperai.\n\nIl presidente esaminerà la richiesta e ti scriverà il prima possibile.";
const GL = ["domenica","lunedì","martedì","mercoledì","giovedì","venerdì","sabato"];
const ML = ["gennaio","febbraio","marzo","aprile","maggio","giugno","luglio","agosto","settembre","ottobre","novembre","dicembre"];
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const action = String(req.action || "send");
    if (action === "newRequest") return out(newRequest(String(req.requestId || "")));
    const admin = checkAdmin(req.idToken);
    if (!admin) return out({ok: false, error: "non autorizzato"});
    if (action === "replies") return out(findReplies(req.items));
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

// ---- Mail di conferma (solo presidente) ----
function sendPlain(req) {
  const to = String(req.to || "").trim();
  const subject = String(req.subject || "").slice(0, 200);
  const body = String(req.body || "").slice(0, 5000);
  if (!EMAIL_RE.test(to)) return {ok: false, error: "destinatario non valido"};
  if (!subject || !body) return {ok: false, error: "messaggio vuoto"};
  const options = {to: to, subject: subject, body: body, name: String(req.name || "Roma Club").slice(0, 80)};
  const replyTo = String(req.replyTo || "").trim();
  if (EMAIL_RE.test(replyTo)) options.replyTo = replyTo;
  MailApp.sendEmail(options);
  return {ok: true};
}

// ---- Nuova richiesta: risposta automatica al richiedente e avviso al presidente ----
function newRequest(id) {
  if (!/^[a-z0-9]{8,32}$/.test(id)) return {ok: false, error: "richiesta non valida"};
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty("sent_" + id)) return {ok: true, already: true};

    const rq = fsGet("requests/" + id);
    if (!rq || rq.status !== "pending") return {ok: false, error: "richiesta non trovata"};
    const email = String(rq.email || "").trim();
    if (!EMAIL_RE.test(email)) return {ok: false, error: "email non valida"};

    // Limiti: per indirizzo e al giorno
    const cache = CacheService.getScriptCache();
    const ek = "em_" + Utilities.base64EncodeWebSafe(email.toLowerCase()).slice(0, 60);
    const exempt = EXEMPT_EMAILS.indexOf(email.toLowerCase()) !== -1;
    const cnt = Number(cache.get(ek) || 0);
    if (!exempt && cnt >= MAX_PER_EMAIL_PER_HOUR) return {ok: false, error: "troppe richieste da questo indirizzo"};
    const day = Utilities.formatDate(new Date(), "Europe/Madrid", "yyyy-MM-dd");
    const dk = "day_" + day;
    const dcnt = Number(props.getProperty(dk) || 0);
    if (!exempt && dcnt >= MAX_AUTO_MAILS_PER_DAY) return {ok: false, error: "limite giornaliero raggiunto"};

    const m = fsGet("matches/" + rq.matchId);
    if (!m) return {ok: false, error: "partita non trovata"};
    const st = fsGet("settings/main") || {};
    const template = String(m.autoReply || "").trim() || String(st.defaultReply || "").trim() || DEFAULT_REPLY;
    const club = String(st.club || "Roma Club").slice(0, 80);

    const vars = {
      nome: String(rq.nome || ""), cognome: String(rq.cognome || ""),
      posti: plural(Number(rq.seats) || 0),
      partita: String(m.title || ""), data: longDate(String(m.date || "")), ora: String(m.time || ""),
      opzioni: optionsText(m.options)
    };
    let body = template.replace(/\{(nome|cognome|posti|partita|data|ora|opzioni)\}/g, function (_, k) { return vars[k]; });
    body = body.replace(/\n{3,}/g, "\n\n").trim();
    const subject = "Richiesta ricevuta: " + vars.partita + " [RCM-" + id + "]";

    MailApp.sendEmail({to: email, subject: subject, body: body, name: club});
    props.setProperty("sent_" + id, "1");
    props.setProperty(dk, String(dcnt + 1));
    cache.put(ek, String(cnt + 1), 3600);

    // Ricordo la richiesta: il controllo a tempo avvisa il presidente quando arriva la risposta
    props.setProperty("req_" + id, JSON.stringify({
      id: id, email: email, matchId: String(rq.matchId), nome: rq.nome, cognome: rq.cognome, tel: rq.tel,
      seats: rq.seats, title: vars.partita, data: vars.data, ora: vars.ora, club: club,
      since: new Date().toISOString()
    }));
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

// ---- Lettura delle risposte dalla Gmail ----
function findReplies(items) {
  return {ok: true, replies: matchReplies(items)};
}

// items: [{id, email, since}] -> {id: {text, date, exact}}
function matchReplies(items) {
  const result = {};
  const list = (Array.isArray(items) ? items : []).slice(0, 40);
  const me = Session.getEffectiveUser().getEmail().toLowerCase();
  const byEmail = {};
  list.forEach(function (it) {
    const email = String(it.email || "").trim().toLowerCase();
    if (!/^[a-z0-9]{8,32}$/.test(String(it.id)) || !EMAIL_RE.test(email)) return;
    (byEmail[email] = byEmail[email] || []).push(it);
  });
  Object.keys(byEmail).forEach(function (email) {
    const threads = GmailApp.search("from:" + email + " newer_than:90d", 0, 20);
    const msgs = [];
    threads.forEach(function (t) {
      t.getMessages().forEach(function (msg) {
        if (msg.getFrom().toLowerCase().indexOf(email) === -1) return;
        if (msg.getFrom().toLowerCase().indexOf(me) !== -1) return;
        msgs.push(msg);
      });
    });
    const newest = byEmail[email].slice().sort(function (a, b) { return new Date(b.since) - new Date(a.since); })[0];
    byEmail[email].forEach(function (it) {
      const since = it.since ? new Date(it.since).getTime() - 60000 : 0;
      const code = ("[rcm-" + it.id + "]").toLowerCase();
      let exact = null, loose = null;
      msgs.forEach(function (msg) {
        const when = msg.getDate().getTime();
        if (when < since) return;
        if (msg.getSubject().toLowerCase().indexOf(code) !== -1) {
          if (!exact || when > exact.getDate().getTime()) exact = msg;
        } else if (msg.getSubject().toLowerCase().indexOf("[rcm-") === -1 && it === newest && (!loose || when > loose.getDate().getTime())) loose = msg;
      });
      const pick = exact || loose;
      if (pick) {
        result[it.id] = {
          text: stripQuote(pick.getPlainBody()),
          date: Utilities.formatDate(pick.getDate(), "Europe/Madrid", "dd/MM/yyyy HH:mm"),
          exact: !!exact
        };
      }
    });
  });
  return result;
}

// ---- Controllo a tempo: avvisa il presidente quando arriva una risposta ----
function checkReplies() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const all = props.getProperties();
    const pending = [];
    Object.keys(all).forEach(function (k) {
      if (k.indexOf("req_") !== 0) return;
      let r;
      try { r = JSON.parse(all[k]); } catch (e) { props.deleteProperty(k); return; }
      if (Date.now() - new Date(r.since).getTime() > 60 * 86400000) { props.deleteProperty(k); return; }
      if (!r.notified) pending.push(r);
    });
    if (!pending.length) return;
    const found = matchReplies(pending.slice(0, 40).map(function (r) { return {id: r.id, email: r.email, since: r.since}; }));
    pending.forEach(function (r) {
      const rp = found[r.id];
      if (!rp) return;
      MailApp.sendEmail({
        to: ADMIN_EMAIL,
        subject: "Risposta ricevuta: " + r.nome + " " + r.cognome + ", " + plural(Number(r.seats) || 0) + " (" + r.title + ")",
        body: "Il richiedente ha risposto. Ora puoi accettare o rifiutare la richiesta.\n\n" +
          "Partita: " + r.title + ", " + r.data + " alle " + r.ora + "\n" +
          "Richiedente: " + r.nome + " " + r.cognome + "\nEmail: " + r.email + "\nTelefono: " + r.tel + "\nPosti: " + r.seats + "\n\n" +
          "Risposta (" + rp.date + "):\n" + rp.text + "\n\n" +
          "Gestisci la richiesta qui: " + SITE_URL + "#gestione-prenotazioni-" + r.matchId + "_" + r.id,
        name: String(r.club || "Roma Club")
      });
      r.notified = true;
      props.setProperty("req_" + r.id, JSON.stringify(r));
    });
  } finally {
    lock.releaseLock();
  }
}

// Da eseguire UNA SOLA VOLTA dall'editor: attiva il controllo ogni 5 minuti
function attivaControlloRisposte() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "checkReplies") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("checkReplies").timeBased().everyMinutes(5).create();
}

function stripQuote(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const keep = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^>/.test(l)) break;
    if (/(ha scritto|wrote)\s*:\s*$/i.test(l.trim())) break;
    if (/^(Il giorno|On) .{5,}/.test(l.trim()) && /(ha scritto|wrote)/i.test(lines.slice(i, i + 3).join(" "))) break;
    if (/^-{2,}\s*(Original|Messaggio originale)/i.test(l.trim())) break;
    keep.push(l);
  }
  return keep.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 3000);
}

// ---- Utilità ----
function plural(n) { return n + (n === 1 ? " posto" : " posti"); }
function longDate(s) {
  const p = String(s).split("-").map(Number);
  if (p.length !== 3 || !p[0]) return String(s);
  const d = new Date(p[0], p[1] - 1, p[2]);
  return GL[d.getDay()] + " " + d.getDate() + " " + ML[d.getMonth()] + " " + d.getFullYear();
}
function optionsText(opts) {
  if (!opts || !opts.length) return "";
  return "(scrivi la quantità per ogni opzione):\n" +
    opts.map(function (o, i) { return (i + 1) + ". " + o; }).join("\n");
}

// Lettura di un documento Firestore via REST (valori semplici)
function fsGet(path) {
  const url = "https://firestore.googleapis.com/v1/projects/" + PROJECT_ID + "/databases/(default)/documents/" + path + "?key=" + FIREBASE_API_KEY;
  const r = UrlFetchApp.fetch(url, {muteHttpExceptions: true});
  if (r.getResponseCode() !== 200) return null;
  const f = JSON.parse(r.getContentText()).fields || {};
  const o = {};
  Object.keys(f).forEach(function (k) { o[k] = fsVal(f[k]); });
  return o;
}
function fsVal(v) {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fsVal);
  return null;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
