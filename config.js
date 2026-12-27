// Unico file da modificare: incolla qui i dati del tuo progetto Firebase
// e l'email dell'account Google che gestirà la pagina (la guida spiega dove trovarli).

export const CONFIG = {
  // Account Google che possono gestire la pagina. Devono coincidere con quelli in firestore.rules.
  // Il secondo è temporaneo: va tolto alla fine del passaggio al nuovo account.
  adminEmails: ["romaclubmadrid@gmail.com", "presidente-precedente@example.com"],

  // Indirizzo del servizio che invia le mail di conferma (Google Apps Script, vedi la guida).
  // Lascia vuoto per inviare le conferme a mano dall'app di posta.
  mailerUrl: "https://script.google.com/macros/s/AKfycbytIg1-7c5PdS_nDHaOuBgUEKK0NTAc_OvZygAIjRyad8wZDrziDqbZ3BWGqSAMuOdbDg/exec",

  // Dati dell'app web di Firebase (Impostazioni progetto > Le tue app > Configurazione SDK).
  firebase: {
apiKey: "AIzaSyB3KqJ1FYU4Q3ZdWol8PxOnQ3TxMjZmmqs",
  authDomain: "prenotazioni-roma-club-madrid.firebaseapp.com",
  projectId: "prenotazioni-roma-club-madrid",
  storageBucket: "prenotazioni-roma-club-madrid.firebasestorage.app",
  messagingSenderId: "13353201110",
  appId: "1:13353201110:web:600058ed32291f45174877"
  }
};
