# Script di invio mail (Google Apps Script)

`Code.gs` è il codice da incollare nel progetto su script.google.com. Non viene eseguito da qui.

- Prima di incollarlo imposta `FIREBASE_API_KEY` (la chiave riservata allo script, limitata a Identity Toolkit API e Cloud Firestore API) e, se serve, `EXEMPT_EMAILS` (indirizzi di prova esenti dai limiti). Non scrivere questi valori nel repo.
- Dopo ogni modifica: Distribuisci > Gestisci distribuzioni > matita sulla distribuzione con l'URL attuale (config.js, `mailerUrl`) > Nuova versione > Distribuisci.
- Non ci sono controlli a tempo: le risposte dei richiedenti arrivano direttamente nella Gmail del presidente e la pagina le legge quando si apre la scheda Prenotazioni.
