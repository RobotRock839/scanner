// ══════════════════════════════════════════════════════════════════════════
// log-top1.mjs  —  GENERADO AUTOMÁTICAMENTE desde index.html (no editar a mano)
//
// Hace lo mismo que el registro de la página (top 1 / top 3 / gatillo + seguimiento de
// resultados), pero en Node para correr con GitHub Actions aunque tengas todo apagado.
// Las funciones de abajo son copias EXACTAS de las de index.html.
//
// Diferencias con la página:
//  · No hay WebSocket de liquidaciones → "climax" (squeeze) y liqShort5m no están disponibles.
//  · Corre cada ~15 min: el precio de entrada del evento puede estar desfasado hasta ese tiempo.
//  · Los resultados (máx/mín/p1h...) se completan 1 vez por hora con velas de 5m.
//
// Uso:  node log-top1.mjs
// Env opcional: WA_PHONE / WA_APIKEY (CallMeBot) → aviso por WhatsApp de cada 🎯 GATILLO
//               LOG_FILE / STATE_FILE → rutas de salida (por defecto log_top1.json y .state/prevpos.json)
// ══════════════════════════════════════════════════════════════════════════
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const LOG_FILE = process.env.LOG_FILE || new URL('./log_top1.json', import.meta.url).pathname;
const STATE_FILE = process.env.STATE_FILE || new URL('./.state/prevpos.json', import.meta.url).pathname;
const MAX_ENTRIES = 5000;

// ── estado y stubs que en la página existen como variables globales ──
let top1Log = [], logPrevPos = {}, evalLogRunning = false;
const hmCache = {}, raCache = {};
function saveTop1Log() {}                       // el runner guarda el archivo al final
async function fetchLiqs() { return { sL: 0, lL: 0, climax: false }; }   // sin WebSocket en Actions
function avisarGatillo(tk, nv, pos, g) { console.log('🎯 GATILLO SHORT ' + tk.symbol + ' #' + pos + ' · SL ' + g.stop + ' · lev ' + g.lev + 'x'); }   // el aviso por WhatsApp lo manda el runner

const CFG = {
  REAL_DELTA:true,          // CVD con taker-buy real (kline[9]) en vez de aproximar por color de vela
  AGOT_ESTRICTO:true,       // AGOTADO exige señal de debilitamiento (absorción / CVD↓ / retroceso desde el máximo 24h)
  HM_LIQ_MODEL:true,        // heatmap = liquidaciones estimadas por apalancamiento (false = perfil de volumen anterior)
  AUTO_RACE:true,           // la Carrera corre en segundo plano aunque estés en otra pestaña (necesario para el registro)
  LOG_TOP:3,                // registra los tokens que entran al top N
  GATILLO_MAX_POS:10,       // el gatillo se evalúa en los primeros N del ranking
  RIESGO_MARGEN_MAX:25      // % máximo de margen que querés perder si salta el stop (limita el apalancamiento sugerido)
};

// ── funciones copiadas de index.html ──
function fmtP(p){
  if(p===null||p===undefined||isNaN(p)) return '—';
  if(p>=1000) return p.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  if(p>=1) return p.toFixed(4);
  if(p>=0.01) return p.toFixed(5);
  return p.toFixed(6);
}

function cSMA(arr,n){ return arr.slice(-n).reduce((a,b)=>a+b,0)/Math.min(arr.length,n); }

function cRSI(cls,n=14){
  if(cls.length<n+1) return 50;
  let g=0,l=0;
  for(let i=cls.length-n;i<cls.length;i++){ const d=cls[i]-cls[i-1]; if(d>0)g+=d; else l+=Math.abs(d); }
  const ag=g/n,al=l/n; if(al===0) return 100; return 100-(100/(1+ag/al));
}

function cStochRSI(cls,rl=14,sl=14,ks=3,ds=3){
  if(cls.length<rl+sl+ks+ds+5) return{k:50,d:50,kP:50};
  const ra=[]; for(let i=rl;i<cls.length;i++) ra.push(cRSI(cls.slice(0,i+1),rl));
  const sr=[]; for(let i=sl-1;i<ra.length;i++){ const w=ra.slice(i-sl+1,i+1),hi=Math.max(...w),lo=Math.min(...w); sr.push(hi===lo?50:(ra[i]-lo)/(hi-lo)*100); }
  const ka=[]; for(let i=ks-1;i<sr.length;i++) ka.push(cSMA(sr.slice(i-ks+1,i+1),ks));
  if(ka.length<ds) return{k:ka[ka.length-1]||50,d:50,kP:ka[ka.length-2]||50};
  const da=[]; for(let i=ds-1;i<ka.length;i++) da.push(cSMA(ka.slice(i-ds+1,i+1),ds));
  return{k:ka[ka.length-1],kP:ka[ka.length-2]||ka[ka.length-1],d:da[da.length-1]};
}

