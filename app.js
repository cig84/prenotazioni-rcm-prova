import {initializeApp} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {getAuth,GoogleAuthProvider,signInWithPopup,signOut,onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {getFirestore,collection,doc,onSnapshot,setDoc,updateDoc,writeBatch,deleteDoc,Timestamp,serverTimestamp} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import {CONFIG} from "./config.js";
import {DIAL} from "./prefissi.js";

const $app=document.getElementById("app");
const configured=!!CONFIG&&!/INSERISCI/.test(JSON.stringify(CONFIG));

const ML=["gennaio","febbraio","marzo","aprile","maggio","giugno","luglio","agosto","settembre","ottobre","novembre","dicembre"];
const MS=["gen","feb","mar","apr","mag","giu","lug","ago","set","ott","nov","dic"];
const GL=["domenica","lunedì","martedì","mercoledì","giovedì","venerdì","sabato"];
const GS=["dom","lun","mar","mer","gio","ven","sab"];

/* ---- Stato ---- */
const DEFAULT_REPLY="Ciao {nome},\nper completare la richiesta per {partita}, {data} alle {ora}, distribuisci i tuoi posti tra le opzioni qui sotto e premi \"Invia richiesta\".\n\nRiceverai la nostra risposta via email.";
const S={sign:"",defaultLimit:25,defaultReply:DEFAULT_REPLY,opt:[null,null]};
let matches=[],bookings=[],requests=[];
let matchesReady=false,bookingsReady=false,requestsReady=false,authReady=false,slow=false;
let user=null,loadError="",bookingsError="",requestsError="",unsubBookings=null,unsubRequests=null;
let db=null,auth=null;
// Testo della mail automatica: documento riservato al presidente (contiene l'indirizzo del ritrovo)
let reminder=null,reminderError="",unsubReminder=null;

const ui={
  open:null,nmOpen:false,bkOpen:false,step:"form",errs:[],limitMsg:"",draft:null,scrollTo:null,
  form:{q:1,kids:0,kidsOpen:false,nome:"",cognome:"",email:"",email2:"",cc:"IT",tel:""},pick:{},
  nm:{title:"",date:"",time:"",limit:25,opts:[],price:""},nmErr:[],
  editId:null,edit:null,editErr:[],delId:null,
  bkMatch:null,bk:null,bkErr:[],bdelId:null,mailFor:null,
  set:{sign:"",defaultLimit:25,defaultReply:DEFAULT_REPLY},setErr:[],setLoaded:false,
  choices:{},acc:{},comp:{},rejId:null,writeId:null,focusRid:"",notice:"",
  busy:false,err:"",loginErr:"",focusTo:null,attOpen:{},catOpen:false,mailOpen:{},qdelId:null,opDel:null,oldOpen:false, rejOpen:false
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
const kidsText=k=>k>0?"di cui "+k+(k===1?" bambino":" bambini"):"";
const adults=(seats,kids)=>Math.max(0,(Number(seats)||0)-(Number(kids)||0));
const isPast=m=>m.date<todayStr();
const TZ=(CONFIG&&CONFIG.timeZone)||"Europe/Madrid";
const CLOSE_MS=4*3600*1000,EXPIRE_MS=2*3600*1000;
function tzOffsetMs(utcMs,tz){
  const p={};
  new Intl.DateTimeFormat("en-US",{timeZone:tz,hourCycle:"h23",year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric",second:"numeric"})
    .formatToParts(new Date(utcMs)).forEach(x=>{p[x.type]=Number(x.value);});
  return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-Math.floor(utcMs/1000)*1000;
}
function zonedToMs(dateStr,timeStr,tz){
  const d=String(dateStr).split("-").map(Number),t=String(timeStr).split(":").map(Number);
  const wall=Date.UTC(d[0],d[1]-1,d[2],t[0],t[1]||0);
  let g=wall;
  for(let i=0;i<3;i++)g=wall-tzOffsetMs(g,tz);
  return g;
}
const startMs=m=>m.startMs||zonedToMs(m.date,m.time,TZ);
const autoClosed=m=>Date.now()>=startMs(m)-CLOSE_MS;
const isExpired=m=>Date.now()>=startMs(m)-EXPIRE_MS;
const canBook=m=>!m.closed&&m.options.length>0&&rem(m)>0&&!autoClosed(m);
const validEmail=s=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s).trim());
const isAdmin=()=>!!(user&&user.email&&(CONFIG.adminEmails||[]).some(a=>String(a).toLowerCase()===user.email.toLowerCase()));
function sumFor(id,list){let t=0;(list||bookings).forEach(b=>{if(b.matchId===id)t+=Number(b.seats)||0;});return t;}

/* ---- Limite per richiesta e prefissi telefonici ---- */
const MAX_PER=10;
// Nome fisso di pagina e mittente; la firma in fondo alle mail si cambia in Impostazioni
const CLUB="Roma Club Madrid",SIGN=CLUB+" 'Daniele De Rossi'";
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

/* ---- Richieste e invio mail (Google Apps Script) ---- */
function newRid(){
  const a=new Uint8Array(10);crypto.getRandomValues(a);
  return Array.from(a,x=>(x%36).toString(36)).join("");
}
async function callMailer(payload,withAdmin){
  if(!CONFIG.mailerUrl)throw {code:"no-mailer"};
  const p=Object.assign({},payload);
  if(withAdmin)p.idToken=await auth.currentUser.getIdToken();
  const res=await fetch(CONFIG.mailerUrl,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(p)});
  const j=await res.json();
  if(!j.ok)throw {code:"mailer",message:j.error};
  return j;
}
const delDate=d=>{const t=shortDate(d);return (/^(1|8|11)\D/.test(t)?"dell'":"del ")+t;};
const writeDraft=(m,nome)=>({subject:m.title+" "+delDate(m.date),body:"Ciao "+nome+",\n\n\n"+(S.sign||SIGN)});
const signed=t=>String(t).replace(/\{firma\}/g,()=>S.sign||SIGN);
const sendMail=(to,subject,body,m)=>callMailer({action:"send",to:to,subject:subject,body:signed(body),name:CLUB,matchDate:m.date,matchTime:m.time},true);
const MAX_OPTS=10;
// le due "Solo consumazione": si sceglie il prezzo creando la partita; sono anche le sole opzioni dei soci
const PRICES=["5€","10€"],SOCIO_OPTS=["Solo consumazione -> 5€","Solo consumazioni -> 10€"];
const isSolo=n=>/^solo consumazion[ei]/i.test(n);
// tipo della partita (5€ o 10€), mostrato solo nell'area admin
const entryNote=(m,seats)=>{const i=matchType(m);return i<0?null:h("p",null,"L'entrata per questa partita dà diritto a "+(i?"2 consumazioni":"1 consumazione")+" per persona. Scegli "+(seats>1?"le opzioni":"l'opzione")+" che preferisci.");};
const typeBadge=m=>{const i=SOCIO_OPTS.findIndex(o=>m.options.includes(o));return i<0?null:h("span",{class:"badge"},PRICES[i]);};
const cleanOpts=list=>[...new Set(list.map(x=>String(x).trim().slice(0,60).trim()).filter(Boolean))];
// elenco salvato nelle Impostazioni; finché non esiste si parte dalle opzioni delle partite già create
// due elenchi di opzioni, uno per tipo di partita: 0 = da 5€, 1 = da 10€
const catalog=g=>(S.opt[g]||[]).filter(n=>!isSolo(n));
const matchType=m=>SOCIO_OPTS.findIndex(o=>m.options.includes(o));
function saveCatalog(g,next,fail){
  S.opt[g]=next;
  setDoc(doc(db,"settings","main"),{["options"+PRICES[g].replace("€","")]:next},{merge:true}).catch(e=>{console.error(e);ui.err=fail;render();});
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

/* ---- Navigazione e disegno ---- */
function route(){
  const hh=location.hash.replace(/^#/,"");
    if(hh.indexOf("prenota-")===0)return {view:"book",mid:hh.slice("prenota-".length)};
  if(hh.indexOf("gestione")!==0)return {view:"public"};
  if(hh.indexOf("gestione-presenze-")===0)return {view:"admin",tab:"presenze",mid:hh.slice("gestione-presenze-".length)};
  if(hh==="gestione-impostazioni")return {view:"admin",tab:"impostazioni"};
  if(hh.indexOf("gestione-prenotazioni")===0){const t=hh.slice("gestione-prenotazioni-".length).split("_");return {view:"admin",tab:"prenotazioni",mid:t[0],rid:t[1]||""};}
  return {view:"admin",tab:"partite"};
}
function go(hh){
  ui.catOpen=false;ui.mailOpen={};ui.opDel=null;ui.qdelId=null;
  ui.err="";
  if(location.hash.replace(/^#/,"")===hh)render();
  else if(hh==="")history.pushState(null,"",location.pathname+location.search),render();
  else location.hash=hh;
}
let lastHash=null,pendingFocus=null,lastSaid="";
const $live=h("div",{class:"sr",role:"status"});
document.body.append($live);
const labelOf=el=>el.getAttribute("aria-label")||el.textContent;
const sameAs=k=>Array.from($app.querySelectorAll(k.tag)).filter(el=>labelOf(el)===k.label);
function focusKey(){
  const a=document.activeElement;
  if(!a||a===$app||!$app.contains(a))return null;
  if(a.id)return {id:a.id};
  const k={tag:a.tagName,label:labelOf(a)};k.i=sameAs(k).indexOf(a);return k;
}
function restoreFocus(k){
  let el=null;
  if(ui.focusTo){el=$app.querySelector(ui.focusTo);ui.focusTo=null;k=null;pendingFocus=null;}
  else if(k)el=k.id?document.getElementById(k.id):sameAs(k)[k.i];
  if(el&&!el.matches("button,input,select,textarea,a"))el.tabIndex=-1;
  if(el&&!el.disabled){el.focus({preventScroll:true});pendingFocus=null;}
  else pendingFocus=k;
}
function announce(){
  const t=Array.from($app.querySelectorAll("[data-live]"),el=>el.getAttribute("data-live")||el.textContent).filter(Boolean).join(". ");
  if(t!==lastSaid){lastSaid=t;$live.textContent=t;}
}
function render(){
  const key=focusKey()||pendingFocus;
  const r=route();
  let view;
  if(!configured)view=setupView();
  else if(r.view==="admin")view=gateView(r);
  else if(r.view==="book")view=bookView(r.mid);
  else view=publicView();
  $app.replaceChildren(view);
  restoreFocus(key);
  announce();
  if(location.hash!==lastHash){lastHash=location.hash;if(!ui.scrollTo)window.scrollTo(0,0);}
  if(ui.scrollTo){const el=document.getElementById(ui.scrollTo);ui.scrollTo=null;if(el)el.scrollIntoView({block:"start"});}
}
function focusInApp(){const a=document.activeElement;return !!(a&&$app.contains(a)&&a.type!=="checkbox"&&a.type!=="radio"&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));}
function requestRender(){if(focusInApp()){dirty=true;return;}render();}
document.addEventListener("focusout",()=>{
  if(!dirty)return;
  setTimeout(()=>{if(!focusInApp()){dirty=false;render();}},0);
});
window.addEventListener("hashchange",()=>{ui.err="";render();});
window.addEventListener("popstate",()=>render());

// il nome nelle Impostazioni può già contenere la dedica: in testata va mostrata una volta sola
function shell(eyebrow,right,content){
  return h("div",null,
    h("header",{class:content.brand?"hd public":"hd"},h("div",{class:"hd-in"},
      h("div",{class:"hd-top"},h("span",{class:"eyebrow"},eyebrow),right),
      content.brand?h("div",{class:"brand"},h("img",{class:"logo",src:"logo.png",alt:"",width:"72",height:"72"}),
        h("h1",{class:"h1"},CLUB,h("span",{class:"sub-name"},"'Daniele De Rossi'"))):h("h1",{class:"sr"},SIGN),
      content.lead?h("p",{class:"lead"},content.lead):null)),
    h("main",{class:"wrap"},content.body),
    content.brand?siteFooter():null);
}
function siteFooter(){
  return h("footer",{class:"foot"},
    h("p",null,"© 2017 - "+new Date().getFullYear()+" Roma Club Madrid. Tutti i diritti riservati"),
    h("p",null,h("a",{href:"privacy.html",target:"_blank",rel:"noopener"},"Informativa sulla privacy")));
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
    brand:true,
    body:[
      h("p",{class:"claim"},"Vuoi vedere le partite della AS Roma insieme a noi?"),
      h("ol",{class:"steps"},
        h("li",null,"Scegli la partita e il numero di posti"),
        h("li",null,"Compila i tuoi dati e scegli le opzioni"),
        h("li",null,"Attendi la conferma via mail")),
      list,
      h("p",{class:"adminlink"},h("a",{href:"#gestione"},"Area admin"))]});
}
function resetBooking(){
  ui.draft=null;ui.step="form";ui.errs=[];ui.limitMsg="";
  ui.form={q:1,kids:0,kidsOpen:false,nome:"",cognome:"",email:"",email2:"",cc:"IT",tel:""};ui.pick={};
}
function matchCard(m){
  const r=rem(m);
  const status=m.closed||autoClosed(m)?"closed":r===0?"full":!m.options.length?"soon":"open";
  const d=parseD(m.date);
  const pct=m.limit>0?Math.min(100,Math.round(m.taken/m.limit*100)):100;
  const text=status==="closed"?"Prenotazioni chiuse":status==="full"?"Posti esauriti":status==="soon"?"Prenotazioni non ancora aperte":"Posti ancora disponibili";
  return h("article",{class:"ticket "+status},
    h("div",{class:"stub","aria-hidden":"true"},h("span",{class:"dow"},GS[d.getDay()]),h("span",{class:"day"},d.getDate()),h("span",{class:"mon"},MS[d.getMonth()])),
    h("div",{class:"tbody"},
      h("h2",{class:"ttl"},m.title),
      h("p",{class:"when"},longDate(m.date)+" · ore "+m.time),
      h("div",{class:"meter",role:"img","aria-label":"Occupazione dei posti"},h("i",{style:"width:"+pct+"%"})),
      h("p",{class:"seats"},text),
      status==="open"?h("div",{class:"tact"},
        h("button",{class:"btn pri",type:"button",onClick:()=>{resetBooking();ui.focusTo="main h2";go("prenota-"+m.id);}},"Prenota")):null));
}

/* ---- Pagina di prenotazione (separata dalla principale) ---- */
function bookView(mid){
  const cancel=()=>{resetBooking();go("");};
  const m=matches.find(x=>x.id===mid);
  const sent=!!(m&&ui.step==="sent"&&ui.draft&&ui.draft.mid===mid);
  if(ui.step==="options"&&ui.open!==mid)ui.step="form";
  let body;
  if(loadError)body=h("div",{class:"empty"},h("h2",null,"Calendario non raggiungibile"),h("p",{class:"hint"},"Controlla la connessione e riprova tra poco."),
    h("button",{class:"btn pri",type:"button",onClick:cancel},"Torna alla pagina principale"));
  else if(!matchesReady)body=h("p",{class:"hint",role:"status"},"Carico la partita…");
  else if(!sent&&(!m||isPast(m)||!canBook(m)))body=h("div",{class:"empty"},
    h("h2",null,"Questa partita non è prenotabile"),
    h("p",{class:"hint"},"Le prenotazioni non sono aperte oppure i posti sono esauriti."),
    h("button",{class:"btn pri",type:"button",onClick:cancel},"Torna alla pagina principale"));
  else body=[
    h("div",{class:"card"},h("h2",null,m.title),h("p",{class:"when"},longDate(m.date)+" · ore "+m.time)),
    sent?sentPanel(m,cancel):ui.step==="options"?optionsPanel(m):formPanel(m,cancel)];
  return shell("Prenotazione",null,{brand:true,body:body});
}
let kidsTimer=0;
function formPanel(m,cancel){
  const r=rem(m),maxQ=Math.min(MAX_PER,r);
  ui.form.q=Math.min(Math.max(1,ui.form.q),Math.max(maxQ,1));
  const qEl=h("span",{class:"qn","data-live":ui.form.q+(ui.form.q===1?" persona":" persone")},String(ui.form.q));
  const msg=h("p",{class:"msg","data-live":true},ui.limitMsg);
  const kEl=h("span",{class:"qn","data-live":ui.form.kidsOpen?ui.form.kids+(ui.form.kids===1?" bambino":" bambini"):null},String(ui.form.kids));
  const bumpKids=delta=>{
    clearTimeout(kidsTimer);
    ui.form.kids=Math.min(ui.form.q-1,Math.max(0,ui.form.kids+delta));render();
    // a 0 il selettore si chiude dopo 1 secondo, salvo che nel frattempo si prema di nuovo un tasto
    if(ui.form.kids===0)kidsTimer=setTimeout(()=>{
      if(!ui.form.kidsOpen||ui.form.kids!==0)return;
      ui.form.kidsOpen=false;
      if(document.activeElement&&document.activeElement.closest(".kids"))ui.focusTo=".linkbtn";
      render();
    },1000);
  };
  const bump=delta=>{
    let q=ui.form.q+delta;ui.limitMsg="";
    if(q>maxQ){q=maxQ;ui.limitMsg=r<MAX_PER?"Hai raggiunto il numero massimo di posti prenotabili.":"Puoi richiedere al massimo "+MAX_PER+" posti per prenotazione.";}
    if(q<1)q=1;
    ui.form.q=q;qEl.textContent=String(q);msg.textContent=ui.limitMsg;
    if(q<2){ui.form.kidsOpen=false;ui.form.kids=0;}
    else if(ui.form.kids>q-1){ui.form.kids=q-1;}
    render();
  };
  const fld=(id,label,type,key,ac,extra)=>h("div",{class:"f"},
    h("label",{for:id},label),
    h("input",Object.assign({id:id,type:type,value:ui.form[key],autocomplete:ac,required:true,onInput:e=>{ui.form[key]=e.target.value;}},extra||{})));
  return h("form",{class:"card",id:"panel-"+m.id,novalidate:true,onSubmit:e=>{
      e.preventDefault();
      if(ui.busy)return;
      const f=ui.form,errs=[];
      if(!f.nome.trim())errs.push("Inserisci il nome.");
      if(!f.cognome.trim())errs.push("Inserisci il cognome.");
      if(!validEmail(f.email))errs.push("Inserisci un indirizzo email valido.");
      else if(f.email.trim().toLowerCase()!==f.email2.trim().toLowerCase())errs.push("Le due email non coincidono.");
      if(!Number.isInteger(f.kids)||f.kids<0||(f.kids>0&&f.kids>f.q-1))errs.push("Con i bambini serve almeno un adulto.");
      const pe=checkPhone(f.tel);if(pe)errs.push(pe);
      if(f.q>MAX_PER)errs.push("Puoi richiedere al massimo "+MAX_PER+" posti per prenotazione.");
      else if(f.q>rem(m))errs.push("Hai raggiunto il numero massimo di posti prenotabili.");
      if(!canBook(m))errs.push("Le prenotazioni per questa partita sono chiuse.");
      ui.errs=errs;
      ui.scrollTo="panel-"+m.id;
      if(errs.length){ui.focusTo=".err";render();return;}
      if(chSum(ui.pick,m.options)>adults(f.q,f.kids))ui.pick={};
      ui.open=m.id;ui.step="options";ui.focusTo="#panel-"+m.id;render();
    }},
    h("h2",null,"Richiedi i posti"),
    h("div",{class:"f"},
      h("span",{class:"lbl",id:"q-lbl-"+m.id},"Per quante persone?"),
      h("div",{class:"stepper",role:"group","aria-labelledby":"q-lbl-"+m.id},
        h("button",{type:"button","aria-label":"Un posto in meno",onClick:()=>bump(-1)},"−"),
        qEl,
        h("button",{type:"button","aria-label":"Un posto in più",onClick:()=>bump(1)},"+")),
      h("p",{class:"hint"},"Seleziona max. "+MAX_PER+" posti"),
      msg,
      ui.form.q<2?null:h("button",{class:"linkbtn",type:"button","aria-expanded":ui.form.kidsOpen?"true":"false",onClick:()=>{clearTimeout(kidsTimer);ui.form.kidsOpen=!ui.form.kidsOpen;ui.form.kids=ui.form.kidsOpen?1:0;render();}},"Bambini sotto i 12 anni?"),
      ui.form.kidsOpen?h("div",{class:"stepper kids",role:"group","aria-label":"Numero di bambini sotto i 12 anni"},
        h("button",{type:"button","aria-label":"Un bambino in meno",onClick:()=>bumpKids(-1)},"−"),
        kEl,
        h("button",{type:"button","aria-label":"Un bambino in più",onClick:()=>bumpKids(1)},"+")):null),
    h("div",{class:"grid2"},fld("f-nome","Nome","text","nome","given-name",{maxlength:"60"}),fld("f-cognome","Cognome","text","cognome","family-name",{maxlength:"60"})),
    fld("f-email","Email","email","email","email",{inputmode:"email",maxlength:"120"}),
    fld("f-email2","Conferma email","email","email2","off",{inputmode:"email",maxlength:"120"}),
    h("div",{class:"f"},
      h("label",{for:"f-tel"},"Telefono"),
      h("div",{class:"phone"},
        (()=>{
          const sel=h("select",{id:"f-cc","aria-label":"Prefisso internazionale",autocomplete:"tel-country-code",onChange:e=>{ui.form.cc=e.target.value;}},
            COUNTRIES.map(c=>h("option",{value:c.iso},c.name+" (+"+c.code+")")));
          sel.value=ui.form.cc;return sel;
        })(),
        h("input",{id:"f-tel",type:"tel",inputmode:"tel",autocomplete:"tel-national",maxlength:"20",placeholder:"Numero senza prefisso",value:ui.form.tel,required:true,onInput:e=>{ui.form.tel=e.target.value;}}))),
        h("p",{class:"hint"},"Prima di continuare leggi l'",h("a",{href:"privacy.html",target:"_blank",rel:"noopener",style:"color:inherit"},"informativa sulla privacy"),"."),
    errList(ui.errs),
    CONFIG.mailerUrl?h("div",{class:"acts"},
      h("button",{class:"btn pri",type:"submit"},"Continua"),
      h("button",{class:"btn",type:"button",onClick:cancel},"Annulla")):
      h("p",{class:"note"},"Le prenotazioni non sono ancora attive. Riprova più tardi."));
}
function fillText(m,q){
  const f=ui.form,vars={nome:f.nome.trim(),cognome:f.cognome.trim(),posti:plural(q),partita:m.title,data:longDate(m.date),ora:m.time,opzioni:""};
  return signed(S.defaultReply).replace(/\{(nome|cognome|posti|partita|data|ora|opzioni)\}/g,(_,k)=>vars[k]).replace(/\n{3,}/g,"\n\n").trim();
}
function optionsPanel(m){
  const f=ui.form,q=f.q,need=adults(q,f.kids),ready=chSum(ui.pick,m.options)===need;
  const send=()=>{
    if(ui.busy||chSum(ui.pick,m.options)!==need)return;
    if(q>rem(m)){ui.errs=["Non ci sono più abbastanza posti: torna indietro e riducine il numero."];render();return;}
    const rid=newRid();
    const data={matchId:m.id,seats:q,nome:f.nome.trim(),cognome:f.cognome.trim(),email:f.email.trim(),tel:fullPhone(f.cc,f.tel),choices:chArray(ui.pick,m.options),status:"pending",createdAt:serverTimestamp()};
    if(f.kids>0)data.kids=f.kids;
    ui.busy=true;ui.errs=[];render();
    setDoc(doc(db,"requests",rid),data).then(()=>{
      ui.draft={mid:m.id,email:data.email};ui.step="sent";ui.busy=false;ui.focusTo="#panel-"+m.id;render();
      callMailer({action:"newRequest",requestId:rid},false).catch(e=>console.error(e));
    }).catch(e=>{
      console.error(e);
      ui.errs=[e&&e.code==="permission-denied"?"Non è stato possibile inviare la richiesta: le prenotazioni potrebbero essere chiuse o i posti esauriti. Aggiorna la pagina e riprova.":"Invio non riuscito. Controlla la connessione e riprova."];
      ui.busy=false;render();
    });
  };
  return h("div",{class:"card",id:"panel-"+m.id},
    h("div",{class:"reply"},fillText(m,q)),
    entryNote(m,need),
    counters(m,ui.pick,need,true,true),
    errList(ui.errs),
    h("div",{class:"acts"},
      h("button",{class:"btn pri",type:"button",disabled:ui.busy||!ready,onClick:send},ui.busy?"Invio in corso…":"Invia richiesta"),
      h("button",{class:"btn",type:"button",disabled:ui.busy,onClick:()=>{ui.step="form";ui.errs=[];ui.focusTo="#panel-"+m.id;render();}},"Indietro")));
}
function sentPanel(m,cancel){
  return h("div",{class:"card",id:"panel-"+m.id},
    h("h2",null,"Richiesta inoltrata"),
    h("p",null,"Ti invieremo la risposta via email a "+ui.draft.email+"."),
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"button",onClick:cancel},"Chiudi")));
}
/* ---- Accesso presidente ---- */
function gateView(r){
  if(!authReady)return shell("Area admin",backBtn(),{body:h("p",{class:"hint",role:"status"},"Controllo l'accesso…")});
  if(!user)return shell("Area admin",backBtn(),{body:h("div",{class:"card"},
    h("h2",null,"Area admin"),
    h("p",null,"Accedi con l'account Google del Club per gestire calendario e prenotazioni."),
    ui.loginErr?h("p",{class:"err",role:"alert"},ui.loginErr):null,
    h("div",{class:"acts"},h("button",{class:"btn pri",type:"button",onClick:login},"Accedi con Google")))});
  if(!isAdmin())return shell("Area admin",backBtn(),{body:h("div",{class:"card"},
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
const qref=id=>doc(db,"requests",id);
const newId=col=>doc(collection(db,col)).id;
const dbReady=()=>bookingsReady&&!bookingsError;

/* ---- Pannello di gestione ---- */
function adminView(r){
  const np=requests.filter(q=>{const m=matches.find(x=>x.id===q.matchId);return !q.rejected&&m&&!isExpired(m);}).length;
  const tabs=[["gestione","partite","Partite"],["gestione-prenotazioni","prenotazioni","Prenotazioni"],["gestione-impostazioni","impostazioni","Impostazioni"]];
  const right=h("div",{class:"acts"},
    h("button",{class:"btn ghost sm",type:"button",onClick:()=>go("")},"Pagina pubblica"),
    h("button",{class:"btn ghost sm",type:"button",onClick:()=>signOut(auth)},"Esci"));
  return shell("Area admin",right,{body:[
    h("nav",{class:"tabs","aria-label":"Sezioni"},tabs.map(t=>h("button",{class:"tab",type:"button","aria-current":(r.tab==="presenze"?"partite":r.tab)===t[1]?"page":null,onClick:()=>go(t[0])},t[2],
      t[1]==="prenotazioni"&&np?h("span",{class:"dot",role:"img","aria-label":"richieste da gestire: "+np}):null))),
    banners(),
    r.tab==="partite"?adminPartite():r.tab==="presenze"?adminPresenze(r):r.tab==="prenotazioni"?adminPrenotazioni(r):adminImpostazioni()]});
}
function banners(){
  const out=[];
  if(ui.err)out.push(h("div",{class:"banner bad",role:"alert"},ui.err));
  if(!CONFIG.mailerUrl)out.push(h("div",{class:"banner bad"},"Manca l'indirizzo del servizio di invio mail (mailerUrl in config.js): le richieste non possono partire."));
  if(requestsError)out.push(h("div",{class:"banner bad"},"Non riesco a leggere le richieste. Controlla le regole di sicurezza."));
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
// chi ha ancora scelto quell'opzione: prenotazioni confermate e richieste non scadute
function usersOf(m,name){
  const has=x=>x.matchId===m.id&&(x.choices||[]).some(c=>c.name===name&&c.qty>0);
  return bookings.filter(has).map(b=>b.nome+" "+b.cognome)
    .concat(isExpired(m)?[]:requests.filter(q=>!q.rejected&&has(q)).map(q=>q.nome+" "+q.cognome+" (richiesta in attesa)"));
}
function removeBlock(m,name){
  if(!dbReady()||!requestsReady||requestsError)return "Non posso ancora controllare se «"+name+"» è in uso. Riprova tra poco.";
  const who=usersOf(m,name);
  return who.length?"Non puoi togliere «"+name+"»: è ancora scelta da "+who.join(", ")+". Cambia prima l'opzione in quelle prenotazioni o richieste.":"";
}
function addInput(id,label,obj,key,onAdd){
  const hint="Consumazione + … -> x€",value=obj[key]||"";
  return h("div",{class:"f"},h("label",{for:id},label),
    h("div",{class:"addrow"},
      h("div",{class:"grow","data-v":value||hint},h("textarea",{id:id,rows:1,maxlength:"60",autocomplete:"off",placeholder:hint,value:value,
        onInput:e=>{const v=e.target.value.replace(/\n/g," ");if(v!==e.target.value)e.target.value=v;obj[key]=v;e.target.parentNode.dataset.v=v||hint;},
        onKeydown:e=>{if(e.key==="Enter"){e.preventDefault();onAdd();}}})),
      h("button",{class:"btn xdel",type:"button","aria-label":"Aggiungi l'opzione",onClick:onAdd},"+")));
}
function optionPicker(obj,p,m){
  const g=m?matchType(m):SOCIO_OPTS.indexOf(obj.price);
  const legend=h("legend",{class:"lbl"},m?"Altre opzioni (massimo "+(MAX_OPTS-1)+")":"Altre opzioni");
  if(!m&&g<0)return h("fieldset",{class:"f opts-pick"},legend,h("p",{class:"hint"},"Scegli prima 5€ o 10€."));
  // le partite senza tipo (create prima) vedono tutti e due gli elenchi
  const list=cleanOpts((g<0?catalog(0).concat(catalog(1)):catalog(g)).concat(m?m.options:[],m?obj.opts:[]));
  // "Solo consumazione" la decide il prezzo scelto alla creazione: niente casella
  const auto=!m||m.options.filter(isSolo).length===1;
  const max=m?MAX_OPTS:MAX_OPTS-1,shown=auto?list.filter(n=>!isSolo(n)):list;
  const full="Massimo "+MAX_OPTS+" opzioni per partita.";
  const toggle=(name,on)=>{
    obj.warn="";
    if(on&&obj.opts.length>=max)obj.warn=full;
    else if(!on&&m&&m.options.includes(name))obj.warn=removeBlock(m,name);
    if(!obj.warn)obj.opts=on?obj.opts.concat(name):obj.opts.filter(n=>n!==name);
    render();
  };
  const add=()=>{
    const name=cleanOpts([obj.extra||""])[0];
    if(!name)return;
    obj.warn="";obj.extra="";
    if(auto&&isSolo(name)){obj.warn=m?"Il prezzo di «Solo consumazione» si sceglie solo alla creazione della partita.":"«Solo consumazione» si sceglie con 5€ o 10€.";render();return;}
    if(g>=0&&catalog(1-g).includes(name)){obj.warn="«"+name+"» è già tra le opzioni da "+PRICES[1-g]+": scegli un altro testo.";render();return;}
    if(!obj.opts.includes(name)){if(obj.opts.length<max)obj.opts=obj.opts.concat(name);else obj.warn=full;}
    if(g>=0)saveCatalog(g,cleanOpts(catalog(g).concat(name)),"Non riesco a salvare la nuova opzione nell'elenco.");
    ui.setLoaded=false;
    render();
  };
  return h("fieldset",{class:"f opts-pick"},auto?legend:h("legend",{class:"lbl"},"Opzioni di prenotazione (almeno una, massimo "+MAX_OPTS+")"),
    shown.length?shown.map((n,i)=>checkRow(p+"-op-"+i,n,obj.opts.includes(n),false,on=>toggle(n,on))):h("p",{class:"hint"},"Nessuna opzione salvata"+(g<0?".":" da "+PRICES[g]+": aggiungila qui sotto.")),
    obj.warn?h("p",{class:"err",role:"alert"},obj.warn):null,
    addInput(p+"-new","+ Nuova opzione",obj,"extra",add));
}
function matchFields(obj,p,m){
  return h("div",null,
    h("div",{class:"grid2"},
      fld(p+"-t","Partita","text",obj,"title",{autocomplete:"off"}),
      fld(p+"-d","Data","date",obj,"date"),
      fld(p+"-o","Ora","time",obj,"time"),
      fld(p+"-l","Limite posti","number",obj,"limit",{min:"0",step:"1",inputmode:"numeric"})),
    m?null:h("fieldset",{class:"f opts-pick"},h("legend",{class:"lbl"},"Solo consumazione"),
      SOCIO_OPTS.map((o,i)=>h("label",{class:"chk",for:p+"-price-"+i},
        h("input",{type:"radio",name:p+"-price",id:p+"-price-"+i,checked:obj.price===o,onChange:()=>{obj.price=o;obj.warn="";render();}}),h("span",null,PRICES[i])))),
    optionPicker(obj,p,m));
}
function checkMatch(o,minLimit){
  const errs=[],title=String(o.title||"").trim(),lim=Number(o.limit);
  if(!title)errs.push("Scrivi il nome della partita.");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(o.date||""))errs.push("Scegli la data.");
  if(!/^\d{2}:\d{2}$/.test(o.time||""))errs.push("Scegli l'ora.");
  if(String(o.limit).trim()===""||!Number.isInteger(lim)||lim<0)errs.push("Il limite deve essere un numero intero, zero o più.");
  else if(lim<minLimit)errs.push("Il limite non può essere inferiore ai posti già confermati ("+minLimit+").");
  // nelle nuove partite (o.price definito) la prima opzione è "Solo consumazione" al prezzo scelto
  const isNew=o.price!==undefined;
  if(isNew&&!o.price)errs.push("Scegli il prezzo di «Solo consumazione»: 5€ o 10€.");
  const opts=cleanOpts(isNew?[o.price].concat(o.opts.filter(n=>catalog(SOCIO_OPTS.indexOf(o.price)).includes(n))):o.opts).slice(0,MAX_OPTS);
  if(!isNew&&!opts.length)errs.push("Spunta almeno un'opzione di prenotazione.");
  return {errs:errs,title:title,lim:lim,opts:opts};
}

function adminPartite(){
  const all=matches.slice().sort(cmp);
  const up=all.filter(m=>!isPast(m)),past=all.filter(isPast).reverse();
  return h("div",null,
    !ui.nmOpen?h("button",{class:"btn pri",id:"nm-open",type:"button",onClick:()=>{ui.nmOpen=true;ui.focusTo="form.card h2";render();}},"+ Nuova partita"):
    h("form",{class:"card",novalidate:true,onSubmit:e=>{
        e.preventDefault();
        const c=checkMatch(ui.nm,0);ui.nmErr=c.errs;
        if(c.errs.length){render();return;}
        const nm=ui.nm;
        run(async()=>{
          await setDoc(mref(newId("matches")),{title:c.title,date:nm.date,time:nm.time,startAt:Timestamp.fromMillis(zonedToMs(nm.date,nm.time,TZ)),limit:c.lim,closed:false,taken:0,options:c.opts});
          ui.nm={title:"",date:"",time:"",limit:S.defaultLimit,opts:[],price:""};ui.nmOpen=false;
        });
      }},
      h("h2",null,"Nuova partita"),
      matchFields(ui.nm,"nm"),
      errList(ui.nmErr),
      h("div",{class:"acts"},h("button",{class:"btn pri",type:"submit",disabled:ui.busy},"Aggiungi al calendario"),
        h("button",{class:"btn",type:"button",onClick:()=>{ui.nmOpen=false;ui.nmErr=[];ui.focusTo="#nm-open";render();}},"Annulla"))),
    h("h2",{class:"sec"},"In programma"),
    !matchesReady?h("p",{class:"hint"},"Carico le partite…"):up.length?up.map(m=>matchRow(m,false)):h("p",{class:"hint"},"Nessuna partita in programma."),
    past.length?[h("h2",{class:"sec"},"Già giocate"),past.map(m=>matchRow(m,true))]:null);
}
function matchRow(m,past){
  const t=bookingsReady&&!m.cleaned?sumFor(m.id):m.taken;
  const nb=bookings.filter(b=>b.matchId===m.id).length,nr=requests.filter(q=>q.matchId===m.id).length;
  const editing=ui.editId===m.id,deleting=ui.delId===m.id;
  return h("article",{class:"arow"+(past?" past":"")},
    h("div",{class:"ahead"},
      h("div",null,
        h("strong",null,m.title,typeBadge(m),m.closed?h("span",{class:"badge"},"Chiusa"):autoClosed(m)&&!past?h("span",{class:"badge"},"Chiusa (4 ore prima)"):null),
        h("span",{class:"sub"},longDate(m.date)+" · ore "+m.time)),
      h("span",{class:"sub"},t+" confermati su "+m.limit+(past?"":" · liberi "+Math.max(0,m.limit-t)))),
    h("div",{class:"acts"},
      past?null:[h("button",{class:"btn sm",type:"button",disabled:ui.busy,onClick:()=>run(()=>updateDoc(mref(m.id),{closed:!m.closed}))},m.closed?"Riapri le prenotazioni":"Chiudi le prenotazioni"),
      h("button",{class:"btn sm",type:"button",onClick:()=>{
        if(editing){ui.editId=null;}else{ui.editId=m.id;ui.edit={title:m.title,date:m.date,time:m.time,limit:m.limit,opts:m.options.slice()};ui.editErr=[];ui.delId=null;}
        render();}},editing?"Annulla modifica":"Modifica"),
      h("button",{class:"btn sm",type:"button",onClick:()=>go("gestione-prenotazioni-"+m.id)},"Prenotazioni ("+nb+(nr?", "+nr+" in attesa":"")+")"),
      (m.closed||autoClosed(m))&&!m.cleaned?h("button",{class:"btn sm pri",type:"button",onClick:()=>{ui.focusTo="main h2";go("gestione-presenze-"+m.id);}},"Lista presenze"):null],
      h("button",{class:"btn sm danger",type:"button",onClick:()=>{ui.delId=deleting?null:m.id;ui.editId=null;render();}},"Elimina")),
    editing?h("form",{novalidate:true,class:"bk",onSubmit:e=>{
        e.preventDefault();
        const c=checkMatch(ui.edit,t);
        m.options.filter(n=>!c.opts.includes(n)).forEach(n=>{const w=removeBlock(m,n);if(w)c.errs.push(w);});
        ui.editErr=c.errs;
        if(c.errs.length){render();return;}
        const ed=ui.edit;
        run(async()=>{await updateDoc(mref(m.id),{title:c.title,date:ed.date,time:ed.time,startAt:Timestamp.fromMillis(zonedToMs(ed.date,ed.time,TZ)),limit:c.lim,options:c.opts});ui.editId=null;});
      }},
      matchFields(ui.edit,"ed",m),errList(ui.editErr),
      h("div",{class:"acts"},h("button",{class:"btn pri sm",type:"submit",disabled:ui.busy},"Salva le modifiche"))):null,
    deleting?h("div",{class:"bk"},
      h("p",{class:"err"},nb||nr?"Verranno eliminate anche "+nb+(nb===1?" prenotazione":" prenotazioni")+" e "+nr+(nr===1?" richiesta":" richieste")+" di questa partita.":"La partita verrà tolta dal calendario."),
      h("div",{class:"acts"},
        h("button",{class:"btn danger sm",type:"button",disabled:ui.busy||((nb>0||nr>0)&&!(dbReady()&&requestsReady&&!requestsError)),onClick:()=>run(async()=>{
          const b=writeBatch(db);
          bookings.filter(x=>x.matchId===m.id).forEach(x=>b.delete(bref(x.id)));
          requests.filter(x=>x.matchId===m.id).forEach(x=>b.delete(qref(x.id)));
          b.delete(mref(m.id));
          await b.commit();ui.delId=null;})},"Conferma l'eliminazione"),
        h("button",{class:"btn sm",type:"button",onClick:()=>{ui.delId=null;render();}},"Annulla"))):null);
}

/* ---- Scelte per posto, scrittura mail dalla pagina ---- */
const chSum=(map,opts)=>opts.reduce((t,n)=>t+(Number(map[n])||0),0);
const chArray=(map,opts)=>opts.map(n=>({name:n,qty:Number(map[n])||0})).filter(c=>c.qty>0);
const chMap=ch=>{const o={};(Array.isArray(ch)?ch:[]).forEach(c=>{o[c.name]=c.qty;});return o;};
function counters(m,map,seats,strict,pub){
  const sum=chSum(map,m.options),ok=sum===seats||(!strict&&sum===0);
  return h("div",{class:"f"},
    m.options.map(n=>h("div",{class:"orow"},
      h("span",null,n),
      h("div",{class:"stepper",role:"group","aria-label":n},
        h("button",{type:"button","aria-label":"Una in meno: "+n,onClick:()=>{map[n]=Math.max(0,(Number(map[n])||0)-1);render();}},"−"),
        h("span",{class:"qn"},String(Number(map[n])||0)),
        h("button",{type:"button","aria-label":"Una in più: "+n,onClick:()=>{if(chSum(map,m.options)<seats){map[n]=(Number(map[n])||0)+1;render();}}},"+")))),
    pub?h("p",{class:ok?"hint":"err","data-live":true},ok?"Ora puoi inviare la richiesta!":seats-sum===1?"1 opzione ancora da scegliere":(seats-sum)+" opzioni ancora da scegliere"):
      h("p",{class:ok?"hint":"err"},"Assegnati "+sum+" su "+plural(seats)));
}
function composePanel(key,init,label,after){
  const c=ui.comp[key]||(ui.comp[key]={subject:init.subject,body:init.body,err:"",busy:false});
  return h("div",{class:"bk"},
    h("div",{class:"kv"},h("span",{class:"lbl"},"Scrivi a"),h("code",{class:"sel"},init.to)),
    h("div",{class:"f"},h("label",{for:"cs-"+key},"Oggetto"),h("input",{id:"cs-"+key,type:"text",value:c.subject,onInput:e=>{c.subject=e.target.value;}})),
    h("div",{class:"f"},h("label",{for:"cb-"+key},"Messaggio"),h("textarea",{id:"cb-"+key,rows:9,value:c.body,onInput:e=>{c.body=e.target.value;}})),
    c.err?h("p",{class:"err",role:"alert"},c.err):null,
    h("div",{class:"acts"},
      h("button",{class:"btn pri sm",type:"button",disabled:c.busy||ui.busy,onClick:async()=>{
        const er=!c.subject.trim()||!c.body.trim()?"Scrivi oggetto e messaggio.":init.check?init.check(c):"";
        if(er){c.err=er;render();return;}
        c.busy=true;c.err="";render();
        try{await sendMail(init.to,c.subject.trim(),c.body.trim(),init.m);if(after)await after();delete ui.comp[key];}
        catch(e){console.error(e);c.err=e&&e.code==="no-mailer"?"Il servizio di invio mail non è configurato.":"La mail non è partita. Riprova tra poco.";c.busy=false;}
        render();
      }},c.busy?"Invio…":label),
      h("button",{class:"btn sm",type:"button",disabled:c.busy,onClick:()=>{delete ui.comp[key];if(init.onClose)init.onClose();render();}},"Chiudi")));
}

/* ---- Richieste da gestire ---- */
function rejectMail(m,q){
  const subject="Richiesta di prenotazione non accettata: "+m.title+" "+delDate(m.date);
  const body=["Ciao "+q.nome+",","purtroppo non possiamo accettare la tua richiesta di "+plural(q.seats)+" per "+m.title+", "+longDate(m.date)+".","",
    "Motivo: ","","Se vuoi, puoi rispondere a questa mail per qualsiasi chiarimento.",S.sign||SIGN].join("\n");
  return {subject:subject,body:body};
}
function confirmMail(m,b){
  const subject="Prenotazione confermata: "+m.title+" "+delDate(m.date);
  const lines=["Ciao "+b.nome+",","la tua prenotazione è confermata.","","Partita: "+m.title,"Data: "+longDate(m.date)+", ore "+m.time,"","Posti riservati: "+b.seats+(b.kids>0?" ("+kidsText(b.kids)+")":"")];
  if(b.choices&&b.choices.length)lines.push("Opzioni scelte:",...b.choices.map(c=>"    • "+c.qty+" × "+c.name));
  lines.push("","Il giorno della partita ti invieremo l'indirizzo esatto.","Ci vediamo "+GL[parseD(m.date).getDay()]+"!","",S.sign||SIGN);
  return {subject:subject,body:lines.join("\n")};
}
async function sendConfirm(m,b,custom){
  const cm=custom||confirmMail(m,b);
  try{await sendMail(b.email,cm.subject,cm.body,m);const ok="Prenotazione accettata. Mail di conferma inviata a "+b.email+".";ui.notice=ok;
    setTimeout(()=>{if(ui.notice!==ok)return;ui.notice="";const el=document.getElementById("notice");if(el)el.remove();},5000);}
  catch(e){console.error(e);ui.notice="Prenotazione accettata, ma la mail di conferma a "+b.email+" non è partita. Scrivigli con «Scrivi a "+b.nome+"» accanto alla prenotazione.";}
  render();
}
function acceptReq(m,q){
  const ch=ui.choices[q.id]||(ui.choices[q.id]=chMap(q.choices));
  const acc=ui.acc[q.id];
  if(isExpired(m)){ui.err="La richiesta è scaduta.";render();return;}
  const need=adults(q.seats,q.kids);
  if(m.options.length&&chSum(ch,m.options)!==need){ui.err="Assegna un tipo di prenotazione a "+plural(need)+" (bambini esclusi) prima di accettare.";render();return;}
  if(sumFor(m.id)+q.seats>m.limit){ui.err="I posti non bastano: restano "+plural(Math.max(0,m.limit-sumFor(m.id)))+". Alza il limite o rifiuta la richiesta.";render();return;}
  run(async()=>{
    const docData={matchId:m.id,seats:q.seats,nome:q.nome,cognome:q.cognome,email:q.email,tel:q.tel,choices:chArray(ch,m.options),createdAt:new Date().toISOString(),via:"richiesta"};
    if(q.kids>0)docData.kids=q.kids;
    const next=bookings.concat([Object.assign({id:q.id},docData)]);
    const bt=writeBatch(db);
    bt.set(bref(q.id),docData);
    bt.update(mref(m.id),{taken:sumFor(m.id,next)});
    bt.delete(qref(q.id));
    await bt.commit();
    const custom=acc&&acc.edit?{subject:acc.subject,body:acc.body}:null;
    delete ui.acc[q.id];delete ui.choices[q.id];
    sendConfirm(m,Object.assign({id:q.id},docData),custom);
  });
}
function duplicateNote(m,q){
  const same=x=>x.matchId===m.id&&x.id!==q.id&&String(x.email).trim().toLowerCase()===q.email.trim().toLowerCase();
  const t=bookings.some(same)?"una prenotazione confermata":requests.some(q=>!q.rejected&&same(q))?"un'altra richiesta in attesa":"";
  return t?h("p",{class:"banner dup"},"Attenzione: questa email ha già "+t+" per questa partita."):null;
}
function requestCard(m,q,ready){
  const free=Math.max(0,m.limit-sumFor(m.id)),notEnough=q.seats>free,expired=isExpired(m);
  const ch=ui.choices[q.id]||(ui.choices[q.id]=chMap(q.choices));
  const acc=ui.acc[q.id]||(ui.acc[q.id]={edit:false,subject:"",body:""});
  const rejecting=ui.rejId===q.id,writing=ui.writeId===q.id;
  const b={nome:q.nome,email:q.email,seats:q.seats,kids:q.kids,choices:chArray(ch,m.options)};
  const cm=confirmMail(m,b);
  const accEditor=acc.edit?h("div",{class:"bk"},
    h("div",{class:"f"},h("label",{for:"as-"+q.id},"Oggetto della conferma"),h("input",{id:"as-"+q.id,type:"text",value:acc.subject,onInput:e=>{acc.subject=e.target.value;}})),
    h("div",{class:"f"},h("label",{for:"ab-"+q.id},"Testo della conferma"),h("textarea",{id:"ab-"+q.id,rows:9,value:acc.body,onInput:e=>{acc.body=e.target.value;}})),
    h("div",{class:"acts"},h("button",{class:"btn sm",type:"button",onClick:()=>{acc.subject=cm.subject;acc.body=cm.body;render();}},"Ripristina il testo"))):null;
  return h("article",{class:"arow",id:"req-"+q.id},
    h("div",{class:"ahead"},
      h("div",{class:"bk"},h("span",{class:"who"},q.nome+" "+q.cognome),h("span",{class:"sub"},q.email+" · "+q.tel)),
      h("div",{class:"tot"},h("strong",{class:"ttl"},plural(q.seats)),q.kids>0?h("span",{class:"sub"},kidsText(q.kids)):null)),
    duplicateNote(m,q),
    expired?h("p",{class:"err"},q.rejected?"Partita troppo vicina: non si può più accettare.":"Richiesta scaduta: non si può più accettare."):notEnough?h("p",{class:"err",role:"alert"},"I posti non bastano: ne restano "+free+"."):null,
    m.options.length?counters(m,ch,adults(q.seats,q.kids),true):null,
    h("div",{class:"acts"},
      h("button",{class:"btn pri sm",type:"button",disabled:ui.busy||expired||!ready,onClick:()=>acceptReq(m,q)},"Accetta"),
      q.rejected?h("button",{class:"btn danger sm",type:"button",id:"qdel-"+q.id,disabled:ui.busy,onClick:()=>{ui.qdelId=ui.qdelId===q.id?null:q.id;render();}},"Elimina")
        :h("button",{class:"btn danger sm",type:"button",disabled:ui.busy,onClick:()=>{ui.rejId=rejecting?null:q.id;ui.writeId=null;delete ui.comp["rej-"+q.id];render();}},rejecting?"Annulla":"Rifiuta"),
      h("button",{class:"btn sm",type:"button","aria-label":"Modifica la mail di conferma prima dell'invio","aria-pressed":acc.edit?"true":"false",title:"Modifica la mail di conferma",onClick:()=>{
        acc.edit=!acc.edit;if(acc.edit){acc.subject=cm.subject;acc.body=cm.body;}render();}},"✎"),
      h("button",{class:"btn sm",type:"button",onClick:()=>{ui.writeId=writing?null:q.id;ui.rejId=null;delete ui.comp["w-"+q.id];render();}},writing?"Chiudi":"Scrivi a "+q.nome)),
    q.rejected&&ui.qdelId===q.id?deleteRequestBox(q):null,
    accEditor,
    rejecting&&!q.rejected?composePanel("rej-"+q.id,Object.assign({to:q.email,m:m,
      check:c=>/Motivo:[ \t]*(\n|$)/.test(c.body)?"Scrivi il motivo dopo \"Motivo:\" prima di rifiutare.":"",
      onClose:()=>{ui.rejId=null;}},rejectMail(m,q)),"Rifiuta",async()=>{await updateDoc(qref(q.id),{status:"rejected"});ui.rejId=null;}):null,
    writing?composePanel("w-"+q.id,{to:q.email,m:m,...writeDraft(m,q.nome),onClose:()=>{ui.writeId=null;}},"Invia",async()=>{ui.writeId=null;}):null);
}
function deleteRequestBox(q){
  return confirmBox("La richiesta di "+q.nome+" "+q.cognome+" verrà eliminata.","qdel-yes",
    ()=>{ui.qdelId=null;run(()=>deleteDoc(qref(q.id)));},()=>{ui.qdelId=null;ui.focusTo="#qdel-"+q.id;render();});
}
function requestsSection(m,ready){
  const list=requests.filter(q=>q.matchId===m.id).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  const expired=isExpired(m);
  const waiting=list.filter(q=>!q.rejected);
  const active=expired?[]:waiting,old=expired?waiting:[];
  return h("div",null,
    h("h2",{class:"sec"},"Richieste da gestire ("+active.length+")"),
    !requestsReady?h("p",{class:"hint"},"Carico le richieste…"):
      active.length?active.map(q=>requestCard(m,q,ready)):h("p",{class:"hint"},"Nessuna richiesta in attesa per questa partita."),
    old.length?Object.assign(h("details",{class:"fb",onToggle:e=>{ui.oldOpen=e.target.open;}},
      h("summary",null,"Richieste scadute ("+old.length+")"),
      h("div",{class:"bk"},
        h("p",{class:"hint"},"Sono scadute 2 ore prima dell'inizio della partita. Non si possono più accettare."),
        old.map(q=>h("div",{class:"ahead"},
          h("span",{class:"sub"},q.nome+" "+q.cognome+" · "+q.email+" · "+plural(q.seats)),
          h("button",{class:"btn sm danger",type:"button",id:"qdel-"+q.id,disabled:ui.busy,onClick:()=>{ui.qdelId=ui.qdelId===q.id?null:q.id;render();}},"Elimina"),
          ui.qdelId===q.id?deleteRequestBox(q):null)))),{open:ui.oldOpen}):null);
}

function rejectedSection(m,ready){
  const rejected=requests.filter(q=>q.matchId===m.id&&q.rejected).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  return rejected.length?Object.assign(h("details",{class:"fb",onToggle:e=>{ui.rejOpen=e.target.open;}},
      h("summary",null,"Richieste rifiutate ("+rejected.length+")"),
      h("div",{class:"bk"},rejected.map(q=>requestCard(m,q,ready)))),{open:ui.rejOpen}):null;
}

/* ---- Prenotazioni inserite a mano ("+1 Socio" o "Turisti", senza mail) e modifica di quelle dal sito ---- */
const newBk=()=>({seats:1,kids:0,kidsOpen:false,nome:"",cognome:"",socio:"",email:"",cc:"IT",tel:"",ch:{},editId:null});
function splitPhone(tel){
  const x=/^\+(\d+)\s*(.*)$/.exec(String(tel||""));
  if(!x)return {cc:"IT",tel:String(tel||"")};
  const same=COUNTRIES.filter(c=>String(c.code)===x[1]);
  const c=same.find(y=>["IT","ES","GB","US"].includes(y.iso))||same[0];
  return c?{cc:c.iso,tel:x[2]}:{cc:"IT",tel:String(tel)};
}
let bkKidsTimer=0;
function manualForm(m,taken,ready){
  const close=()=>{clearTimeout(bkKidsTimer);ui.bk=newBk();ui.bkErr=[];ui.bkOpen=false;ui.focusTo="#bk-open";render();};
  if(!ui.bkOpen)return h("button",{class:"btn pri",id:"bk-open",type:"button",onClick:()=>{ui.bk=newBk();ui.bkErr=[];ui.bkOpen="pick";ui.focusTo="#bk-socio";render();}},"+ Aggiungi prenotazione");
  const pick=kind=>()=>{ui.bkOpen=kind;ui.focusTo="#bk-form h2";render();};
  if(ui.bkOpen==="pick")return h("div",{class:"card pick"},
    h("h2",null,"Aggiungi prenotazione"),
    h("button",{class:"btn pri",id:"bk-socio",type:"button",onClick:pick("socio")},"+1 Socio"),
    h("button",{class:"btn pri",id:"bk-turisti",type:"button",onClick:pick("turisti")},"Turisti"),
    h("button",{class:"btn",type:"button",onClick:close},"Annulla"));
  const bk=ui.bk,socio=ui.bkOpen==="socio",web=ui.bkOpen==="sito",editing=!!bk.editId;
  // il socio vede il prezzo della partita; le partite create senza prezzo li mostrano entrambi
  const own=SOCIO_OPTS.filter(o=>m.options.includes(o)),socioOpts=own.length?own:SOCIO_OPTS;
  const fixed=own.length===1?own[0]:null; // con una sola opzione non c'è nulla da scegliere
  const maxQ=Math.max(MAX_PER,bk.seats);
  const bump=d=>{
    bk.seats=Math.min(maxQ,Math.max(1,bk.seats+d));
    if(bk.seats<2){bk.kidsOpen=false;bk.kids=0;}else if(bk.kids>bk.seats-1)bk.kids=bk.seats-1;
    render();
  };
  const bumpKids=d=>{
    clearTimeout(bkKidsTimer);
    bk.kids=Math.min(bk.seats-1,Math.max(0,bk.kids+d));render();
    if(bk.kids===0)bkKidsTimer=setTimeout(()=>{if(ui.bk!==bk||bk.kids!==0)return;bk.kidsOpen=false;render();},1000);
  };
  const step=(label,value,less,more,fn,cls)=>h("div",{class:"stepper"+(cls||""),role:"group","aria-label":label},
    h("button",{type:"button","aria-label":less,onClick:()=>fn(-1)},"−"),
    h("span",{class:"qn","data-live":label+": "+value},String(value)),
    h("button",{type:"button","aria-label":more,onClick:()=>fn(1)},"+"));
  const bf=(id,label,key,extra)=>h("div",{class:"f"},h("label",{for:id},label),
    h("input",Object.assign({id:id,type:"text",autocomplete:"off",maxlength:"60",value:bk[key],onInput:e=>{bk[key]=e.target.value;}},extra||{})));
  const phone=()=>{
    const sel=h("select",{id:"bk-cc","aria-label":"Prefisso internazionale",onChange:e=>{bk.cc=e.target.value;}},
      COUNTRIES.map(c=>h("option",{value:c.iso},c.name+" (+"+c.code+")")));
    sel.value=bk.cc;
    return h("div",{class:"f"},h("label",{for:"bk-tel"},"Telefono"),h("div",{class:"phone"},sel,
      h("input",{id:"bk-tel",type:"tel",inputmode:"tel",autocomplete:"off",maxlength:"20",placeholder:"Numero senza prefisso",value:bk.tel,onInput:e=>{bk.tel=e.target.value;}})));
  };
  const need=adults(bk.seats,bk.kids);
  return h("form",{class:"card",id:"bk-form",novalidate:true,onSubmit:e=>{
      e.preventDefault();
      const errs=[];
      const prev=editing?bookings.find(b=>b.id===bk.editId):null;
      const old=prev?Number(prev.seats)||0:0;
      if(!bk.nome.trim())errs.push("Inserisci il nome.");
      if(socio){
        if(!bk.socio.trim())errs.push("Inserisci il numero di socio.");
        if(!fixed&&chSum(bk.ch,socioOpts)!==need)errs.push("Assegna un tipo di prenotazione a "+plural(need)+" (bambini esclusi).");
      }
      else{
        if(!bk.cognome.trim())errs.push("Inserisci il cognome.");
        if(web&&!validEmail(bk.email))errs.push("Inserisci un indirizzo email valido.");
        const pe=checkPhone(bk.tel);if(pe)errs.push(pe);
        if(m.options.length&&chSum(bk.ch,m.options)!==need)errs.push("Assegna un tipo di prenotazione a "+plural(need)+" (bambini esclusi).");
      }
      if(taken-old+bk.seats>m.limit)errs.push("Superi il limite: restano "+plural(Math.max(0,m.limit-(taken-old)))+". Alza il limite della partita per aggiungerne.");
      ui.bkErr=errs;
      if(errs.length){ui.focusTo=".err";render();return;}
      // l'email c'è solo sulle prenotazioni arrivate dal sito
      const data={seats:bk.seats,nome:bk.nome.trim(),cognome:socio?"":bk.cognome.trim(),email:web?bk.email.trim():"",
        tel:socio?"":fullPhone(bk.cc,bk.tel),choices:socio&&fixed?[{name:fixed,qty:need}]:chArray(bk.ch,socio?socioOpts:m.options)};
      if(socio)data.socio=bk.socio.trim();
      if(bk.kids>0)data.kids=bk.kids;
      const editId=bk.editId;
      run(async()=>{
        const id=editId||newId("bookings");
        const docData=Object.assign({matchId:m.id,createdAt:prev&&prev.createdAt?prev.createdAt:new Date().toISOString()},data);
        const att=keptAtt(prev,docData);
        if(att.length)docData.att=att;
        const next=bookings.filter(b=>b.id!==id).concat([Object.assign({id:id},docData)]);
        const b=writeBatch(db);
        b.set(bref(id),docData);
        b.update(mref(m.id),{taken:sumFor(m.id,next)});
        await b.commit();
        clearTimeout(bkKidsTimer);ui.bk=newBk();ui.bkOpen=false;
      });
    }},
    h("h2",null,web?"Modifica prenotazione":(editing?"Modifica: ":"")+(socio?"+1 Socio":"Turisti")),
    h("div",{class:"f"},h("span",{class:"lbl"},"Per quante persone?"),
      step("Posti",bk.seats,"Un posto in meno","Un posto in più",bump),
      bk.seats<2?null:h("button",{class:"linkbtn",type:"button","aria-expanded":bk.kidsOpen?"true":"false",onClick:()=>{clearTimeout(bkKidsTimer);bk.kidsOpen=!bk.kidsOpen;bk.kids=bk.kidsOpen?1:0;render();}},"Bambini sotto i 12 anni?"),
      bk.kidsOpen?step("Numero di bambini sotto i 12 anni",bk.kids,"Un bambino in meno","Un bambino in più",bumpKids," kids"):null),
    socio?h("div",{class:"grid2"},bf("bk-nome","Nome","nome"),bf("bk-socionum","N° Socio","socio",{inputmode:"numeric",maxlength:"20"}))
      :h("div",{class:"grid2"},bf("bk-nome","Nome","nome"),bf("bk-cognome","Cognome","cognome")),
    web?bf("bk-email","Email","email",{type:"email",inputmode:"email",maxlength:"120"}):null,
    socio?(fixed?h("p",{class:"hint"},need+" × "+fixed):counters({options:socioOpts},bk.ch,need,false)):phone(),
    !socio&&m.options.length?counters(m,bk.ch,need,false):null,
    errList(ui.bkErr),
    h("div",{class:"acts"},
      h("button",{class:"btn pri",type:"submit",disabled:ui.busy||!ready},editing?"Salva le modifiche":"Conferma e scala i posti"),
      h("button",{class:"btn",type:"button",onClick:close},editing?"Annulla modifica":"Annulla")));
}

function adminPrenotazioni(r){
  const mid=r.mid;
  const all=matches.slice().sort(cmp);
  if(!matchesReady)return h("p",{class:"hint"},"Carico le partite…");
  if(!all.length)return h("div",{class:"empty"},h("h2",null,"Nessuna partita"),h("p",{class:"hint"},"Aggiungi prima una partita nel calendario."),h("button",{class:"btn pri",type:"button",onClick:()=>go("gestione")},"Vai alle partite"));
  const up=all.filter(m=>!isPast(m));
  const m=all.find(x=>x.id===mid)||up[0]||all[all.length-1];
  if(ui.bkMatch!==m.id){ui.bkMatch=m.id;ui.bk=newBk();ui.bkErr=[];ui.bkOpen=false;ui.bdelId=null;ui.mailFor=null;ui.rejId=null;ui.writeId=null;}
  if(r.rid&&requestsReady&&ui.focusRid!==r.rid){ui.focusRid=r.rid;ui.scrollTo="req-"+r.rid;}
  const list=bookings.filter(b=>b.matchId===m.id).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  const t=bookingsReady?sumFor(m.id):m.taken,free=Math.max(0,m.limit-t),pct=m.limit>0?Math.min(100,Math.round(t/m.limit*100)):100;
  const ready=dbReady();
  const sel=h("select",{id:"bk-match","aria-label":"Partita",onChange:e=>go("gestione-prenotazioni-"+e.target.value)},
    all.map(x=>h("option",{value:x.id},x.title+" · "+shortDate(x.date))));
  sel.value=m.id;
  if(m.cleaned)return h("div",null,
    h("div",{class:"f"},h("label",{for:"bk-match"},"Partita"),sel),
    h("div",{class:"card"},h("h2",null,"Posti occupati: "+m.taken+" su "+m.limit),
      h("p",{class:"hint"},"I dati dei partecipanti sono stati cancellati 24 ore dopo l'inizio della partita.")));
  const addForm=manualForm(m,t,ready);
  return h("div",null,
    h("div",{class:"card"},
      h("div",{class:"f"},h("label",{for:"bk-match"},"Partita"),sel),
      h("div",{class:"ahead"},h("strong",{class:"ttl"},m.title,typeBadge(m)),h("span",{class:"sub"},longDate(m.date)+" · ore "+m.time)),
      h("div",{class:"meter",role:"img","aria-label":t+" posti confermati su "+m.limit},h("i",{style:"width:"+pct+"%"})),
      h("p",{class:"seats"},t+" confermati · "+plural(free)+" liberi su "+m.limit+(m.closed?" · prenotazioni chiuse":"")),
      optionTotals(list)),
    addForm,
    ui.notice?h("div",{class:"banner",id:"notice"},h("span",{"data-live":true},ui.notice),h("button",{class:"btn sm",type:"button",onClick:()=>{ui.notice="";render();}},"Chiudi")):null,
    requestsSection(m,ready),
    h("h2",{class:"sec"},"Prenotazioni confermate ("+list.length+")"),
    list.length?list.map(b=>bookingRow(m,b,ready)):h("p",{class:"hint"},ready?"Nessuna prenotazione confermata per questa partita.":"In attesa delle prenotazioni."),
    rejectedSection(m,ready));
}
/* ---- Lista presenze ---- */
// att = voci spuntate: i nomi delle opzioni consegnate, oppure "*" se la prenotazione non ha opzioni
// una casella per ogni persona: una per opzione scelta (adulti) e una per bambino.
// La chiave è "opzione\nnumero"; il nome vuoto indica i bambini
function attUnits(b){
  const kids=Number(b.kids)||0,out=[];
  if(b.choices&&b.choices.length)b.choices.forEach(c=>{for(let i=0;i<c.qty;i++)out.push({k:c.name+"\n"+i,opt:c.name,label:c.name,n:1});});
  else out.push({k:"*",opt:"*",label:"Adulti",n:(Number(b.seats)||0)-kids});
  for(let i=0;i<kids;i++)out.push({k:"\nbambino\n"+i,opt:"",label:"Bambino sotto i 12 anni",n:1});
  return out;
}
// le spunte salvate prima, con il solo nome dell'opzione, valgono per tutte le sue caselle
const attOf=b=>{const a=Array.isArray(b.att)?b.att:[];return attUnits(b).filter(u=>a.includes(u.k)||a.includes(u.opt)).map(u=>u.k);};
function keptAtt(prev,next){
  if(!prev)return [];
  const before=attOf(prev),same=k=>k!=="*"||Number(prev.seats)===Number(next.seats);
  return attUnits(next).map(u=>u.k).filter(k=>before.includes(k)&&same(k));
}
function setAtt(b,att){
  ui.err="";
  updateDoc(bref(b.id),{att:att}).catch(e=>{console.error(e);ui.err="Non riesco a salvare la spunta. Controlla la connessione.";render();});
}
function checkRow(id,label,checked,partial,onChange){
  const box=h("input",{type:"checkbox",id:id,onChange:e=>onChange(e.target.checked)});
  box.checked=checked;box.indeterminate=partial;
  return h("label",{class:"chk",for:id},box,h("span",null,label));
}
function adminPresenze(r){
  const m=matches.find(x=>x.id===r.mid);
  const back=h("button",{class:"btn sm",type:"button",onClick:()=>go("gestione")},"Torna alle partite");
  if(!matchesReady||!dbReady())return h("div",null,back,h("p",{class:"hint",role:"status"},"Carico la lista…"));
  if(!m||m.cleaned)return h("div",null,back,h("p",{class:"hint"},"La lista di questa partita non è disponibile."));
  const by=(a,b)=>String(a).localeCompare(String(b),"it",{sensitivity:"base"});
  const full=b=>attOf(b).length===attUnits(b).length;
  const arrived=b=>full(b)?Number(b.seats)||0:attUnits(b).filter(u=>attOf(b).includes(u.k)).reduce((t,u)=>t+u.n,0);
  // prima chi manca ancora, poi le prenotazioni complete; in ogni gruppo per nome e cognome
  const list=bookings.filter(b=>b.matchId===m.id).sort((a,b)=>full(a)-full(b)||by(a.nome,b.nome)||by(a.cognome,b.cognome));
  const total=sumFor(m.id),here=list.reduce((t,b)=>t+arrived(b),0);
  return h("div",null,back,
    h("h2",{class:"sec"},"Lista presenze"),
    h("div",{class:"pin"},
      h("p",{class:"ttl"},m.title),
      h("p",{class:"sub"},longDate(m.date)+" · ore "+m.time),
      h("p",{class:"seats","data-live":true},"Arrivati: "+here+" di "+total)),
    list.length?h("ul",{class:"presenze"},list.map(b=>{
      const att=attOf(b),kids=Number(b.kids)||0,units=attUnits(b),subs=units.length>1||units[0].k!=="*"?units:null;
      const name=b.nome+" "+(b.socio?"Socio n° "+b.socio:b.cognome),done=full(b),open=!done||!!ui.attOpen[b.id];
      // quando la prenotazione diventa completa le opzioni si richiudono
      const save=next=>{delete ui.attOpen[b.id];setAtt(b,next);};
      return h("li",{class:"arow"},
        h("div",{class:"chk-head"},
          checkRow("att-"+b.id,name+" ("+plural(Number(b.seats)||0)+(kids?", "+kidsText(kids):"")+")",done,att.length>0&&!done,on=>save(on?units.map(u=>u.k):[])),
          subs&&done?h("button",{class:"btn sm tog",id:"att-tog-"+b.id,type:"button","aria-expanded":open?"true":"false","aria-label":(open?"Nascondi":"Mostra")+" le opzioni di "+name,onClick:()=>{ui.attOpen[b.id]=!open;render();}},open?"−":"+"):null),
        subs&&open?h("ul",null,subs.map((u,i)=>h("li",null,
          checkRow("att-"+b.id+"-"+i,u.label,att.includes(u.k),false,on=>{
            const next=on?att.concat(u.k):att.filter(k=>k!==u.k);
            // l'ultima spunta nasconde la casella: il focus passa al tasto +
            if(next.length===units.length)ui.focusTo="#att-tog-"+b.id;
            save(next);
          })))):null);
    })):h("p",{class:"hint"},"Nessuna prenotazione confermata per questa partita."));
}
function optionTotals(list){
  if(!list.length)return null;
  const tot=new Map();let kids=0,none=0;
  list.forEach(b=>{
    const k=Number(b.kids)||0;let chosen=0;kids+=k;
    (Array.isArray(b.choices)?b.choices:[]).forEach(c=>{tot.set(c.name,(tot.get(c.name)||0)+c.qty);chosen+=c.qty;});
    none+=Math.max(0,adults(b.seats,k)-chosen);
  });
  const rows=Array.from(tot);
  if(kids)rows.push(["Bambini sotto i 12 anni",kids]);
  if(none)rows.push(["Senza opzione",none]);
  return h("ul",{class:"opts sub","aria-label":"Totali delle prenotazioni confermate"},rows.map(r=>h("li",null,r[0]+": "+r[1])));
}
function bookingRow(m,b,ready){
  const mailing=ui.mailFor===b.id,deleting=ui.bdelId===b.id;
  const mailBox=mailing?composePanel("cf-"+b.id,{to:b.email,m:m,onClose:()=>{ui.mailFor=null;},...writeDraft(m,b.nome)},"Invia",async()=>{ui.mailFor=null;}):null;
  return h("article",{class:"arow"},
    h("div",{class:"ahead"},
      h("div",{class:"bk"},h("span",{class:"who"},b.nome+" "+b.cognome),h("span",{class:"sub"},[b.socio?"Socio n. "+b.socio:"",b.email,b.tel].filter(Boolean).join(" · ")),b.choices&&b.choices.length?[h("span",{class:"sub"},"Opzioni scelte:"),h("ul",{class:"opts sub"},b.choices.map(c=>h("li",null,c.qty+" × "+c.name)))]:null),
      h("div",{class:"tot"},h("strong",{class:"ttl"},plural(Number(b.seats)||0)),b.kids>0?h("span",{class:"sub"},kidsText(Number(b.kids))):null)),
    h("div",{class:"acts"},
      !b.email?null:h("button",{class:"btn sm",type:"button",onClick:()=>{ui.mailFor=mailing?null:b.id;delete ui.comp["cf-"+b.id];render();}},mailing?"Chiudi la mail":"Scrivi a "+b.nome),
      h("button",{class:"btn sm",type:"button",disabled:ui.busy||!ready,onClick:()=>{
        const kids=Number(b.kids)||0;
        ui.bk=Object.assign(newBk(),{seats:Number(b.seats)||1,kids:kids,kidsOpen:kids>0,nome:b.nome,cognome:b.cognome,socio:b.socio||"",email:b.email||"",ch:chMap(b.choices),editId:b.id},splitPhone(b.tel));
        ui.bkErr=[];ui.bkOpen=b.socio?"socio":b.email?"sito":"turisti";ui.scrollTo="bk-form";ui.focusTo="#bk-form h2";render();}},"Modifica"),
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

function confirmBox(text,id,onYes,onNo){
  return h("div",{class:"bk",role:"alert"},h("p",{class:"err"},text),
    h("div",{class:"acts"},
      h("button",{class:"btn danger sm",id:id,type:"button",disabled:ui.busy,onClick:onYes},"Conferma l'eliminazione"),
      h("button",{class:"btn sm",type:"button",onClick:onNo},"Annulla")));
}
function catalogEditor(st){
  const open=ui.catOpen;
  const head=h("div",{class:"sect-head"},h("h3",{class:"lbl"},"Opzioni di prenotazione"),
    h("button",{class:"btn sm tog",id:"st-cat-tog",type:"button","aria-expanded":open?"true":"false","aria-label":(open?"Chiudi":"Apri")+" le opzioni di prenotazione",onClick:()=>{ui.catOpen=!ui.catOpen;ui.opDel=null;render();}},open?"−":"+"));
  if(!open)return h("div",{class:"f"},head);
  return h("div",{class:"f"},head,[0,1].map(g=>catalogGroup(st,g)));
}
function catalogGroup(st,g){
  const L=st.lists[g],list=L.options!==null?L.options:catalog(g);
  const edit=()=>{if(L.options===null){L.options=list.slice();L.orig=list.slice();}return L.options;};
  return h("fieldset",{class:"f opts-pick"},h("legend",{class:"lbl"},PRICES[g]),
    list.map((n,i)=>{const key=g+"-"+i;return h("div",null,h("div",{class:"addrow"},
      // il riquadro va a capo e cresce con il testo (data-v ne dà la misura al CSS)
      h("div",{class:"grow","data-v":n},h("textarea",{id:"st-op-"+key,rows:1,maxlength:"60","aria-label":"Opzione da "+PRICES[g]+" numero "+(i+1),value:n,
        onKeydown:e=>{if(e.key==="Enter")e.preventDefault();},
        onInput:e=>{const v=e.target.value.replace(/\n/g," ");if(v!==e.target.value)e.target.value=v;edit()[i]=v;e.target.parentNode.dataset.v=v;st.confirm=false;}})),
      h("button",{class:"btn danger sm xdel",id:"st-del-"+key,type:"button","aria-label":"Elimina l'opzione da "+PRICES[g]+" numero "+(i+1),onClick:()=>{ui.opDel=ui.opDel===key?null:key;render();}},"X")),
      ui.opDel===key?confirmBox("«"+n+"» verrà tolta dall'elenco.","st-del-yes",
        ()=>{
          ui.opDel=null;edit();
          const saved=L.orig[i];
          L.options.splice(i,1);L.orig.splice(i,1);st.confirm=false;ui.focusTo="#st-cat-tog";
          // si salva subito solo l'eliminazione: le altre modifiche aspettano «Salva le impostazioni»
          if(saved!==null)saveCatalog(g,catalog(g).filter(x=>x!==saved),"Non riesco a eliminare l'opzione. Controlla la connessione.");
          render();
        },
        ()=>{ui.opDel=null;ui.focusTo="#st-del-"+key;render();}):null);}),
    L.warn?h("p",{class:"err",role:"alert"},L.warn):null,
    addInput("st-new-"+g,"Nuova opzione da "+PRICES[g],L,"extra",()=>{
      const name=cleanOpts([L.extra||""])[0];
      if(!name)return;
      L.warn="";
      if(isSolo(name)){L.warn="«Solo consumazione» è già prevista: si sceglie con 5€ o 10€ creando la partita.";render();return;}
      const other=st.lists[1-g];
      if(cleanOpts(other.options!==null?other.options:catalog(1-g)).includes(name)){L.warn="«"+name+"» è già tra le opzioni da "+PRICES[1-g]+": scegli un altro testo.";render();return;}
      if(!cleanOpts(edit()).includes(name)){
        const saved=catalog(g).includes(name);
        L.options.push(name);L.orig.push(saved?null:name);
        if(!saved)saveCatalog(g,cleanOpts(catalog(g).concat(name)),"Non riesco a salvare la nuova opzione. Controlla la connessione.");
      }
      L.extra="";st.confirm=false;render();
    }));
}
/* ---- Rinomina di un'opzione: vale anche per partite non giocate, prenotazioni e richieste ---- */
function planRename(st){
  const errs=[],map=new Map(),names=[];
  const rows=[0,1].flatMap(g=>{const L=st.lists[g];return L.options===null?catalog(g).map(v=>[v,v]):L.options.map((v,i)=>[v,L.orig[i]]);});
  rows.forEach(r=>{
    const name=cleanOpts([r[0]])[0],old=r[1];
    if(!name){if(old)errs.push("Il testo di «"+old+"» non può essere vuoto: per toglierla usa X.");return;}
    if(names.includes(name))errs.push("Due opzioni hanno lo stesso testo: «"+name+"».");
    names.push(name);
    if(old&&old!==name)map.set(old,name);
  });
  const plan={errs:errs,map:map,matches:[],bookings:[],requests:[]};
  if(!map.size||errs.length)return plan;
  if(!matchesReady||!dbReady()||!requestsReady||requestsError){errs.push("Non posso ancora controllare partite e prenotazioni. Riprova tra poco.");return plan;}
  const to=n=>map.has(n)?map.get(n):n,uses=x=>(x.choices||[]).some(c=>map.has(c.name));
  const open=matches.filter(m=>!isPast(m)),ids=new Set(open.map(m=>m.id));
  open.filter(m=>m.options.some(n=>map.has(n))).forEach(m=>{
    const options=m.options.map(to);
    if(new Set(options).size!==options.length)errs.push("«"+m.title+"» avrebbe due opzioni uguali: scegli un altro testo.");
    plan.matches.push({id:m.id,data:{options:options}});
  });
  const choices=x=>x.choices.map(c=>Object.assign({},c,{name:to(c.name)}));
  plan.bookings=bookings.filter(x=>ids.has(x.matchId)&&uses(x)).map(x=>({id:x.id,data:Object.assign({choices:choices(x)},Array.isArray(x.att)?{att:x.att.map(k=>{const p=k.split("\n");p[0]=to(p[0]);return p.join("\n");})}:{})}));
  plan.requests=requests.filter(x=>ids.has(x.matchId)&&uses(x)).map(x=>({id:x.id,data:{choices:choices(x)}}));
  return plan;
}
const planCount=p=>p.matches.length+p.bookings.length+p.requests.length;
function renameConfirm(st,save){
  if(!st.confirm)return null;
  const p=planRename(st);
  if(p.errs.length||!planCount(p))return null;
  const n=(k,one,many)=>k+" "+(k===1?one:many);
  return h("div",{class:"bk",role:"alert"},
    Array.from(p.map,x=>h("p",null,"«"+x[0]+"» diventa «"+x[1]+"»")),
    h("p",null,"Si aggiornano "+n(p.matches.length,"partita","partite")+", "+n(p.bookings.length,"prenotazione","prenotazioni")+" e "+n(p.requests.length,"richiesta","richieste")+". Le mail già inviate non cambiano."),
    h("div",{class:"acts"},
      h("button",{class:"btn pri sm",id:"st-confirm",type:"button",disabled:ui.busy,onClick:()=>save(true)},"Conferma e aggiorna"),
      h("button",{class:"btn sm",type:"button",onClick:()=>{st.confirm=false;render();}},"Annulla")));
}
// Sezione richiudibile con +/−; il testo scritto resta in memoria anche da chiusa
function mailSection(key,id,title,body){
  const open=!!ui.mailOpen[key];
  return h("div",{class:"f"},
    h("div",{class:"sect-head"},open?h("label",{class:"lbl",for:id},title):h("span",{class:"lbl"},title),
      h("button",{class:"btn sm tog",id:id+"-tog",type:"button","aria-expanded":open?"true":"false","aria-label":(open?"Chiudi":"Apri")+": "+title,onClick:()=>{ui.mailOpen[key]=!open;render();}},open?"−":"+")),
    open?body():null);
}
function reminderField(st){
  const off=reminder===null;
  return mailSection("rem","st-rem","Mail info indirizzo",()=>[
    h("textarea",{id:"st-rem",rows:10,maxlength:3000,disabled:off?"":null,value:st.reminder!=null?st.reminder:(reminder||""),onInput:e=>{st.reminder=e.target.value;}}),
    h("p",{class:"hint"},reminderError?"Non riesco a leggere questo testo: aggiorna le regole su Firebase.":"Parte 6 ore prima della partita. Oggetto: «Info per {partita}». Nel testo puoi usare {nome}, {ora} (un'ora prima dell'inizio), {partita}, {opzioni} (le opzioni scelte) e {firma}. Se è vuoto non parte nessuna mail.")]);
}
function adminImpostazioni(){
  if(!ui.setLoaded){ui.set={sign:S.sign||SIGN,defaultLimit:S.defaultLimit,defaultReply:S.defaultReply,lists:[{options:null,extra:""},{options:null,extra:""}]};ui.setLoaded=true;}
  const st=ui.set;
  const save=confirmed=>{
    const errs=[],lim=Number(st.defaultLimit);
    if(!st.sign.trim())errs.push("Scrivi la firma.");
    if(String(st.defaultLimit).trim()===""||!Number.isInteger(lim)||lim<0)errs.push("Il limite predefinito deve essere un numero intero, zero o più.");
    const plan=planRename(st);
    ui.setErr=errs.concat(plan.errs);
    if(ui.setErr.length){st.confirm=false;render();return;}
    // prima di toccare dati già esistenti si chiede conferma
    if(planCount(plan)&&!confirmed){st.confirm=true;ui.focusTo="#st-confirm";render();return;}
    const sign=st.sign.trim(),reply=String(st.defaultReply||"").trim()||DEFAULT_REPLY;
    run(async()=>{
      const b=writeBatch(db);
      const data={signature:sign,defaultLimit:lim,defaultReply:reply};
      st.lists.forEach((L,g)=>{if(L.options!==null||S.opt[g]!==null)data["options"+PRICES[g].replace("€","")]=cleanOpts(L.options!==null?L.options:catalog(g));});
      b.set(doc(db,"settings","main"),data);
      // un unico blocco: o si aggiorna tutto o niente
      plan.matches.forEach(x=>b.update(mref(x.id),x.data));
      plan.bookings.forEach(x=>b.update(bref(x.id),x.data));
      plan.requests.forEach(x=>b.update(qref(x.id),x.data));
      await b.commit();
      // salvata a parte: se fallisce, il resto delle impostazioni è già al sicuro
      if(st.reminder!=null&&st.reminder.trim()!==reminder)await setDoc(doc(db,"private","reminder"),{text:st.reminder.trim()});
      st.reminder=null;
      ui.nm.limit=lim;
      ui.nm.opts=ui.nm.opts.map(n=>plan.map.get(n)||n);
      if(plan.map.size)ui.editId=null;
      ui.setLoaded=false;
    });
  };
  return h("form",{class:"card",novalidate:true,onSubmit:e=>{e.preventDefault();save(false);}},
    h("h2",null,"Impostazioni"),
    h("div",{class:"f"},h("label",{for:"st-sign"},"Firma"),
      h("div",{class:"addrow"},
        h("textarea",{id:"st-sign",rows:2,maxlength:300,readonly:st.signEdit?null:"",value:st.sign,onInput:e=>{st.sign=e.target.value;}}),
        h("button",{class:"btn xdel",id:"st-sign-edit",type:"button","aria-label":"Modifica la firma","aria-pressed":st.signEdit?"true":"false",
          onClick:()=>{st.signEdit=!st.signEdit;ui.focusTo=st.signEdit?"#st-sign":"#st-sign-edit";render();}},"✎")),
      h("p",{class:"hint"},"Chiude le mail inviate; in «Mail info indirizzo» compare dove scrivi {firma}.")),
    fld("st-lim","Limite predefinito per le nuove partite","number",st,"defaultLimit",{min:"0",step:"1",inputmode:"numeric"}),
    mailSection("reply","st-reply","Testo info prenotazione",()=>
      h("textarea",{id:"st-reply",rows:8,value:st.defaultReply,onInput:e=>{st.defaultReply=e.target.value;}})),
    reminderField(st),
    catalogEditor(st),
    errList(ui.setErr),
    renameConfirm(st,save),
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
    const before=JSON.stringify([S.sign,S.defaultReply,S.defaultLimit,S.opt]);
    S.sign=String(d.signature||"").trim();S.defaultReply=String(d.defaultReply||"").trim()||DEFAULT_REPLY;
    const lim=Number(d.defaultLimit);S.defaultLimit=Number.isInteger(lim)&&lim>=0?lim:25;
    S.opt=[d.options5,d.options10].map(a=>Array.isArray(a)?cleanOpts(a):null);
    if(!ui.nm.title&&!ui.nm.date)ui.nm.limit=S.defaultLimit;
    document.title="Prenotazioni "+SIGN;
    if(before!==JSON.stringify([S.sign,S.defaultReply,S.defaultLimit,S.opt]))ui.setLoaded=false;
    requestRender();
  },e=>console.error(e));

  onSnapshot(collection(db,"matches"),snap=>{
    matches=snap.docs.map(d=>{
      const x=d.data(),lim=Number(x.limit),tk=Number(x.taken);
      return {id:d.id,title:String(x.title||""),date:String(x.date||""),time:String(x.time||""),
        limit:Number.isFinite(lim)?lim:0,taken:Number.isFinite(tk)?tk:0,closed:!!x.closed,
        startMs:x.startAt&&x.startAt.toMillis?x.startAt.toMillis():0,
        cleaned:!!x.cleaned,options:Array.isArray(x.options)?x.options.map(String):[]};
    });
    matchesReady=true;loadError="";clearTimeout(timer);slow=false;
    requestRender();
  },e=>{console.error(e);loadError=e.code||"errore";requestRender();});

  onAuthStateChanged(auth,u=>{
    user=u;authReady=true;
    if(unsubBookings){unsubBookings();unsubBookings=null;}
    if(unsubRequests){unsubRequests();unsubRequests=null;}
    if(unsubReminder){unsubReminder();unsubReminder=null;}
    reminder=null;reminderError="";ui.set.reminder=null;
    bookings=[];bookingsReady=false;bookingsError="";
    requests=[];requestsReady=false;requestsError="";
    if(isAdmin()){
      unsubReminder=onSnapshot(doc(db,"private","reminder"),snap=>{
        reminder=String((snap.exists()&&snap.data().text)||"");reminderError="";requestRender();
      },e=>{console.error(e);reminderError=e.code||"errore";requestRender();});
      unsubBookings=onSnapshot(collection(db,"bookings"),snap=>{
        bookings=snap.docs.map(d=>Object.assign({id:d.id},d.data()));
        bookingsReady=true;bookingsError="";
        requestRender();
      },e=>{console.error(e);bookingsError=e.code||"errore";requestRender();});
      unsubRequests=onSnapshot(collection(db,"requests"),snap=>{
        requests=snap.docs.map(d=>{
          const x=d.data(),n=Number(x.seats),ca=x.createdAt&&x.createdAt.toDate?x.createdAt.toDate().toISOString():"";
          return {id:d.id,matchId:String(x.matchId||""),seats:Number.isFinite(n)?n:0,nome:String(x.nome||""),cognome:String(x.cognome||""),email:String(x.email||""),tel:String(x.tel||""),kids:Number(x.kids)||0,createdAt:ca,choices:Array.isArray(x.choices)?x.choices.filter(c=>c&&typeof c.name==="string"):[],rejected:x.status==="rejected"};
        });
        requestsReady=true;requestsError="";requestRender();
      },e=>{console.error(e);requestsError=e.code||"errore";requestsReady=true;requestRender();});
    }
    render();
  });
}
setInterval(()=>{if(matchesReady&&route().view!=="admin")requestRender();},60000);
start();
