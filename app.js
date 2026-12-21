import {initializeApp} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {getAuth,GoogleAuthProvider,signInWithPopup,signOut,onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {getFirestore,collection,doc,onSnapshot,setDoc,updateDoc,writeBatch} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import {CONFIG} from "./config.js";
import {DIAL} from "./prefissi.js";

const $app=document.getElementById("app");
const configured=!!CONFIG&&!/INSERISCI/.test(JSON.stringify(CONFIG));

const ML=["gennaio","febbraio","marzo","aprile","maggio","giugno","luglio","agosto","settembre","ottobre","novembre","dicembre"];
const MS=["gen","feb","mar","apr","mag","giu","lug","ago","set","ott","nov","dic"];
const GL=["domenica","lunedì","martedì","mercoledì","giovedì","venerdì","sabato"];
const GS=["dom","lun","mar","mer","gio","ven","sab"];

/* ---- Stato ---- */
const S={club:"Roma Club",email:"",defaultLimit:25};
let matches=[],bookings=[];
let matchesReady=false,bookingsReady=false,authReady=false,slow=false;
let user=null,loadError="",bookingsError="",unsubBookings=null;
let db=null,auth=null;

const ui={
  open:null,step:"form",errs:[],limitMsg:"",draft:null,scrollTo:null,
  form:{q:1,nome:"",cognome:"",email:"",cc:"IT",tel:""},req:{rid:"",rejecting:false,mail:""},
  nm:{title:"",date:"",time:"",limit:25},nmErr:[],
  editId:null,edit:null,editErr:[],delId:null,
  bkMatch:null,bk:{seats:1,nome:"",cognome:"",email:"",tel:"",editId:null},bkErr:[],bdelId:null,mailFor:null,
  set:{club:"Roma Club",email:"",defaultLimit:25,applyAll:false},setErr:[],setLoaded:false,
  busy:false,err:"",loginErr:""
};
let dirty=false;

/* ---- Utilità ---- */
const pad=n=>String(n).padStart(2,"0");
function todayStr(){const d=new Date();return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());}
function parseD(s){const p=String(s).split("-").map(Number);return new Date(p[0],p[1]-1,p[2]);}
function longDate(s){const d=parseD(s);return GL[d.getDay()]+" "+d.getDate()+" "+ML[d.getMonth()]+" "+d.getFullYear();}
function shortDate(s){const d=parseD(s);return d.getDate()+" "+ML[d.getMonth()];}
const cmp=(a,b)=>(a.date+a.time).localeCompare(b.date+b.time);
const rem=m=>Math.max(0,m.limit-m.taken);
const plural=n=>n+(n===1?" posto":" posti");
const isPast=m=>m.date<todayStr();
const validEmail=s=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s).trim());
const isAdmin=()=>!!(user&&user.email&&CONFIG.adminEmail&&user.email.toLowerCase()===String(CONFIG.adminEmail).toLowerCase());
function sumFor(id,list){let t=0;(list||bookings).forEach(b=>{if(b.matchId===id)t+=Number(b.seats)||0;});return t;}

/* ---- Limite per richiesta e prefissi telefonici ---- */
const MAX_PER=10;
const COUNTRIES=(()=>{
  let dn=null;
  try{dn=new Intl.DisplayNames(["it"],{type:"region"});}catch(e){}
  return Object.keys(DIAL).map(iso=>{
    let name=iso;try{if(dn)name=dn.of(iso)||iso;}catch(e){}
    return {iso:iso,name:name,code:DIAL[iso]};
  }).sort((a,b)=>a.name.localeCompare(b.name,"it"));
})();
function checkPhone(num){
  const raw=String(num).trim();
  if(/^(\+|00)/.test(raw))return "Scrivi il numero senza prefisso internazionale: lo scegli dalla lista.";
  const digits=raw.replace(/[\s.\-()]/g,"");
  if(!/^\d{5,12}$/.test(digits))return "Inserisci un numero di telefono valido, da 5 a 12 cifre e senza prefisso.";
  return "";
}
function fullPhone(iso,num){
  const c=COUNTRIES.find(x=>x.iso===iso)||COUNTRIES.find(x=>x.iso==="IT");
  return "+"+c.code+" "+String(num).replace(/[\s.\-()]/g,"");
}

/* ---- Link di gestione contenuto nella mail di richiesta ---- */
function newRid(){
  const a=new Uint8Array(10);crypto.getRandomValues(a);
  return Array.from(a,x=>(x%36).toString(36)).join("");
}
function encodeReq(o){
  return btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function decodeReq(hh){
  try{
    let b=hh.slice("richiesta-".length).replace(/-/g,"+").replace(/_/g,"/");
    while(b.length%4)b+="=";
    const o=JSON.parse(decodeURIComponent(escape(atob(b))));
    const s=Number(o.s);
    if(!/^[a-z0-9]{8,32}$/.test(String(o.r))||!o.m||!Number.isInteger(s)||s<1||s>MAX_PER)return null;
    if(!o.n||!o.c||!validEmail(o.e)||!o.t)return null;
    return {r:String(o.r),m:String(o.m),s:s,n:String(o.n),c:String(o.c),e:String(o.e),t:String(o.t)};
  }catch(e){return null;}
}
async function sendMail(to,subject,body){
  if(!CONFIG.mailerUrl)throw {code:"no-mailer"};
  const idToken=await auth.currentUser.getIdToken();
  const res=await fetch(CONFIG.mailerUrl,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},
    body:JSON.stringify({idToken:idToken,to:to,subject:subject,body:body,name:S.club,replyTo:S.email})});
  const j=await res.json();
  if(!j.ok)throw {code:"mailer",message:j.error};
}

function add(el,c){
  if(c===null||c===undefined||c===false)return;
  if(Array.isArray(c)){c.forEach(x=>add(el,x));return;}
  el.append(c.nodeType?c:document.createTextNode(String(c)));
}
function h(tag,props){
  const el=document.createElement(tag);let val;
  if(props){for(const k in props){
    const v=props[k];
    if(v===null||v===undefined||v===false)continue;
    if(k==="class")el.className=v;
    else if(k==="value")val=v;
    else if(k==="checked")el.checked=!!v;
    else if(k.slice(0,2)==="on")el.addEventListener(k.slice(2).toLowerCase(),v);
    else el.setAttribute(k,v===true?"":v);
  }}
  for(let i=2;i<arguments.length;i++)add(el,arguments[i]);
  if(val!==undefined)el.value=val;
  return el;
}
function errList(errs){return errs&&errs.length?h("div",{class:"err",role:"alert"},errs.map(e=>h("p",null,e))):null;}
async function copyText(text,btn,ta){
  const old=btn.textContent;
  try{await navigator.clipboard.writeText(text);btn.textContent="Copiato";}
  catch(e){if(ta){ta.focus();ta.select();}btn.textContent="Seleziona e copia";}
  setTimeout(()=>{btn.textContent=old;},2200);
}
function mailto(to,subject,body){
  return "mailto:"+String(to).trim()+"?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(body.replace(/\n/g,"\r\n"));
}

