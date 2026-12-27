// Pulizia delle mail di prenotazione nella casella del presidente (Google Apps Script).
// Sposta nel Cestino le conversazioni di prenotazione ferme da più di 60 giorni.
// Da usare nell'account del presidente. Non va pubblicato come app web.
// Prima volta: esegui "anteprima" (non cancella), poi "attivaPulizia".

const CLUB_MAIL = "romaclubmadrid+prenotazioni@gmail.com";
const SENDER = "romaclubmadrid.prenotazioni@gmail.com";
const MAIL_DAYS = 60;

function attivaPulizia() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "pulizia") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("pulizia").timeBased().everyDays(1).atHour(4).create();
}

// Elenca le conversazioni riconosciute, senza cancellare
function anteprima() {
  const list = conversazioni();
  console.log("Conversazioni di prenotazione: " + list.length);
  list.forEach(function (t) {
    console.log((vecchia(t) ? "[da cancellare] " : "[resta] ") + t.getFirstMessageSubject());
  });
}

function pulizia() {
  const old = conversazioni().filter(vecchia);
  for (let i = 0; i < old.length; i += 100) GmailApp.moveThreadsToTrash(old.slice(i, i + 100));
  console.log("Conversazioni spostate nel Cestino: " + old.length);
}

// Conta l'ultimo messaggio: una conversazione ancora attiva non viene toccata
function vecchia(t) {
  return t.getLastMessageDate().getTime() < Date.now() - MAIL_DAYS * 86400000;
}

// La ricerca di Gmail viene ricontrollata messaggio per messaggio
function conversazioni() {
  const query = "{to:" + CLUB_MAIL + " from:" + SENDER + "}";
  let all = [], page;
  do {
    page = GmailApp.search(query, all.length, 100);
    all = all.concat(page);
  } while (page.length === 100 && all.length < 1000);
  return all.filter(function (t) {
    return t.getMessages().some(function (m) {
      return m.getTo().toLowerCase().indexOf(CLUB_MAIL) !== -1 || m.getFrom().toLowerCase().indexOf(SENDER) !== -1;
    });
  });
}