function cADX(kl,n=14){
  if(kl.length<n*2) return 20;
  const h=kl.map(k=>parseFloat(k[2])),l=kl.map(k=>parseFloat(k[3])),c=kl.map(k=>parseFloat(k[4]));
  const tr=[],pd=[],md=[];
  for(let i=1;i<kl.length;i++){
    tr.push(Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
    const u=h[i]-h[i-1],d=l[i-1]-l[i]; pd.push(u>d&&u>0?u:0); md.push(d>u&&d>0?d:0);
  }
  let a=tr.slice(0,n).reduce((a,b)=>a+b,0),p=pd.slice(0,n).reduce((a,b)=>a+b,0),m=md.slice(0,n).reduce((a,b)=>a+b,0);
  const dx=[];
  for(let i=n;i<tr.length;i++){ a=a-a/n+tr[i]; p=p-p/n+pd[i]; m=m-m/n+md[i]; const pi=a>0?p/a*100:0,mi=a>0?m/a*100:0,den=pi+mi; dx.push(den>0?Math.abs(pi-mi)/den*100:0); }
  return dx.length<n?20:dx.slice(-n).reduce((a,b)=>a+b,0)/n;
}

function velaDelta(k){
  const v=parseFloat(k[5]);
  if(CFG.REAL_DELTA && k[9]!==undefined){ const tb=parseFloat(k[9]); if(!isNaN(tb)&&!isNaN(v)) return 2*tb-v; }
  const o=parseFloat(k[1]),c=parseFloat(k[4]);
  return c>o?v:c<o?-v:0;
}

function calcAgotado(d){
  const stochK=d.stochK||50, change24=d.change24||0;
  const viejo=stochK>=75&&change24>=5;
  if(!CFG.AGOT_ESTRICTO) return viejo;
  const debil=!!d.absorcion||d.cvdDir==='down'||(d.retroceso||0)>=3;
  return stochK>=80&&change24>=10&&debil;
}

function detectAbsorcion(klines){
  if(!klines||klines.length<12) return{absorcion:false,pct:0,count:0};
  const cls=klines.map(k=>parseFloat(k[4]));
  const deltas=klines.map(k=>velaDelta(k));
  const cvdN=deltas.slice(-5).reduce((a,b)=>a+b,0);
  const cvdP=deltas.slice(-10,-5).reduce((a,b)=>a+b,0);
  const prN=cls[cls.length-1],prP=cls[cls.length-6]||cls[0];
  const prSube=prN>prP*1.005, cvdCae=cvdP!==0&&cvdN<cvdP*0.8&&cvdP>0;
  const pct=cvdP!==0?Math.min(100,Math.abs((cvdN-cvdP)/Math.abs(cvdP)*100)):0;
  let count=0;
  for(let i=10;i<Math.min(60,klines.length);i+=5){
    const sl=klines.slice(i,i+10); if(sl.length<10) continue;
    const dd=sl.map(k=>velaDelta(k));
    const c1=dd.slice(0,5).reduce((a,b)=>a+b,0),c2=dd.slice(5).reduce((a,b)=>a+b,0);
    if(c1>0&&c2<c1*0.8) count++;
  }
  return{absorcion:prSube&&cvdCae,pct,count};
}

function liqModelBins(kl,k4v,price,oiV,pMin,pMax,nL){
  const bins=new Array(nL).fill(0), lS=(pMax-pMin)/nL;
  if(!Array.isArray(kl)||!kl.length) return bins;
  const t1=kl[0][0];
  const velas=[...(Array.isArray(k4v)?k4v.filter(k=>k[0]<t1):[]),...kl];
  const n=velas.length, lowAfter=new Array(n), highAfter=new Array(n);
  let lo=Infinity, hi=-Infinity;
  for(let i=n-1;i>=0;i--){ lowAfter[i]=lo; highAfter[i]=hi; lo=Math.min(lo,parseFloat(velas[i][3])); hi=Math.max(hi,parseFloat(velas[i][2])); }
  const TIERS=[[10,.25],[25,.35],[50,.25],[100,.15]], MM=0.005;
  const add=(p,v)=>{ if(p<pMin||p>=pMax) return; const i=Math.min(nL-1,Math.floor((p-pMin)/lS)); bins[i]+=v; };
  let totalNot=0;
  for(let i=0;i<n;i++){
    const k=velas[i], h=parseFloat(k[2]), l=parseFloat(k[3]), c=parseFloat(k[4]), o=parseFloat(k[1]), vol=parseFloat(k[5]);
    const q=(k[7]!==undefined&&!isNaN(parseFloat(k[7])))?parseFloat(k[7]):vol*c;
    if(!(q>0)) continue;
    const typ=(h+l+c)/3;
    let buy;
    if(CFG.REAL_DELTA&&k[9]!==undefined&&vol>0) buy=Math.min(1,Math.max(0,parseFloat(k[9])/vol));
    else buy=c>=o?0.6:0.4;
    totalNot+=q;
    for(const [L,w] of TIERS){
      const ll=typ*(1-1/L+MM), sl=typ*(1+1/L-MM);
      if(ll<price&&lowAfter[i]>ll) add(ll,q*buy*w);
      if(sl>price&&highAfter[i]<sl) add(sl,q*(1-buy)*w);
    }
  }
  if(oiV>0&&totalNot>0){ const f=oiV/totalNot; for(let i=0;i<nL;i++) bins[i]*=f; }
  return bins;
}

async function fetchHM(symbol){
  if(hmCache[symbol]&&Date.now()-hmCache[symbol].ts<60000) return hmCache[symbol].data;
  const pair=symbol+'USDT';
  try{
    const[k1,k4,oi]=await Promise.allSettled([
      fetch('https://fapi.binance.com/fapi/v1/klines?symbol='+pair+'&interval=1h&limit=72').then(r=>r.json()),
      fetch('https://fapi.binance.com/fapi/v1/klines?symbol='+pair+'&interval=4h&limit=30').then(r=>r.json()),
      fetch('https://fapi.binance.com/fapi/v1/openInterest?symbol='+pair).then(r=>r.json())
    ]);
    if(k1.status!=='fulfilled') return null;
    const kl=k1.value, k4v=k4.status==='fulfilled'?k4.value:[];
    const price=parseFloat(kl[kl.length-1][4]);
    const oiV=oi.status==='fulfilled'&&oi.value.openInterest?parseFloat(oi.value.openInterest)*price:0;
    const rP=0.25,pMin=price*(1-rP),pMax=price*(1+rP),nL=24,lS=(pMax-pMin)/nL;
    let lVs=new Array(nL).fill(0);
    if(CFG.HM_LIQ_MODEL){ lVs=liqModelBins(kl,k4v,price,oiV,pMin,pMax,nL); } else {
    [...k4v,...kl].forEach(k=>{
      const h=parseFloat(k[2]),l=parseFloat(k[3]),v=parseFloat(k[5])*parseFloat(k[4]),r=h-l; if(r===0) return;
      for(let i=0;i<nL;i++){
        const ll=pMin+lS*i,lh=pMin+lS*(i+1);
        if(h>=ll&&l<=lh){ const ov=(Math.min(h,lh)-Math.max(l,ll))/r; lVs[i]+=v*ov; if(l>=ll&&l<=lh) lVs[i]+=v*0.3; if(h>=ll&&h<=lh) lVs[i]+=v*0.3; }
      }
    });
    for(let i=0;i<nL;i++){ const lp=pMin+lS*i+lS/2; lVs[i]+=oiV*Math.exp(-Math.abs(lp-price)/price*6)*0.15; }
    }
    const mx=Math.max(...lVs,1);
    const levels=lVs.map((vol,i)=>{ const lp=pMin+lS*i+lS/2; return{price:lp,vol,n:vol/mx,side:lp>price?'short':'long',d:(lp-price)/price*100}; });
    const sLvl=[...levels].filter(l=>l.side==='short').sort((a,b)=>b.vol-a.vol);
    const lLvl=[...levels].filter(l=>l.side==='long').sort((a,b)=>b.vol-a.vol);
    const data={price,levels,pMin,pMax,ws:sLvl[0]||null,wl:lLvl[0]||null};
    hmCache[symbol]={ts:Date.now(),data}; return data;
  }catch(e){ return null; }
}

function calcCeluNivel(d){
  if(!d||d.error) return{nivelNum:1,confianza:0,estado:['SIN DATOS'],tipo:'N/A',modo:'SHORT',adxTag:'—',fundingTag:'—',whaleTag:'—',adxPct:0,fundingPct:0,whalePct:0,absorcion:false,agotado:false};
  const funding=d.funding!==null?d.funding:0;
  const adx=d.adxN||d.adx||20, vRatio=d.vRatio||1;   // ADX 4h (mismo en Carrera y widget)
  const absorcion=d.absorcion||false, stochK=d.stochK||50;
  const change24=d.change24||0, cvdDir=d.cvdDir||'flat';
  const whale=d.whale||'neutral', wBR=d.wBR||false;
  const signosLong=(funding<=0.001&&change24<3&&(cvdDir==='up'||absorcion||whale==='buy'||wBR||stochK<50));
  const signosShort=(funding>0.001||(change24>=5&&stochK>=70));
  const modo=signosLong&&!signosShort?'LONG':'SHORT';
  const agotado=calcAgotado(d);
  let fundingTag,fundingPct;
  if(modo==='SHORT'){
    if(funding>0.05){fundingTag='EUFORIA EXTREMA';fundingPct=100;}
    else if(funding>0.01){fundingTag='RETAIL ATRAPADO ARRIBA';fundingPct=65;}
    else if(funding>0.001){fundingTag='NEUTRAL + RETAIL ARRIBA';fundingPct=40;}
    else{fundingTag='NEGATIVO / NORMAL';fundingPct=15;}
  }else{
    if(funding<-0.01){fundingTag='SHORTS PAGANDO · SPRING';fundingPct=100;}
    else if(funding<0){fundingTag='FUNDING NEGATIVO · BUENO';fundingPct=70;}
    else if(funding<=0.003){fundingTag='NEUTRAL · SIN PRESIÓN';fundingPct=45;}
    else{fundingTag='LEVE RETAIL ARRIBA';fundingPct=20;}
  }
  let adxTag,adxPct;
  if(modo==='SHORT'){
    if(adx>=50){adxTag='CLÍMAX ABSOLUTO';adxPct=100;}
    else if(adx>=30){adxTag='FUERTE Y MADURA';adxPct=65;}
    else{adxTag='TENDENCIA DESARROLLO';adxPct=Math.min(60,Math.max(15,adx/30*60));}
  }else{
    if(adx<=15){adxTag='COMPRESIÓN MÁXIMA';adxPct=100;}
    else if(adx<=25){adxTag='ACUMULACIÓN SILENCIOSA';adxPct=70;}
    else if(adx<=35){adxTag='INICIO MOVIMIENTO';adxPct=40;}
    else{adxTag='YA EN MOVIMIENTO';adxPct=20;}
  }
  let whaleTag,whalePct;
  if(modo==='SHORT'){
    if(vRatio>=3){whaleTag='INYECCIÓN MASIVA';whalePct=100;}
    else if(vRatio>=1.5){whaleTag='INSTITUCIONAL';whalePct=Math.min(90,(vRatio-1.5)/(3-1.5)*60+40);}
    else{whaleTag='APAGADO';whalePct=Math.min(30,vRatio/1.5*30);}
  }else{
    if(whale==='buy'||wBR){whaleTag='ABSORCIÓN INSTITUCIONAL';whalePct=100;}
    else if(cvdDir==='up'&&vRatio<=0.4){whaleTag='ACUMULANDO SILENCIOSO';whalePct=80;}
    else if(cvdDir==='up'){whaleTag='CVD ALCISTA';whalePct=55;}
    else if(vRatio<=0.3){whaleTag='VOLUMEN SECO · SPRING';whalePct=45;}
    else{whaleTag='NEUTRO';whalePct=15;}
  }
  let nivelNum,confianza,tipo,estado=[];
  if(modo==='SHORT'){
    // v4.1: flags ACUMULATIVOS (vFn2 incluye vFn3, vAn2 incluye vAn3, vWn2 incluye vWn3).
    // Antes eran bandas excluyentes y un pump más extremo (ADX>=50 o vol>=3x) caía a N1 "señal débil".
    const vFn3=funding>0.05, vFn2=funding>0.001;
    const vAn3=adx>=50, vAn2=adx>=30, vAn1=adx>=18&&adx<30;
    const vWn3=vRatio>=3.0, vWn2=vRatio>=1.5;
    const vAbs=absorcion;
    if(vFn3&&vAn3&&vWn3&&vAbs){nivelNum=3;confianza=90;tipo='SHORT PREMIUM';estado=['[ESTADO: CLÍMAX ABSOLUTO · N3 CONFIRMADO]','FUNDING EUFORIA + ADX CLÍMAX + VOL MASIVO','ABSORCIÓN CVD CONFIRMADA · BALLENA DISTRIBUYENDO','ALTA PROBABILIDAD DE REVERSIÓN VIOLENTA'];}
    else if(vFn3&&vAn3&&(vWn3||vAbs)){nivelNum=3;confianza=80;tipo='SHORT PREMIUM';estado=['[ESTADO: CLÍMAX ABSOLUTO · FALTA 1 VARIABLE]','FUNDING EUFORIA + ADX CLÍMAX CONFIRMADOS',vAbs?'ABSORCIÓN CVD · BUSCAR VOL 3x+':'VOL MASIVO · BUSCAR ABSORCIÓN CVD','ALTA PROBABILIDAD REVERSIÓN'];}
    else if(vFn2&&vAn2&&vWn2){nivelNum=2;confianza=65;tipo='TRADE ESTÁNDAR';estado=['[ESTADO: TRADE MADURO · N2 CONFIRMADO]','FUNDING RETAIL + ADX FUERTE + VOL INSTITUCIONAL',agotado?'⚠ AGOTAMIENTO SC4/SC5 CONFIRMADO · BUEN R:R':'MONITOREAR AGOTAMIENTO SC4/SC5','BUSCAR REVERSIÓN AL POC TP'];}
    else if(vFn3&&(vAn2||vAn3)&&!vWn2){nivelNum=2;confianza=55;tipo='TRADE ESTÁNDAR';estado=['[ESTADO: FUNDING EXTREMO · VOL SIN CONFIRMAR]','FUNDING EUFORIA PERO VOL WHALE < 1.5x','ESPERAR VOLUMEN INSTITUCIONAL (1.5-3x)','SIN VOL · RIESGO DE SQUEEZE FALSO'];}
    else if(vFn2&&vAn2&&!vWn2){nivelNum=2;confianza=50;tipo='TRADE ESTÁNDAR';estado=['[ESTADO: SEÑAL MEDIA · FALTA VOLUMEN]','FUNDING Y ADX CONFIRMAN · WHALE SIN CONFIRMAR','NECESARIO VOL 1.5x+ PARA CONFIRMAR N2','MONITOREAR FUNDING Y ADX'];}
    else{nivelNum=1;confianza=30;tipo='SEÑAL DÉBIL';const fF=!vFn2&&!vFn3,fA=!vAn1&&!vAn2&&!vAn3;estado=['[ESTADO: SEÑAL DÉBIL · N1]',fF?'SIN EUFORIA CONFIRMADA · FUNDING < 0.001%':'FUNDING OK',fA?'ADX EN DESARROLLO · ESPERAR > 30':'ADX OK',!vWn2&&!vWn3?'SIN VOL INSTITUCIONAL · ESPERAR 1.5x+':'ESPERAR ABSORCIÓN CVD'];}
  }else{
    const cvdAlcista=cvdDir==='up', whaleCompra=whale==='buy'||wBR;
    const vFok=funding<=0.001, vAok=adx<=25, vAmed=adx>25&&adx<=35;
    if(absorcion&&funding<=0&&adx<=25&&whaleCompra){nivelNum=3;confianza=90;tipo='LONG PREMIUM';estado=['[ESTADO: SPRING INSTITUCIONAL · N3 CONFIRMADO]','ABSORCIÓN CVD + FUNDING NEGATIVO + ADX COMPRESIÓN','BALLENA COMPRANDO · SHORTS FINANCIANDO REBOTE','ALTA PROBABILIDAD PUMP VIOLENTO'];}
    else if(absorcion&&funding<=0.001&&(cvdAlcista||stochK<30)&&adx<=30){nivelNum=3;confianza=85;tipo='LONG PREMIUM';estado=['[ESTADO: ACUMULACIÓN INSTITUCIONAL · N3]','ABSORCIÓN CVD + FUNDING NEUTRAL/NEGATIVO','ADX BAJO · COMPRESIÓN MÁXIMA DETECTADA','CONFIRMAR WHALE BUY PARA 90%'];}
    else if(funding<-0.005&&cvdAlcista&&adx<=35){nivelNum=3;confianza=80;tipo='LONG PREMIUM';estado=['[ESTADO: SPRING EN DESARROLLO · N3]','SHORTS PAGANDO CARO · PRESIÓN AL ALZA','CVD ALCISTA · ACUMULACIÓN ACTIVA','BUSCAR ABSORCIÓN CVD PARA CONFIRMAR'];}
    else if(vFok&&vAok&&(cvdAlcista||stochK<30||whaleCompra)){nivelNum=2;confianza=65;tipo='LONG ESTÁNDAR';estado=['[ESTADO: ACUMULACIÓN EN DESARROLLO · N2]','FUNDING NEUTRAL · SIN PRESIÓN VENDEDORA','ADX BAJO · PRECIO EN COMPRESIÓN',stochK<30?'✅ STOCH RSI OVERSOLD · REBOTE PROBABLE':'CONFIRMAR CVD O WHALE BUY'];}
    else if(vFok&&vAmed&&(cvdAlcista||stochK<30)){nivelNum=2;confianza=55;tipo='LONG ESTÁNDAR';estado=['[ESTADO: SEÑAL MEDIA · N2]','FUNDING OK · ADX INICIANDO MOVIMIENTO','MONITOREAR CVD Y WHALE','ESPERAR CONFIRMACIÓN ANTES DE ENTRAR'];}
    else{nivelNum=1;confianza=30;tipo='LONG DÉBIL';estado=['[ESTADO: SEÑAL LONG DÉBIL · N1]','SIN CATALIZADORES CONFIRMADOS',funding>0.003?'FUNDING ALTO · RIESGO PARA LONG':'FUNDING OK PERO ADX O CVD SIN CONFIRMAR','ESPERAR SETUP COMPLETO'];}
  }
  return{nivelNum,confianza,estado,tipo,modo,adxTag,fundingTag,whaleTag,adxPct,fundingPct,whalePct,absorcion,agotado};
}

function calcCeluNivelFromRace(tk,ex){
  if(!ex) return{nivelNum:1,confianza:30,tipo:'N/A',modo:'SHORT'};
  const d={funding:ex.funding,adx:ex.adxReal||25,adxN:ex.adxReal||25,vRatio:ex.vR||1,absorcion:ex.absorcion||false,retroceso:ex.retroceso||0,hh24:ex.hh24||0,price:tk.price,stochK:ex.stochK||50,stochKP:ex.stochKP||50,change24:tk.change24,cvdDir:ex.cvdDirReal||'flat',whale:ex.whaleBuyReal?'buy':'neutral',wBR:ex.whaleBuyReal||false,climax:ex.climax||false,shortLiqs:ex.shortLiqs||0};
  return calcCeluNivel(d);
}

async function fetchAgotData(symbol){
  if(raCache[symbol]&&Date.now()-raCache[symbol].ts<60000) return raCache[symbol];
  const pair=symbol+'USDT';
  try{
    const[k4,fr,liq]=await Promise.allSettled([
      fetch('https://fapi.binance.com/fapi/v1/klines?symbol='+pair+'&interval=4h&limit=55').then(r=>r.json()),
      fetch('https://fapi.binance.com/fapi/v1/fundingRate?symbol='+pair+'&limit=1').then(r=>r.json()),
      fetchLiqs(symbol)
    ]);
    const kl=k4.status==='fulfilled'?k4.value:null;
    let vR=1,sk=50,skP=50,sd=50,adxReal=25,whaleBuyReal=false,cvdDirReal='flat',climax=false,shortLiqs=0,absorcionR=false,hh24=0,retroceso=0;
    if(kl&&kl.length>=20){
      const vols=kl.map(k=>parseFloat(k[5]));
      const av=vols.slice(-21,-1).reduce((a,b)=>a+b,0)/20;
      vR=av>0?vols[vols.length-1]/av:1;
      const cls=kl.map(k=>parseFloat(k[4]));
      const st=cStochRSI(cls,14,14,3,3); sk=st.k; skP=st.kP||st.k; sd=st.d;
      adxReal=cADX(kl,14);
      absorcionR=detectAbsorcion(kl).absorcion;
      hh24=Math.max(...kl.slice(-6).map(k=>parseFloat(k[2])));
      retroceso=hh24>0?Math.max(0,(hh24-cls[cls.length-1])/hh24*100):0;
      const deltas=kl.map(k=>velaDelta(k));
      const cvd20=deltas.slice(-20).reduce((a,b)=>a+b,0);
      const cvdPv=deltas.slice(-21,-1).reduce((a,b)=>a+b,0);
      const cvdSm=deltas.slice(-25).reduce((a,b)=>a+b,0)/5;
      const cvdU=cvd20>cvdPv&&cvd20>cvdSm, cvdD=cvd20<cvdPv&&cvd20<cvdSm;
      cvdDirReal=cvdU?'up':cvdD?'down':'flat';
      for(let i=Math.max(0,kl.length-4);i<kl.length;i++){
        const k=kl[i],o=parseFloat(k[1]),h=parseFloat(k[2]),c=parseFloat(k[4]),v=parseFloat(k[5]);
        const rat=av>0?v/av:1,cpo=Math.abs(c-o)+1e-9;
        const mS=h-Math.max(o,c),aV=mS>cpo*1.5&&rat>=2&&c>o;
        if(rat>=2&&c>o&&cvdU&&!aV) whaleBuyReal=true;
      }
    }
    const funding=fr.status==='fulfilled'&&fr.value[0]?parseFloat(fr.value[0].fundingRate)*100:null;
    const lv=liq.status==='fulfilled'?liq.value:{sL:0,lL:0,climax:false};
    climax=lv.climax; shortLiqs=lv.sL;
    const res={vR,funding,stochK:sk,stochKP:skP,stochD:sd,climax,shortLiqs,adxReal,whaleBuyReal,cvdDirReal,absorcion:absorcionR,hh24,retroceso,ts:Date.now()};
    raCache[symbol]=res; return res;
  }catch(e){ return{vR:1,funding:null,stochK:50,climax:false,shortLiqs:0,adxReal:25,whaleBuyReal:false,cvdDirReal:'flat',absorcion:false,hh24:0,retroceso:0,ts:Date.now()}; }
}

async function mapLimit(items,limit,fn){
  const out=new Array(items.length); let idx=0;
  async function w(){ while(idx<items.length){ const my=idx++; try{ out[my]=await fn(items[my],my); }catch(e){ out[my]=null; } await new Promise(r=>setTimeout(r,40)); } }
  await Promise.all(Array.from({length:Math.min(limit,items.length)},w));
  return out;
}

function nivelViejoShort(funding,adx,vRatio,abs){
  const f=funding||0;
  const vFn3=f>0.05, vFn2=f>0.001&&f<=0.05, vAn3=adx>=50, vAn2=adx>=30&&adx<50, vWn3=vRatio>=3, vWn2=vRatio>=1.5&&vRatio<3;
  if(vFn3&&vAn3&&(vWn3||abs)) return 3;
  if((vFn2&&vAn2&&vWn2)||(vFn3&&(vAn2||vAn3)&&!vWn2)||(vFn2&&vAn2&&!vWn2)) return 2;
  return 1;
}

function agotadoViejoRace(tk,ex){
  if(!ex) return false;
  let sc=0;
  if(ex.stochK>=90) sc+=3; else if(ex.stochK>=75) sc+=1;
  if(tk.change24>=20) sc+=2; else if(tk.change24>=10) sc+=1;
  if(ex.vR>=4) sc+=2; else if(ex.vR>=2.5) sc+=1;
  if(ex.funding!==null&&ex.funding>0.05) sc+=2; else if(ex.funding!==null&&ex.funding>0.02) sc+=1;
  return sc>=4;
}

function evalGatillo(tk,ex,nv){
  if(!ex||!nv||nv.modo!=='SHORT'||nv.nivelNum<2) return null;
  if(ex.climax) return null;
  const giro=!!ex.absorcion||ex.cvdDirReal==='down';
  const agot=calcAgotado({stochK:ex.stochK,change24:tk.change24,absorcion:ex.absorcion,cvdDir:ex.cvdDirReal,retroceso:ex.retroceso});
  if(!(giro&&agot)) return null;
  const hh=ex.hh24;
  if(!hh||hh<=tk.price) return null;
  const stop=hh*1.01, riesgo=(stop-tk.price)/tk.price*100;
  const nivLev=nv.nivelNum===3?25:15;
  const lev=Math.max(1,Math.min(nivLev,Math.floor(CFG.RIESGO_MARGEN_MAX/riesgo)));
  const tp=tk.price-(stop-tk.price)*1.5;
  return{stop,riesgo,lev,tp,debil:(nv.confianza||0)<65};   // confianza<65 = N2 sin volumen institucional: se registra, pero sin badge ni aviso
}

async function hmResumen(sym){
  try{
    const h=await fetchHM(sym); if(!h) return {};
    let s=0,l=0; h.levels.forEach(x=>{ if(x.side==='short') s+=x.vol; else l+=x.vol; });
    const t=(s+l)||1;
    return{hmPctShort:Math.round(s/t*100),wsP:h.ws?h.ws.price:'',wsV:h.ws?Math.round(h.ws.vol):'',wlP:h.wl?h.wl.price:'',wlV:h.wl?Math.round(h.wl.vol):''};
  }catch(e){ return {}; }
}

async function registrarEvento(evento,tk,ex,nv,pos,g,llegada){
  const hm=await hmResumen(tk.symbol);
  top1Log.unshift({
    id:Date.now()+'-'+tk.symbol, fuente:'web', ts:Date.now(), fecha:new Date().toLocaleString('es-AR'), sym:tk.symbol, evento, pos, llegada:!!llegada,
    price:tk.price, ch24:+tk.change24.toFixed(2), funding:ex.funding, adx4h:+(ex.adxReal||0).toFixed(1), vR:+(ex.vR||0).toFixed(2), stochK:+(ex.stochK||0).toFixed(1),
    cvdDir:ex.cvdDirReal, abs:!!ex.absorcion, climax:!!ex.climax, liqShort5m:Math.round(ex.shortLiqs||0), retro:+(ex.retroceso||0).toFixed(2), hh24:ex.hh24||'',
    nivel:nv.nivelNum, conf:nv.confianza, nivelV1:nivelViejoShort(ex.funding,ex.adxReal||25,ex.vR||1,false),
    agotV1:agotadoViejoRace(tk,ex),
    agotV2:calcAgotado({stochK:ex.stochK,change24:tk.change24,absorcion:ex.absorcion,cvdDir:ex.cvdDirReal,retroceso:ex.retroceso}),
    gatillo:!!g, stopGat:g?g.stop:'', tpGat:g?g.tp:'', levGat:g?g.lev:'',
    hmPctShort:hm.hmPctShort??'', wsP:hm.wsP??'', wsV:hm.wsV??'', wlP:hm.wlP??'', wlV:hm.wlV??'',
    closed:false, evalTs:0
  });
}

function logReciente(sym,evento,horas){ const lim=Date.now()-horas*3600000; return top1Log.some(e=>e.sym===sym&&e.evento===evento&&e.ts>lim); }

async function logRaceEvents(data,em){
  if(!data||!data.length||!em) return;
  const top=data.slice(0,CFG.GATILLO_MAX_POS);
  let nuevo=false;
  for(let i=0;i<top.length;i++){
    const tk=top[i], pos=i+1, ex=em[tk.symbol];
    if(!ex||tk.change24<=0) continue;
    const prev=logPrevPos[tk.symbol];
    const nv=calcCeluNivelFromRace(tk,ex);
    let evento=null;
    if(pos===1&&!logReciente(tk.symbol,'top1',24)) evento='top1';
    else if(pos>=2&&pos<=CFG.LOG_TOP&&!logReciente(tk.symbol,'top1',24)&&!logReciente(tk.symbol,'top3',24)) evento='top3';
    if(evento){
      // llegada=true → lo vimos entrar al top desde afuera (precio de entrada fiel). false → ya estaba arriba al abrir la página.
      const llegada=prev!==undefined&&prev>(evento==='top1'?1:CFG.LOG_TOP);
      await registrarEvento(evento,tk,ex,nv,pos,null,llegada); nuevo=true;
    }
    const g=evalGatillo(tk,ex,nv);
    if(g){
      const tipoG=g.debil?'gatillo_debil':'gatillo';
      if(!logReciente(tk.symbol,tipoG,12)){
        await registrarEvento(tipoG,tk,ex,nv,pos,g,true); nuevo=true;
        if(!g.debil) avisarGatillo(tk,nv,pos,g);
      }
    }
  }
  const np={}; data.forEach((t,i)=>{ np[t.symbol]=i+1; }); logPrevPos=np;
  if(nuevo) saveTop1Log();
}

async function evaluarLog(){
  if(evalLogRunning) return; evalLogRunning=true;
  try{
    let cambios=false; const ahora=Date.now();
    for(const e of top1Log){
      if(e.closed||ahora-(e.evalTs||0)<5*60000) continue;
      e.evalTs=ahora;
      let kl;
      try{
        const r=await fetch('https://fapi.binance.com/fapi/v1/klines?symbol='+e.sym+'USDT&interval=5m&startTime='+e.ts+'&limit=600');
        if(!r.ok) continue; kl=await r.json();
      }catch(err){ continue; }
      if(!Array.isArray(kl)||!kl.length) continue;
      const p0=e.price; let maxH=-Infinity,maxT=e.ts,minL=Infinity,minT=e.ts;
      let up10=null,up20=null,dn10=null,dn20=null,simF=null,simG=null;
      const stopG=e.stopGat||null, tpG=e.tpGat||null;
      for(const k of kl){
        const t=k[0], h=parseFloat(k[2]), l=parseFloat(k[3]), hrs=Math.max(0,(t-e.ts)/3600000);
        if(h>maxH){ maxH=h; maxT=t; } if(l<minL){ minL=l; minT=t; }
        if(up10===null&&h>=p0*1.10) up10=hrs;
        if(up20===null&&h>=p0*1.20) up20=hrs;
        if(dn10===null&&l<=p0*0.90) dn10=hrs;
        if(dn20===null&&l<=p0*0.80) dn20=hrs;
        // simulación de short (si en una misma vela toca ambos, se cuenta SL: criterio conservador)
        if(simF===null){ if(h>=p0*1.10) simF='SL'; else if(l<=p0*0.90) simF='TP'; }
        if(stopG&&simG===null){ if(h>=stopG) simG='SL'; else if(l<=tpG) simG='TP'; }
      }
      for(const [hz,key] of [[1,'p1h'],[4,'p4h'],[12,'p12h'],[24,'p24h']]){
        const target=e.ts+hz*3600000; if(target>ahora) continue;
        let px=null; for(const k of kl){ if(k[0]<=target) px=parseFloat(k[4]); else break; }
        if(px!==null) e[key]=+((px-p0)/p0*100).toFixed(2);
      }
      e.maxUp=+((maxH-p0)/p0*100).toFixed(2); e.maxUpH=+((maxT-e.ts)/3600000).toFixed(2);
      e.maxDn=+((minL-p0)/p0*100).toFixed(2); e.maxDnH=+((minT-e.ts)/3600000).toFixed(2);
      e.up10H=up10===null?'':+up10.toFixed(2); e.up20H=up20===null?'':+up20.toFixed(2);
      e.dn10H=dn10===null?'':+dn10.toFixed(2); e.dn20H=dn20===null?'':+dn20.toFixed(2);
      const cerrado=ahora-e.ts>=48*3600000;
      e.simFijo=simF||(cerrado?'EXPIRADO':'ABIERTO');
      e.simGat=stopG?(simG||(cerrado?'EXPIRADO':'ABIERTO')):'';
      if(cerrado) e.closed=true;
      cambios=true;
      await new Promise(r=>setTimeout(r,200));
    }
    if(cambios) saveTop1Log();
  }finally{ evalLogRunning=false; }
}

// ══════════════════════════════════════════════════
// RUNNER
// ══════════════════════════════════════════════════
async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf-8')); } catch (e) { return fallback; }
}
async function sendWhatsApp(msg) {
  const phone = process.env.WA_PHONE, key = process.env.WA_APIKEY;
  if (!phone || !key) return;
  try {
    await fetch('https://api.callmebot.com/whatsapp.php?phone=' + encodeURIComponent(phone) + '&text=' + encodeURIComponent(msg) + '&apikey=' + encodeURIComponent(key));
  } catch (e) { console.warn('WhatsApp falló (no afecta al log):', e.message); }
}