/* ---- Navigazione e disegno ---- */
function route(){
  const hh=location.hash.replace(/^#/,"");
  if(hh.indexOf("richiesta-")===0)return {view:"admin",tab:"richiesta",hh:hh};
  if(hh.indexOf("prenota-")===0)return {view:"book",mid:hh.slice("prenota-".length)};
  if(hh.indexOf("gestione")!==0)return {view:"public"};
  if(hh==="gestione-impostazioni")return {view:"admin",tab:"impostazioni"};
  if(hh.indexOf("gestione-prenotazioni")===0)return {view:"admin",tab:"prenotazioni",mid:hh.slice("gestione-prenotazioni-".length)};
  return {view:"admin",tab:"partite"};
}
function go(hh){
  ui.err="";
  if(location.hash.replace(/^#/,"")===hh)render();
  else if(hh==="")history.pushState(null,"",location.pathname+location.search),render();
  else location.hash=hh;
}
let lastHash=null;
function render(){
  const r=route();
  let view;
  if(!configured)view=setupView();
  else if(r.view==="admin")view=gateView(r);
  else if(r.view==="book")view=bookView(r.mid);
  else view=publicView();
  $app.replaceChildren(view);
  if(location.hash!==lastHash){lastHash=location.hash;if(!ui.scrollTo)window.scrollTo(0,0);}
  if(ui.scrollTo){const el=document.getElementById(ui.scrollTo);ui.scrollTo=null;if(el)el.scrollIntoView({block:"start"});}
}
function focusInApp(){const a=document.activeElement;return !!(a&&$app.contains(a)&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));}
function requestRender(){if(focusInApp()){dirty=true;return;}render();}
document.addEventListener("focusout",()=>{
  if(!dirty)return;
  setTimeout(()=>{if(!focusInApp()){dirty=false;render();}},0);
});
window.addEventListener("hashchange",()=>{ui.err="";render();});
window.addEventListener("popstate",()=>render());

function shell(eyebrow,right,content){
  return h("div",null,
    h("header",{class:"hd"},h("div",{class:"hd-in"},
      h("div",{class:"hd-top"},h("span",{class:"eyebrow"},eyebrow),right),
      h("h1",{class:"h1"},S.club),
      content.lead?h("p",{class:"lead"},content.lead):null)),
    h("main",{class:"wrap"},content.body));
}

/* ---- Configurazione mancante ---- */
function setupView(){
  return shell("Configurazione",null,{body:h("div",{class:"card"},
    h("h2",null,"Manca la configurazione"),
    h("p",null,"Apri il file config.js e inserisci i dati del tuo progetto Firebase e la tua email Google. La guida spiega ogni passo."))});
}

/* ---- Pagina pubblica ---- */
function publicView(){
  const upcoming=matches.filter(m=>!isPast(m)).sort(cmp);
  let list;
  if(loadError)list=h("div",{class:"empty"},h("h2",null,"Calendario non raggiungibile"),h("p",{class:"hint"},"Controlla la connessione e riprova tra poco."));
  else if(!matchesReady)list=h("p",{class:"hint",role:"status"},slow?"Il caricamento è lento. Controlla la connessione.":"Carico il calendario…");
  else if(!upcoming.length)list=h("div",{class:"empty"},h("h2",null,"Nessuna partita in calendario"),h("p",{class:"hint"},"Il calendario verrà pubblicato a breve. Ripassa presto."));
  else list=h("section",{class:"list","aria-label":"Partite in programma"},upcoming.map(matchCard));
  return shell("Prenotazioni partite",null,{
    lead:"Guardiamo la Roma insieme. Scegli la partita, indica quanti posti ti servono e invia la richiesta.",
    body:[
      h("ol",{class:"steps"},
        h("li",null,"Scegli la partita e il numero di posti"),
        h("li",null,"Invia la richiesta per email"),
        h("li",null,"Il presidente la conferma e ti scrive")),
      list,
      h("p",{class:"foot"},S.club+" · ",h("a",{href:"#gestione",style:"color:inherit"},"Area presidente"))]});
}
function resetBooking(){
  ui.draft=null;ui.step="form";ui.errs=[];ui.limitMsg="";
  ui.form={q:1,nome:"",cognome:"",email:"",cc:"IT",tel:""};
}
function matchCard(m){
  const r=rem(m);
  const status=m.closed?"closed":r===0?"full":"open";
  const d=parseD(m.date);
  const pct=m.limit>0?Math.min(100,Math.round(m.taken/m.limit*100)):100;
  const text=status==="closed"?"Prenotazioni chiuse":status==="full"?"Posti esauriti":"Posti occupati: "+pct+"%";
  const canBook=status==="open";
  return h("article",{class:"ticket "+status},
    h("div",{class:"stub","aria-hidden":"true"},h("span",{class:"dow"},GS[d.getDay()]),h("span",{class:"day"},d.getDate()),h("span",{class:"mon"},MS[d.getMonth()])),
    h("div",{class:"tbody"},
      h("h2",{class:"ttl"},m.title),
      h("p",{class:"when"},longDate(m.date)+" · ore "+m.time),
      h("div",{class:"meter",role:"img","aria-label":pct+"% dei posti occupati"},h("i",{style:"width:"+pct+"%"})),
      h("p",{class:"seats"},text),
      canBook?h("div",{class:"tact"},
        h("button",{class:"btn pri",type:"button",onClick:()=>{resetBooking();go("prenota-"+m.id);}},"Prenota")):null));
}

/* ---- Pagina di prenotazione (separata dalla principale) ---- */
function bookView(mid){
  const cancel=()=>{resetBooking();go("");};
  const right=h("button",{class:"btn ghost sm",type:"button",onClick:cancel},"Annulla");
  const m=matches.find(x=>x.id===mid);
  const inDraft=!!(m&&ui.step==="draft"&&ui.draft&&ui.draft.mid===mid);
  let body;
  if(loadError)body=h("div",{class:"empty"},h("h2",null,"Calendario non raggiungibile"),h("p",{class:"hint"},"Controlla la connessione e riprova tra poco."),
    h("button",{class:"btn pri",type:"button",onClick:cancel},"Torna alla pagina principale"));
  else if(!matchesReady)body=h("p",{class:"hint",role:"status"},"Carico la partita…");
  else if(!inDraft&&(!m||isPast(m)||m.closed||rem(m)===0))body=h("div",{class:"empty"},
    h("h2",null,"Questa partita non è prenotabile"),
    h("p",{class:"hint"},"Le prenotazioni sono chiuse oppure i posti sono esauriti."),
    h("button",{class:"btn pri",type:"button",onClick:cancel},"Torna alla pagina principale"));
  else body=[
    h("div",{class:"card"},h("h2",null,m.title),h("p",{class:"when"},longDate(m.date)+" · ore "+m.time)),
    inDraft?draftPanel(m,cancel):formPanel(m,cancel)];
  return shell("Prenotazione",right,{body:body});
}
function fallback(ta,text,subject){
  return h("details",{class:"fb"},
    h("summary",null,"L'app di posta non si apre?"),
    h("div",{class:"bk"},
      h("p",{class:"hint"},"Copia il messaggio e invialo tu stesso all'indirizzo indicato."),
      subject?h("div",{class:"kv"},h("span",{class:"lbl"},"Oggetto"),h("code",{class:"sel"},subject)):null,
      ta,
      h("button",{class:"btn sm",type:"button",onClick:e=>copyText(text,e.currentTarget,ta)},"Copia il messaggio")));
}
function formPanel(m,cancel){
  const r=rem(m),maxQ=Math.min(MAX_PER,r);
  ui.form.q=Math.min(Math.max(1,ui.form.q),Math.max(maxQ,1));
  const qEl=h("span",{class:"qn","aria-live":"polite"},String(ui.form.q));
  const msg=h("p",{class:"msg",role:"status"},ui.limitMsg);
  const bump=delta=>{
    let q=ui.form.q+delta;ui.limitMsg="";
    if(q>maxQ){q=maxQ;ui.limitMsg=r<MAX_PER?"Hai raggiunto il numero massimo di posti prenotabili.":"Puoi richiedere al massimo "+MAX_PER+" posti per prenotazione.";}
    if(q<1)q=1;
    ui.form.q=q;qEl.textContent=String(q);msg.textContent=ui.limitMsg;
  };
  const fld=(id,label,type,key,ac,extra)=>h("div",{class:"f"},
    h("label",{for:id},label),
    h("input",Object.assign({id:id,type:type,value:ui.form[key],autocomplete:ac,required:true,onInput:e=>{ui.form[key]=e.target.value;}},extra||{})));
  return h("form",{class:"card",id:"panel-"+m.id,novalidate:true,onSubmit:e=>{
      e.preventDefault();
      const f=ui.form,errs=[];
      if(!f.nome.trim())errs.push("Inserisci il nome.");
      if(!f.cognome.trim())errs.push("Inserisci il cognome.");
      if(!validEmail(f.email))errs.push("Inserisci un indirizzo email valido.");
      const pe=checkPhone(f.tel);if(pe)errs.push(pe);
      if(f.q>MAX_PER)errs.push("Puoi richiedere al massimo "+MAX_PER+" posti per prenotazione.");
      else if(f.q>rem(m))errs.push("Hai raggiunto il numero massimo di posti prenotabili.");
      ui.errs=errs;
      if(!errs.length){
        ui.draft={mid:m.id,rid:newRid(),q:f.q,nome:f.nome.trim(),cognome:f.cognome.trim(),email:f.email.trim(),tel:fullPhone(f.cc,f.tel)};
        ui.step="draft";
      }
      ui.scrollTo="panel-"+m.id;
      render();
    }},
    h("h2",null,"Richiedi i posti"),
    h("div",{class:"f"},
      h("span",{class:"lbl",id:"q-lbl-"+m.id},"Quanti posti ti servono?"),
      h("div",{class:"stepper",role:"group","aria-labelledby":"q-lbl-"+m.id},
        h("button",{type:"button","aria-label":"Un posto in meno",onClick:()=>bump(-1)},"−"),
        qEl,
        h("button",{type:"button","aria-label":"Un posto in più",onClick:()=>bump(1)},"+")),
      h("p",{class:"hint"},"Massimo "+MAX_PER+" posti per richiesta."),
      msg),
    h("div",{class:"grid2"},fld("f-nome","Nome","text","nome","given-name"),fld("f-cognome","Cognome","text","cognome","family-name")),
    fld("f-email","Email","email","email","email",{inputmode:"email"}),
    h("div",{class:"f"},
      h("label",{for:"f-tel"},"Telefono"),
      h("div",{class:"phone"},
        (()=>{
          const sel=h("select",{id:"f-cc","aria-label":"Prefisso internazionale",autocomplete:"tel-country-code",onChange:e=>{ui.form.cc=e.target.value;}},
            COUNTRIES.map(c=>h("option",{value:c.iso},c.name+" (+"+c.code+")")));
          sel.value=ui.form.cc;return sel;
        })(),
        h("input",{id:"f-tel",type:"tel",inputmode:"tel",autocomplete:"tel-national",placeholder:"Numero senza prefisso",value:ui.form.tel,required:true,onInput:e=>{ui.form.tel=e.target.value;}}))),
    errList(ui.errs),
    S.email?h("div",{class:"acts"},
      h("button",{class:"btn pri",type:"submit"},"Prepara la richiesta"),
      h("button",{class:"btn",type:"button",onClick:cancel},"Annulla")):
      h("p",{class:"note"},"Le richieste via email non sono ancora attive. Riprova più tardi."));
}
function draftPanel(m,cancel){
  const d=ui.draft;
  const subject="Richiesta prenotazione: "+m.title+" del "+shortDate(m.date);
  const body=["Buongiorno,","vorrei prenotare per "+m.title+", "+longDate(m.date)+" alle "+m.time+".","",
    "Posti richiesti: "+d.q,"",
    "Nome: "+d.nome,"Cognome: "+d.cognome,"Email: "+d.email,"Telefono: "+d.tel,"","Grazie.","",
    "---","Per il presidente: accetta o rifiuta questa richiesta da qui:",
    location.origin+location.pathname+"#richiesta-"+encodeReq({r:d.rid,m:m.id,s:d.q,n:d.nome,c:d.cognome,e:d.email,t:d.tel})].join("\n");
  const ta=h("textarea",{id:"d-body",rows:12,readonly:true,value:body,"aria-label":"Testo del messaggio"});
  return h("div",{class:"card",id:"panel-"+m.id},
    h("h2",null,"Ultimo passo: invia la mail"),
    h("div",{class:"draft"},
      h("div",{class:"kv"},h("span",{class:"lbl"},"Posti richiesti"),h("strong",null,String(d.q))),
      h("div",{class:"kv"},h("span",{class:"lbl"},"A nome di"),h("span",null,d.nome+" "+d.cognome)),
      h("div",{class:"kv"},h("span",{class:"lbl"},"La mail va a"),h("code",{class:"sel"},S.email)),
      h("div",{class:"acts"},h("a",{class:"btn pri",href:mailto(S.email,subject,body)},"Apri l'app di posta")),
      fallback(ta,body,subject),
      h("p",{class:"note"},"La richiesta vale solo dopo che hai inviato la mail. Non cancellare il link in fondo al messaggio: serve al presidente per accettarla o rifiutarla. I posti risultano occupati solo dopo la sua conferma."),
      h("div",{class:"acts"},
        h("button",{class:"btn",type:"button",onClick:()=>{ui.step="form";ui.scrollTo="panel-"+m.id;render();}},"Modifica i dati"),
        h("button",{class:"btn",type:"button",onClick:cancel},"Torna alla pagina principale"))));
}

/* ---- Accesso presidente ---- */
function gateView(r){
  if(!authReady)return shell("Gestione",backBtn(),{body:h("p",{class:"hint",role:"status"},"Controllo l'accesso…")});
  if(!user)return shell("Gestione",backBtn(),{body:h("div",{class:"card"},
    h("h2",null,"Area presidente"),
    h("p",null,"Accedi con l'account Google del presidente per gestire calendario e prenotazioni."),
    ui.loginErr?h("p",{class:"err",role:"alert"},ui.loginErr):null,
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"button",onClick:login},"Accedi con Google")))});
  if(!isAdmin())return shell("Gestione",backBtn(),{body:h("div",{class:"card"},
    h("h2",null,"Account non autorizzato"),
    h("p",null,"Hai effettuato l'accesso come "+user.email+", ma questo account non può gestire la pagina."),
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"button",onClick:()=>signOut(auth)},"Esci e cambia account")))});
  return adminView(r);
}
const backBtn=()=>h("button",{class:"btn ghost sm",type:"button",onClick:()=>go("")},"Torna alla pagina pubblica");
async function login(){
  ui.loginErr="";
  try{await signInWithPopup(auth,new GoogleAuthProvider());}
  catch(e){
    ui.loginErr=e&&e.code==="auth/popup-closed-by-user"?"Accesso annullato.":
      e&&e.code==="auth/unauthorized-domain"?"Questo indirizzo non è autorizzato in Firebase. Aggiungilo tra i domini autorizzati (vedi la guida).":
      "Accesso non riuscito. Riprova.";
    render();
  }
}

