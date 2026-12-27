// Pulizia delle mail di prenotazione nella casella del presidente (Google Apps Script).
// Sposta nel Cestino le mail delle partite iniziate da oltre 24 ore.
// Da usare nell'account del presidente. Non va pubblicato come app web.
// Prima volta: esegui "anteprima" (non cancella), poi "attivaPulizia".
// Le mail di prenotazione si riconoscono da data e ora nell'indirizzo (...+pAAAAMMGGHHMM@...)
// e ricevono l'etichetta qui sotto: il resto della posta non viene toccato.

const LABEL = "Prenotazioni RCM";
const HOURS = 24;

function attivaPulizia() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "pulizia") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("pulizia").timeBased().everyHours(1).create();
}

function anteprima() { esegui(false); }
function pulizia() { esegui(true); }

function esegui(cancella) {
  const label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);
  cerca("newer_than:7d").forEach(function (t) {
    if (t.getMessages().some(tag)) t.addLabel(label);
  });
  let n = 0;
  const threads = cerca('label:"' + LABEL + '"');
  threads.forEach(function (t) {
    const msgs = t.getMessages();
    const last = msgs.map(tag).sort().pop();
    msgs.forEach(function (m) {
      const k = tag(m) || last;
      if (m.isInTrash() || !k || !scaduta(k)) return;
      n++;
      if (cancella) m.moveToTrash();
    });
  });
  console.log("Conversazioni di prenotazione: " + threads.length + ", mail" + (cancella ? " cestinate: " : " da cestinare: ") + n);
}

function cerca(query) {
  let all = [], page;
  do {
    page = GmailApp.search(query, all.length, 100);
    all = all.concat(page);
  } while (page.length === 100 && all.length < 1000);
  return all;
}

function tag(m) {
  const x = /\+p(\d{12})@/.exec(m.getTo() + " " + m.getReplyTo() + " " + m.getCc());
  return x ? x[1] : "";
}

function scaduta(k) {
  return Utilities.parseDate(k, "Europe/Madrid", "yyyyMMddHHmm").getTime() < Date.now() - HOURS * 3600000;
}