async function main() {
  const t0 = Date.now();
  const prevFile = await readJson(LOG_FILE, { entries: [] });
  top1Log = Array.isArray(prevFile.entries) ? prevFile.entries : [];
  const prevJsonStr = JSON.stringify(top1Log);
  const state = await readJson(STATE_FILE, { updated: 0, prevPos: {} });

  // 1) ranking
  const r = await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr');
  if (!r.ok) {
    console.error('Binance respondió HTTP ' + r.status + (r.status === 451 || r.status === 403
      ? ' → Binance Futures está bloqueando las IPs de GitHub Actions (EE. UU.). El script funciona, pero hay que correrlo desde otro lado (VM gratis en otra región o tu casa).'
      : ''));
    process.exit(1);
  }
  const all = await r.json();
  const data = all.filter((t) => t.symbol.endsWith('USDT') && !t.symbol.includes('_'))
    .map((t) => ({ symbol: t.symbol.replace('USDT', ''), price: parseFloat(t.lastPrice), change24: parseFloat(t.priceChangePercent), volume: parseFloat(t.quoteVolume) }))
    .sort((a, b) => b.change24 - a.change24);
  console.log('Pares: ' + data.length + ' · top 1: ' + data[0].symbol + ' +' + data[0].change24.toFixed(1) + '%');

  // 2) datos extra solo del top (la página lo hace con 100 símbolos; acá alcanza con los que se evalúan)
  const top = data.slice(0, CFG.GATILLO_MAX_POS + 2);
  const exR = await mapLimit(top, 6, (t) => fetchAgotData(t.symbol));
  const em = {}; top.forEach((t, i) => { em[t.symbol] = exR[i] || null; });

  // 3) posiciones previas → "llegada" real (solo si la corrida anterior es reciente)
  const fresco = state.updated && (Date.now() - state.updated) < 60 * 60 * 1000 && Object.keys(state.prevPos || {}).length > 0;
  logPrevPos = {};
  if (fresco) data.forEach((t) => { logPrevPos[t.symbol] = state.prevPos[t.symbol] ?? 999; });

  const idsAntes = new Set(top1Log.map((e) => e.id));
  await logRaceEvents(data, em);
  const recien = top1Log.filter((e) => !idsAntes.has(e.id));
  recien.forEach((e) => { e.fuente = 'actions'; });
  console.log('Eventos nuevos: ' + recien.length + (recien.length ? ' → ' + recien.map((e) => e.sym + ':' + e.evento).join(', ') : ''));

  for (const t of data.slice(0, 3)) { const ex = em[t.symbol]; if (ex) console.log('  #' + (data.indexOf(t) + 1) + ' ' + t.symbol + ' +' + t.change24.toFixed(1) + '% · stochK ' + Math.round(ex.stochK) + ' · ADX4h ' + Math.round(ex.adxReal) + ' · vol ' + ex.vR.toFixed(1) + 'x · funding ' + (ex.funding === null ? '—' : ex.funding.toFixed(4)) + '% · CVD ' + ex.cvdDirReal + (ex.absorcion ? ' · absorción' : '') + ' · retroceso ' + ex.retroceso.toFixed(1) + '%'); }

  // 4) aviso por WhatsApp de cada gatillo confirmado (confianza >= 65)
  for (const e of recien.filter((x) => x.evento === 'gatillo')) {
    await sendWhatsApp('🎯 GATILLO SHORT: ' + e.sym + '\nPrecio: ' + e.price + '\n#' + e.pos + ' +' + e.ch24 + '% · N' + e.nivel +
      ' · SL ' + e.stopGat + ' · TP ' + e.tpGat + ' · lev ' + e.levGat + 'x');
  }

  // 5) resultados de eventos abiertos: una vez por hora (o manual) para no llenar el repo de commits
  const evaluar = new Date().getUTCMinutes() < 20 || process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' || process.env.FORCE_EVAL === '1';
  if (evaluar) { await evaluarLog(); console.log('Evaluación de eventos abiertos: hecha.'); }
  else console.log('Evaluación de eventos abiertos: se hace 1 vez por hora.');

  // 6) guardar
  if (top1Log.length > MAX_ENTRIES) top1Log = top1Log.slice(0, MAX_ENTRIES);
  const changed = JSON.stringify(top1Log) !== prevJsonStr;
  if (changed) {
    await mkdir(dirname(LOG_FILE), { recursive: true });
    await writeFile(LOG_FILE, JSON.stringify({ version: 1, actualizado: new Date().toISOString(), entries: top1Log }, null, 1));
    console.log('log_top1.json actualizado (' + top1Log.length + ' eventos, ' + top1Log.filter((e) => e.closed).length + ' cerrados).');
  } else console.log('Sin cambios en el log.');
  const np = {}; data.slice(0, 40).forEach((t, i) => { np[t.symbol] = i + 1; });
  await mkdir(dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify({ updated: Date.now(), prevPos: np }));
  console.log('Listo en ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
}

main().catch((e) => { console.error('log-top1.mjs falló:', e); process.exit(1); });