/* ---- Scritture ---- */
function errMsg(e){
  const c=e&&e.code;
  if(c==="permission-denied")return "Non hai il permesso di salvare. Controlla l'email in firestore.rules e in config.js.";
  if(c==="unavailable")return "Connessione assente. Riprova tra poco.";
  if(c==="resource-exhausted")return "Troppe operazioni. Riprova più tardi.";
  return "Salvataggio non riuscito. Riprova tra poco.";
}
async function run(fn){
  if(ui.busy)return;
  ui.busy=true;ui.err="";render();
  try{await fn();}catch(e){console.error(e);ui.err=errMsg(e);}
  ui.busy=false;render();
}
const mref=id=>doc(db,"matches",id);
const bref=id=>doc(db,"bookings",id);
const newId=col=>doc(collection(db,col)).id;
const dbReady=()=>bookingsReady&&!bookingsError;

/* ---- Pannello di gestione ---- */
function adminView(r){
  const tabs=[["gestione","partite","Partite"],["gestione-prenotazioni","prenotazioni","Prenotazioni"],["gestione-impostazioni","impostazioni","Impostazioni"]];
  const right=h("div",{class:"acts"},
    h("button",{class:"btn ghost sm",type:"button",onClick:()=>go("")},"Pagina pubblica"),
    h("button",{class:"btn ghost sm",type:"button",onClick:()=>signOut(auth)},"Esci"));
  return shell("Gestione",right,{body:[
    h("nav",{class:"tabs","aria-label":"Sezioni"},tabs.map(t=>h("button",{class:"tab",type:"button","aria-current":r.tab===t[1]?"page":null,onClick:()=>go(t[0])},t[2]))),
    banners(),
    r.tab==="richiesta"?requestView(r.hh):r.tab==="partite"?adminPartite():r.tab==="prenotazioni"?adminPrenotazioni(r.mid):adminImpostazioni()]});
}
function banners(){
  const out=[];
  if(ui.err)out.push(h("div",{class:"banner bad",role:"alert"},ui.err));
  if(!S.email)out.push(h("div",{class:"banner"},h("span",null,"Manca l'indirizzo email che riceve le richieste. Senza, i tifosi non possono inviarle."),h("button",{class:"btn sm",type:"button",onClick:()=>go("gestione-impostazioni")},"Imposta l'email")));
  if(bookingsError)out.push(h("div",{class:"banner bad"},"Non riesco a leggere le prenotazioni. Controlla le regole di sicurezza e l'email del presidente."));
  else if(!bookingsReady)out.push(h("div",{class:"banner"},slow?"La lettura delle prenotazioni è lenta. Controlla la connessione.":"Carico le prenotazioni…"));
  if(bookingsReady&&matchesReady){
    const diff=matches.filter(m=>sumFor(m.id)!==m.taken);
    if(diff.length)out.push(h("div",{class:"banner"},h("span",null,"I posti mostrati al pubblico non coincidono con le prenotazioni confermate."),
      h("button",{class:"btn pri sm",type:"button",disabled:ui.busy,onClick:()=>run(async()=>{
        const b=writeBatch(db);diff.forEach(m=>b.update(mref(m.id),{taken:sumFor(m.id)}));await b.commit();})},"Correggi i posti")));
  }
  return out;
}
function fld(id,label,type,obj,key,extra){
  return h("div",{class:"f"},h("label",{for:id},label),
    h("input",Object.assign({id:id,type:type,value:obj[key],onInput:e=>{obj[key]=e.target.value;}},extra||{})));
}
function matchFields(obj,p){
  return h("div",{class:"grid2"},
    fld(p+"-t","Partita","text",obj,"title",{placeholder:"Roma - Lazio",autocomplete:"off"}),
    fld(p+"-d","Data","date",obj,"date"),
    fld(p+"-o","Ora","time",obj,"time"),
    fld(p+"-l","Limite posti","number",obj,"limit",{min:"0",step:"1",inputmode:"numeric"}));
}
function checkMatch(o,minLimit){
  const errs=[],title=String(o.title||"").trim(),lim=Number(o.limit);
  if(!title)errs.push("Scrivi la partita, per esempio Roma - Lazio.");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(o.date||""))errs.push("Scegli la data.");
  if(!/^\d{2}:\d{2}$/.test(o.time||""))errs.push("Scegli l'ora.");
  if(String(o.limit).trim()===""||!Number.isInteger(lim)||lim<0)errs.push("Il limite deve essere un numero intero, zero o più.");
  else if(lim<minLimit)errs.push("Il limite non può essere inferiore ai posti già confermati ("+minLimit+").");
  return {errs:errs,title:title,lim:lim};
}

