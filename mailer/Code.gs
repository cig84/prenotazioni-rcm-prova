// Servizio mail del Roma Club (Google Apps Script), versione 5.
// Si pubblica dall'account che spedisce le mail (romaclubmadrid.prenotazioni).
// - Nuova richiesta: avvisa il presidente.
// - Accetta / Rifiuta: invia la mail al richiedente (solo il presidente).

// 1) Presidente: riceve gli avvisi e le risposte, ed è l'unico che può inviare mail dalla pagina
const ADMIN_EMAIL = "romaclubmadrid@gmail.com";

// 2) Chiave API riservata allo script (NON scriverla nel repo: incollala solo su script.google.com)
const FIREBASE_API_KEY = "API_KEY";

const PROJECT_ID = "prenotazioni-roma-club-madrid";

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
  MailApp.sendEmail({to: to, subject: subject, body: body, replyTo: ADMIN_EMAIL,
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

    notify(String(m.title || ""), String(rq.nome || ""), String(rq.cognome || ""));
    props.setProperty("sent_" + id, "1");
    props.setProperty(dk, String(dcnt + 1));
    cache.put(ek, String(cnt + 1), 3600);
    return {ok: true};
  } finally {
    lock.releaseLock();
  }
}

function notify(match, nome, cognome) {
  MailApp.sendEmail({
    to: ADMIN_EMAIL,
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
