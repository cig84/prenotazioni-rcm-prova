# Script di invio mail (Google Apps Script)

`Code.gs` è il codice da incollare nel progetto su script.google.com, nell'account che spedisce le mail. Non viene eseguito da qui.

- Imposta `FIREBASE_API_KEY` (chiave riservata allo script, limitata a Identity Toolkit API e Cloud Firestore API) e, se serve, `EXEMPT_EMAILS`. Non scrivere questi valori nel repo.
- Prima volta: esegui `provaAvviso`, concedi i permessi, poi Distribuisci > Nuova distribuzione > App web ("Esegui come: me", "Chi ha accesso: chiunque") e copia l'URL in config.js (`mailerUrl`).
- Modifiche successive: Distribuisci > Gestisci distribuzioni > matita > Nuova versione.
- Pulizia automatica: incolla `appsscript.json` come manifest; l'account dello script deve avere nel progetto i ruoli "Cloud Datastore User" e "Service Usage Consumer". Prova con `anteprima`, poi esegui `attivaPulizia`.
- `PuliziaPresidente.gs` va in un progetto separato nell'account del presidente: esegui `anteprima`, poi `attivaPulizia`.