function adminPartite(){
  const all=matches.slice().sort(cmp);
  const up=all.filter(m=>!isPast(m)),past=all.filter(isPast).reverse();
  return h("div",null,
    h("form",{class:"card",novalidate:true,onSubmit:e=>{
        e.preventDefault();
        const c=checkMatch(ui.nm,0);ui.nmErr=c.errs;
        if(c.errs.length){render();return;}
        const nm=ui.nm;
        run(async()=>{
          await setDoc(mref(newId("matches")),{title:c.title,date:nm.date,time:nm.time,limit:c.lim,closed:false,taken:0});
          ui.nm={title:"",date:"",time:"",limit:S.defaultLimit};
        });
      }},
      h("h2",null,"Nuova partita"),
      matchFields(ui.nm,"nm"),
      errList(ui.nmErr),
      h("div",{class:"acts"},h("button",{class:"btn pri",type:"submit",disabled:ui.busy},"Aggiungi al calendario"))),
    h("h2",{class:"sec"},"In programma"),
    !matchesReady?h("p",{class:"hint"},"Carico le partite…"):up.length?up.map(m=>matchRow(m,false)):h("p",{class:"hint"},"Nessuna partita in programma."),
    past.length?[h("h2",{class:"sec"},"Già giocate"),past.map(m=>matchRow(m,true))]:null);
}
function matchRow(m,past){
  const t=bookingsReady?sumFor(m.id):m.taken;
  const nb=bookings.filter(b=>b.matchId===m.id).length;
  const editing=ui.editId===m.id,deleting=ui.delId===m.id;
  return h("article",{class:"arow"+(past?" past":"")},
    h("div",{class:"ahead"},
      h("div",null,
        h("strong",null,m.title,m.closed?h("span",{class:"badge"},"Chiusa"):null),
        h("span",{class:"sub"},longDate(m.date)+" · ore "+m.time)),
      h("span",{class:"sub"},t+" confermati su "+m.limit+" · liberi "+Math.max(0,m.limit-t))),
    h("div",{class:"acts"},
      h("button",{class:"btn sm",type:"button",disabled:ui.busy,onClick:()=>run(()=>updateDoc(mref(m.id),{closed:!m.closed}))},m.closed?"Riapri le prenotazioni":"Chiudi le prenotazioni"),
      h("button",{class:"btn sm",type:"button",onClick:()=>{
        if(editing){ui.editId=null;}else{ui.editId=m.id;ui.edit={title:m.title,date:m.date,time:m.time,limit:m.limit};ui.editErr=[];ui.delId=null;}
        render();}},editing?"Annulla modifica":"Modifica"),
      h("button",{class:"btn sm",type:"button",onClick:()=>go("gestione-prenotazioni-"+m.id)},"Prenotazioni ("+nb+")"),
      h("button",{class:"btn sm danger",type:"button",onClick:()=>{ui.delId=deleting?null:m.id;ui.editId=null;render();}},"Elimina")),
    editing?h("form",{novalidate:true,class:"bk",onSubmit:e=>{
        e.preventDefault();
        const c=checkMatch(ui.edit,t);ui.editErr=c.errs;
        if(c.errs.length){render();return;}
        const ed=ui.edit;
        run(async()=>{await updateDoc(mref(m.id),{title:c.title,date:ed.date,time:ed.time,limit:c.lim});ui.editId=null;});
      }},
      matchFields(ui.edit,"ed"),errList(ui.editErr),
      h("div",{class:"acts"},h("button",{class:"btn pri sm",type:"submit",disabled:ui.busy},"Salva le modifiche"))):null,
    deleting?h("div",{class:"bk"},
      h("p",{class:"err"},nb?"Verranno eliminate anche "+nb+(nb===1?" prenotazione":" prenotazioni")+" di questa partita.":"La partita verrà tolta dal calendario."),
      h("div",{class:"acts"},
        h("button",{class:"btn danger sm",type:"button",disabled:ui.busy||(nb>0&&!dbReady()),onClick:()=>run(async()=>{
          const b=writeBatch(db);
          bookings.filter(x=>x.matchId===m.id).forEach(x=>b.delete(bref(x.id)));
          b.delete(mref(m.id));
          await b.commit();ui.delId=null;})},"Conferma l'eliminazione"),
        h("button",{class:"btn sm",type:"button",onClick:()=>{ui.delId=null;render();}},"Annulla"))):null);
}

/* ---- Richiesta ricevuta per email: accetta o rifiuta ---- */
function rejectMail(m,q){
  const subject="Richiesta di prenotazione non accettata: "+m.title+" del "+shortDate(m.date);
  const body=["Ciao "+q.n+",","purtroppo non possiamo accettare la tua richiesta di "+plural(q.s)+" per "+m.title+", "+longDate(m.date)+".","",
    "Motivo: ","","Se vuoi, puoi rispondere a questa mail per qualsiasi chiarimento.",S.club].join("\n");
  return {subject:subject,body:body,href:mailto(q.e,subject,body)};
}
async function sendConfirm(m,b){
  ui.req.mail="sending";render();
  const cm=confirmMail(m,b);
  try{await sendMail(b.email,cm.subject,cm.body);ui.req.mail="sent";}
  catch(e){console.error(e);ui.req.mail=e&&e.code==="no-mailer"?"nomailer":"failed";}
  render();
}
function requestView(hh){
  const q=decodeReq(hh);
  if(!q)return h("div",{class:"card"},h("h2",null,"Link non valido"),
    h("p",null,"Il link della richiesta è incompleto o è stato modificato. Chiedi al tifoso di inviare di nuovo la richiesta."),
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"button",onClick:()=>go("gestione")},"Vai alla gestione")));
  if(ui.req.rid!==q.r)ui.req={rid:q.r,rejecting:false,mail:""};
  if(!matchesReady||(!bookingsReady&&!bookingsError))return h("p",{class:"hint",role:"status"},"Carico la richiesta…");
  if(bookingsError)return h("div",{class:"banner bad"},"Non riesco a leggere le prenotazioni, quindi non posso accettare la richiesta.");
  const m=matches.find(x=>x.id===q.m);
  if(!m)return h("div",{class:"card"},h("h2",null,"Partita non trovata"),
    h("p",null,"La partita di questa richiesta non è più in calendario."),
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"button",onClick:()=>go("gestione")},"Vai alla gestione")));
  const existing=bookings.find(b=>b.id===q.r);
  const t=sumFor(m.id),free=Math.max(0,m.limit-t);
  const info=h("div",{class:"card"},
    h("h2",null,m.title),
    h("p",{class:"sub"},longDate(m.date)+" · ore "+m.time),
    h("div",{class:"kv"},h("span",{class:"lbl"},"Richiedente"),h("span",null,q.n+" "+q.c)),
    h("div",{class:"kv"},h("span",{class:"lbl"},"Email"),h("span",null,q.e)),
    h("div",{class:"kv"},h("span",{class:"lbl"},"Telefono"),h("span",null,q.t)),
    h("div",{class:"kv"},h("span",{class:"lbl"},"Posti richiesti"),h("strong",{class:"ttl"},String(q.s))),
    h("p",{class:"seats"},plural(free)+" liberi su "+m.limit+(m.closed?" · prenotazioni chiuse":"")));
  const b={nome:q.n,email:q.e,seats:q.s};
  const cm=confirmMail(m,b);

  if(existing){
    const st=ui.req.mail;
    const mta=h("textarea",{rows:9,readonly:true,value:cm.body,"aria-label":"Testo della mail di conferma"});
    const manual=h("div",{class:"bk"},
      h("p",{class:"note"},"Invia tu la conferma dalla tua app di posta."),
      h("div",{class:"acts"},h("a",{class:"btn pri sm",href:cm.href},"Apri l'app di posta")),
      fallback(mta,cm.body,cm.subject));
    return h("div",null,info,h("div",{class:"card"},
      h("h2",null,"Richiesta accettata"),
      h("p",null,"La prenotazione è salvata e i posti sono scalati."),
      st==="sent"?h("p",{class:"seats",role:"status"},"Mail di conferma inviata a "+q.e+"."):null,
      st==="sending"?h("p",{class:"hint",role:"status"},"Invio della mail di conferma…"):null,
      st==="failed"?h("p",{class:"err",role:"alert"},"La mail di conferma non è partita. Riprova o invia tu il messaggio."):null,
      st==="nomailer"?h("p",{class:"note"},"L'invio automatico non è configurato."):null,
      st==="failed"||st==="nomailer"?manual:null,
      !st&&CONFIG.mailerUrl?h("div",{class:"acts"},h("button",{class:"btn sm",type:"button",disabled:ui.busy,onClick:()=>sendConfirm(m,b)},"Invia la mail di conferma")):null,
      !st&&!CONFIG.mailerUrl?manual:null,
      h("div",{class:"acts"},h("button",{class:"btn",type:"button",onClick:()=>go("gestione-prenotazioni-"+m.id)},"Vedi le prenotazioni"))));
  }

  const notEnough=q.s>free;
  const rj=rejectMail(m,q);
  const rta=ui.req.rejecting?h("textarea",{rows:9,readonly:true,value:rj.body,"aria-label":"Testo della mail di rifiuto"}):null;
  return h("div",null,info,
    notEnough?h("div",{class:"banner bad",role:"alert"},"I posti non bastano più: ne restano "+free+". Puoi rifiutare la richiesta o alzare il limite della partita."):null,
    m.closed&&!notEnough?h("div",{class:"banner"},"Le prenotazioni di questa partita sono chiuse. Puoi comunque accettare questa richiesta."):null,
    h("div",{class:"card"},
      h("h2",null,"Cosa vuoi fare?"),
      h("div",{class:"acts"},
        h("button",{class:"btn pri",type:"button",disabled:ui.busy||notEnough,onClick:()=>{
          if(sumFor(m.id)+q.s>m.limit){ui.err="I posti non bastano più.";render();return;}
          run(async()=>{
            const docData={matchId:m.id,seats:q.s,nome:q.n,cognome:q.c,email:q.e,tel:q.t,createdAt:new Date().toISOString(),via:"link"};
            const next=bookings.concat([Object.assign({id:q.r},docData)]);
            const bt=writeBatch(db);
            bt.set(bref(q.r),docData);
            bt.update(mref(m.id),{taken:sumFor(m.id,next)});
            await bt.commit();
            ui.req.mail="sending";
            sendConfirm(m,b);
          });
        }},"Accetta"),
        h("button",{class:"btn danger",type:"button",disabled:ui.busy,onClick:()=>{ui.req.rejecting=!ui.req.rejecting;render();}},ui.req.rejecting?"Annulla":"Rifiuta")),
      ui.req.rejecting?h("div",{class:"bk"},
        h("p",{class:"note"},"Si apre la tua app di posta con la risposta pronta. Scrivi il motivo dopo \"Motivo:\" e invia."),
        h("div",{class:"acts"},h("a",{class:"btn pri sm",href:rj.href},"Apri l'app di posta")),
        fallback(rta,rj.body,rj.subject)):null));
}

function confirmMail(m,b){
  const subject="Prenotazione confermata: "+m.title+" del "+shortDate(m.date);
  const body=["Ciao "+b.nome+",","la tua prenotazione è confermata.","","Partita: "+m.title,"Data: "+longDate(m.date)+", ore "+m.time,"Posti riservati: "+b.seats,"","Ti aspettiamo!",S.club].join("\n");
  return {subject:subject,body:body,href:mailto(b.email,subject,body)};
}
function adminPrenotazioni(mid){
  const all=matches.slice().sort(cmp);
  if(!matchesReady)return h("p",{class:"hint"},"Carico le partite…");
  if(!all.length)return h("div",{class:"empty"},h("h2",null,"Nessuna partita"),h("p",{class:"hint"},"Aggiungi prima una partita nel calendario."),h("button",{class:"btn pri",type:"button",onClick:()=>go("gestione")},"Vai alle partite"));
  const up=all.filter(m=>!isPast(m));
  const m=all.find(x=>x.id===mid)||up[0]||all[all.length-1];
  if(ui.bkMatch!==m.id){ui.bkMatch=m.id;ui.bk={seats:1,nome:"",cognome:"",email:"",tel:"",editId:null};ui.bkErr=[];ui.bdelId=null;ui.mailFor=null;}
  const list=bookings.filter(b=>b.matchId===m.id).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  const t=bookingsReady?sumFor(m.id):m.taken,free=Math.max(0,m.limit-t),pct=m.limit>0?Math.min(100,Math.round(t/m.limit*100)):100;
  const ready=dbReady();
  const sel=h("select",{id:"bk-match","aria-label":"Partita",onChange:e=>go("gestione-prenotazioni-"+e.target.value)},
    all.map(x=>h("option",{value:x.id},shortDate(x.date)+" · "+x.title)));
  sel.value=m.id;
  const bk=ui.bk,editing=!!bk.editId;
  const bf=(id,label,type,key,extra)=>h("div",{class:"f"},h("label",{for:id},label),h("input",Object.assign({id:id,type:type,value:bk[key],onInput:e=>{bk[key]=e.target.value;}},extra||{})));
  return h("div",null,
    h("div",{class:"card"},
      h("div",{class:"f"},h("label",{for:"bk-match"},"Partita"),sel),
      h("div",{class:"ahead"},h("strong",{class:"ttl"},m.title),h("span",{class:"sub"},longDate(m.date)+" · ore "+m.time)),
      h("div",{class:"meter",role:"img","aria-label":t+" posti confermati su "+m.limit},h("i",{style:"width:"+pct+"%"})),
      h("p",{class:"seats"},t+" confermati · "+plural(free)+" liberi su "+m.limit+(m.closed?" · prenotazioni chiuse":"")),
      h("p",{class:"hint"},"Il limite si cambia nella scheda Partite, con Modifica.")),
    h("form",{class:"card",novalidate:true,onSubmit:e=>{
        e.preventDefault();
        const errs=[],seats=Number(bk.seats);
        const old=editing?((bookings.find(b=>b.id===bk.editId)||{}).seats||0):0;
        if(!bk.nome.trim())errs.push("Inserisci il nome.");
        if(!bk.cognome.trim())errs.push("Inserisci il cognome.");
        if(!validEmail(bk.email))errs.push("Inserisci un indirizzo email valido.");
        if(bk.tel.replace(/\D/g,"").length<6)errs.push("Inserisci un numero di telefono valido.");
        if(!Number.isInteger(seats)||seats<1)errs.push("I posti devono essere almeno 1.");
        else if(t-old+seats>m.limit)errs.push("Superi il limite: restano "+plural(m.limit-(t-old))+". Alza il limite della partita per aggiungerne.");
        ui.bkErr=errs;
        if(errs.length){render();return;}
        const data={seats:seats,nome:bk.nome.trim(),cognome:bk.cognome.trim(),email:bk.email.trim(),tel:bk.tel.trim()};
        const editId=bk.editId;
        run(async()=>{
          const prev=editId?bookings.find(b=>b.id===editId):null;
          const id=editId||newId("bookings");
          const docData=Object.assign({matchId:m.id,createdAt:prev&&prev.createdAt?prev.createdAt:new Date().toISOString()},data);
          const next=bookings.filter(b=>b.id!==id).concat([Object.assign({id:id},docData)]);
          const b=writeBatch(db);
          b.set(bref(id),docData);
          b.update(mref(m.id),{taken:sumFor(m.id,next)});
          await b.commit();
          ui.bk={seats:1,nome:"",cognome:"",email:"",tel:"",editId:null};
        });
      }},
      h("h2",null,editing?"Modifica prenotazione":"Aggiungi prenotazione confermata"),
      h("p",{class:"hint"},"Inseriscila dopo aver approvato la richiesta ricevuta per email. I posti vengono scalati subito."),
      h("div",{class:"grid2"},bf("bk-seats","Posti","number","seats",{min:"1",step:"1",inputmode:"numeric"}),bf("bk-nome","Nome","text","nome",{autocomplete:"off"})),
      h("div",{class:"grid2"},bf("bk-cognome","Cognome","text","cognome",{autocomplete:"off"}),bf("bk-tel","Telefono","tel","tel",{inputmode:"tel",autocomplete:"off"})),
      bf("bk-email","Email","email","email",{inputmode:"email",autocomplete:"off"}),
      errList(ui.bkErr),
      h("div",{class:"acts"},
        h("button",{class:"btn pri",type:"submit",disabled:ui.busy||!ready},editing?"Salva le modifiche":"Conferma e scala i posti"),
        editing?h("button",{class:"btn",type:"button",onClick:()=>{ui.bk={seats:1,nome:"",cognome:"",email:"",tel:"",editId:null};ui.bkErr=[];render();}},"Annulla modifica"):null)),
    h("h2",{class:"sec"},"Prenotazioni confermate ("+list.length+")"),
    list.length?list.map(b=>bookingRow(m,b,ready)):h("p",{class:"hint"},ready?"Nessuna prenotazione confermata per questa partita.":"In attesa delle prenotazioni."));
}
function bookingRow(m,b,ready){
  const mailing=ui.mailFor===b.id,deleting=ui.bdelId===b.id;
  let mailBox=null;
  if(mailing){
    const cm=confirmMail(m,b);
    const ta=h("textarea",{rows:9,readonly:true,value:cm.body,"aria-label":"Testo della mail di conferma"});
    mailBox=h("div",{class:"bk"},
      h("div",{class:"kv"},h("span",{class:"lbl"},"Scrivi a"),h("code",{class:"sel"},b.email)),
      h("div",{class:"acts"},h("a",{class:"btn pri sm",href:cm.href},"Apri l'app di posta")),
      fallback(ta,cm.body,cm.subject));
  }
  return h("article",{class:"arow"},
    h("div",{class:"ahead"},
      h("div",{class:"bk"},h("span",{class:"who"},b.nome+" "+b.cognome),h("span",{class:"sub"},b.email+" · "+b.tel)),
      h("strong",{class:"ttl"},plural(Number(b.seats)||0))),
    h("div",{class:"acts"},
      h("button",{class:"btn sm",type:"button",onClick:()=>{ui.mailFor=mailing?null:b.id;render();}},mailing?"Nascondi la mail":"Mail di conferma"),
      h("button",{class:"btn sm",type:"button",disabled:ui.busy||!ready,onClick:()=>{
        ui.bk={seats:b.seats,nome:b.nome,cognome:b.cognome,email:b.email,tel:b.tel,editId:b.id};ui.bkErr=[];render();
        const el=document.getElementById("bk-seats");if(el){el.scrollIntoView({block:"center"});el.focus();}}},"Modifica"),
      h("button",{class:"btn sm danger",type:"button",onClick:()=>{ui.bdelId=deleting?null:b.id;render();}},"Elimina")),
    mailBox,
    deleting?h("div",{class:"bk"},
      h("p",{class:"err"},"I "+plural(Number(b.seats)||0)+" torneranno disponibili."),
      h("div",{class:"acts"},
        h("button",{class:"btn danger sm",type:"button",disabled:ui.busy||!ready,onClick:()=>run(async()=>{
          const next=bookings.filter(x=>x.id!==b.id);
          const bt=writeBatch(db);
          bt.delete(bref(b.id));
          bt.update(mref(b.matchId),{taken:sumFor(b.matchId,next)});
          await bt.commit();ui.bdelId=null;})},"Conferma l'eliminazione"),
        h("button",{class:"btn sm",type:"button",onClick:()=>{ui.bdelId=null;render();}},"Annulla"))):null);
}

function adminImpostazioni(){
  if(!ui.setLoaded){ui.set={club:S.club,email:S.email,defaultLimit:S.defaultLimit,applyAll:false};ui.setLoaded=true;}
  const st=ui.set;
  return h("form",{class:"card",novalidate:true,onSubmit:e=>{
      e.preventDefault();
      const errs=[],lim=Number(st.defaultLimit);
      if(!st.club.trim())errs.push("Scrivi il nome del club.");
      if(st.email.trim()&&!validEmail(st.email))errs.push("L'indirizzo email non è valido.");
      if(String(st.defaultLimit).trim()===""||!Number.isInteger(lim)||lim<0)errs.push("Il limite predefinito deve essere un numero intero, zero o più.");
      ui.setErr=errs;
      if(errs.length){render();return;}
      const apply=st.applyAll,club=st.club.trim(),email=st.email.trim();
      run(async()=>{
        const b=writeBatch(db);
        b.set(doc(db,"settings","main"),{club:club,email:email,defaultLimit:lim});
        if(apply)matches.forEach(m=>{if(m.date>=todayStr())b.update(mref(m.id),{limit:Math.max(lim,bookingsReady?sumFor(m.id):m.taken)});});
        await b.commit();
        ui.nm.limit=lim;st.applyAll=false;
      });
    }},
    h("h2",null,"Impostazioni"),
    fld("st-club","Nome del club","text",st,"club",{autocomplete:"off"}),
    h("div",{class:"f"},
      h("label",{for:"st-email"},"Email che riceve le richieste"),
      h("input",{id:"st-email",type:"email",inputmode:"email",autocomplete:"off",value:st.email,onInput:e=>{st.email=e.target.value;}}),
      h("p",{class:"hint"},"I tifosi vedono questo indirizzo e gli scrivono per prenotare.")),
    fld("st-lim","Limite predefinito per le nuove partite","number",st,"defaultLimit",{min:"0",step:"1",inputmode:"numeric"}),
    h("label",{class:"checkrow"},
      h("input",{type:"checkbox",checked:st.applyAll,onChange:e=>{st.applyAll=e.target.checked;}}),
      h("span",null,"Applica questo limite anche alle partite future già in calendario (non scende mai sotto i posti già confermati)")),
    errList(ui.setErr),
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"submit",disabled:ui.busy},"Salva le impostazioni")));
}

/* ---- Avvio ---- */
function start(){
  render();
  if(!configured)return;
  const app=initializeApp(CONFIG.firebase);
  db=getFirestore(app);auth=getAuth(app);
  const timer=setTimeout(()=>{if(!matchesReady||(isAdmin()&&!bookingsReady)){slow=true;requestRender();}},10000);

  onSnapshot(doc(db,"settings","main"),snap=>{
    const d=snap.exists()?snap.data():{};
    S.club=d.club||"Roma Club";S.email=d.email||"";
    const lim=Number(d.defaultLimit);S.defaultLimit=Number.isInteger(lim)&&lim>=0?lim:25;
    if(!ui.nm.title&&!ui.nm.date)ui.nm.limit=S.defaultLimit;
    document.title="Prenotazioni "+S.club;
    ui.setLoaded=false;
    requestRender();
  },e=>console.error(e));

  onSnapshot(collection(db,"matches"),snap=>{
    matches=snap.docs.map(d=>{
      const x=d.data(),lim=Number(x.limit),tk=Number(x.taken);
      return {id:d.id,title:String(x.title||""),date:String(x.date||""),time:String(x.time||""),
        limit:Number.isFinite(lim)?lim:0,taken:Number.isFinite(tk)?tk:0,closed:!!x.closed};
    });
    matchesReady=true;loadError="";clearTimeout(timer);slow=false;
    requestRender();
  },e=>{console.error(e);loadError=e.code||"errore";requestRender();});

  onAuthStateChanged(auth,u=>{
    user=u;authReady=true;
    if(unsubBookings){unsubBookings();unsubBookings=null;}
    bookings=[];bookingsReady=false;bookingsError="";
    if(isAdmin()){
      unsubBookings=onSnapshot(collection(db,"bookings"),snap=>{
        bookings=snap.docs.map(d=>Object.assign({id:d.id},d.data()));
        bookingsReady=true;bookingsError="";
        requestRender();
      },e=>{console.error(e);bookingsError=e.code||"errore";requestRender();});
    }
    render();
  });
}
start();
