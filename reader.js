'use strict';
const $=s=>document.querySelector(s),dialog=$('dialog');
const paths={mark:'M6 3h12v18l-6-4-6 4Z',book:'M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20',download:'M12 3V15M7 10l5 5 5-5M4 15v5h16v-5',search:'M17 10a7 7 0 1 0 -14 0a7 7 0 1 0 14 0M15 15l6 6',shuffle:'M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3q2 0 4-3M14 9q2-3 4-3h3m-3-3 3 3-3 3',down:'M6 9L12 15 18 9',arrow:'M5 19L19 5M6 5h13v13',close:'M5 5L19 19M5 19L19 5',next:'M4 12H20M13 5L20 12 13 19'};
const icon=n=>'<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[n]+'"/></svg>';
document.querySelectorAll('[data-i]').forEach(e=>e.outerHTML=icon(e.dataset.i));
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function show(label,body,actions='',small=false){
dialog.className=small?'small':'';
dialog.innerHTML='<div class="controls"><div class="micro">'+label+'</div>'+actions+'<button class="close" title="Close" aria-label="Close">'+icon('close')+'</button></div>'+body;
$('.close').onclick=()=>dialog.close();
if(!dialog.open)dialog.showModal();dialog.scrollTop=0;$('.close').focus({preventScroll:true});
}
dialog.onclick=e=>{if(e.target===dialog){let b=dialog.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dialog.close()}};
const block=(h,p,c='')=>'<div class="block '+c+'"><h4>'+h+'</h4><p>'+esc(p)+'</p></div>';

const data=JSON.parse($('#data').textContent),rows=data.records,M=JSON.parse($('#meta').textContent);
const fmt=n=>n.toLocaleString('en-US'),limit=24,grid=$('.grid');
const modes={obs:'observation',extract:'excerpt',refs:'reference',saved:'saved item'};
const views={obs:'Observations',extract:'Abstract excerpts',refs:'Source index',saved:'Saved items'};
const wordForms={clue:'Comparison phrase',phrase:'Specific term',context:'Broader match',other:'Other lead'};
const saved=new Map(),obsMap=new Map(rows.map(r=>[r.id,r]));
// Keep literal article, archive and passage addresses tied to their displayed citation.
const editedLinks=new Map();
for(const r of rows)for(const link of [r.source.url,r.source.archiveURL,r.source.jumpURL]){
  if(!link)continue;
  for(const value of new Set([link,new URL(link).href])){
    if(!editedLinks.has(value))editedLinks.set(value,new Set());
    editedLinks.get(value).add(r.id);
  }
}
let extracts=null,excerptPromise,excerptMap,localIndexes=new WeakMap(),stateTag=0;
let mode='obs',prior='obs',queryTimer,current={n:0,start:0,rows:[],q:null},localHits=rows,active=null,searching=false,lastLucky='',memberNav=0;
let rpc=0,engine,workerEndpoint,exportJob=0,restoreJob=0;
const pending=new Map(),incoming=new Set();
const narrow=matchMedia('(max-width:730px)');
const keysFor=r=>(r.source.identifiers||[]).map(v=>v.key);
const keyLabel=k=>k.startsWith('MED')?'PMID '+k.slice(3):k.startsWith('OAW')?'OpenAlex '+k.slice(2):k.startsWith('AX')?'arXiv '+k.slice(2):k.startsWith('WPT')?k.slice(3):k;
const idsFor=r=>[r.source.key,...keysFor(r),r.source.pmid?'MED'+r.source.pmid:'',r.source.doi?'doi:'+r.source.doi.toLowerCase():''].filter(Boolean);
const connections=new Map();
const byPattern=new Map(data.patternNames.map(k=>[k,rows.filter(r=>r.patterns.includes(k))]));
for(const r of rows)for(const id of idsFor(r))if(!connections.has(id))connections.set(id,r);
const linked=r=>idsFor(r).map(k=>connections.get(k)).find(x=>x&&x.id!==r.id);
const readable=v=>String(v??'').replaceAll(' | ',' · ');
const escText=v=>esc(readable(v));
const srclink=(url,label,css='source',hint='')=>{
  if(!/^https?:\/\/[^ ]+$/i.test(url||''))return '<span class="'+css+'">'+escText(label)+'</span>';
  return '<a class="'+css+'" target="_blank" href="'+esc(url)+'" rel="noopener noreferrer"'+(hint?' title="'+esc(hint)+'"':'')+'>'+escText(label)+icon('arrow')+'</a>';
};
async function enqueue(name) {
  if(!Object.hasOwn(M.hashes,name)||!/^[a-z][a-z0-9]+$/.test(name)||incoming.has(name))return;
  incoming.add(name);
  let buffer;
  try {
    const response=await fetch('./Sources/'+name+'.bin',{credentials:'omit'});
    if(!response.ok)throw Error('Missing index file');
    buffer=await response.arrayBuffer();
  } catch {
    engine({loaded:name,error:'This index file did not load. Check the connection and retry.'});
    return;
  } finally {
    incoming.delete(name);
  }
  engine({loaded:name,buffer},[buffer]);
}
function receive(m){
  if(m.load){enqueue(m.load);return}
  const request=pending.get(m.id);if(!request)return;
  if('progress'in m){request.progress?.(m.progress,m.total);return}
  pending.delete(m.id);
  if(m.error)request.reject(Error(m.error));else request.resolve(m);
}
function getEngine(){
  if(engine)return;
  const code=$('#core').textContent+'\n'+$('#engine').textContent+'\nconst dispatch=createEngine((m,transfer)=>self.postMessage(m,transfer||[]));self.onmessage=e=>dispatch(e.data);';
  try{
    workerEndpoint=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    const w=new Worker(workerEndpoint);
    w.onmessage=e=>receive(e.data);
    w.onerror=e=>{
      e.preventDefault();w.terminate();URL.revokeObjectURL(workerEndpoint);
      for(const req of pending.values())req.reject(Error('Could not initialize the background index. Select Try again to search it on this page.'));
      pending.clear();
      const dispatch=createEngine(receive);
      engine=(m)=>dispatch(m);engine({hashes:M.hashes,textKeys:(M.repeatedText||[]).flat()});
    };
    engine=(m,transfer=[])=>w.postMessage(m,transfer);
  }catch(e){
    const dispatch=createEngine(receive);engine=m=>dispatch(m);
  }
  engine({hashes:M.hashes,textKeys:(M.repeatedText||[]).flat()});
}
function request(args,progress){
  getEngine();const id=++rpc;
  return new Promise((resolve,reject)=>{
    pending.set(id,{resolve,reject,progress});
    if(args.action==='export')exportJob=id;
    if(args.action==='restore')restoreJob=id;
    engine({id,...args});
  });
}
async function loadExcerpts(){
  if(extracts)return extracts;
  if(!excerptPromise)excerptPromise=(async()=>{
    const response=await fetch('./abstracts-ee804cffc55b.bin',{credentials:'omit'});
    if(!response.ok)throw Error('Unable to load the abstracts. Check your connection and retry.');
    const buffer=await inflateBytes(new Uint8Array(await response.arrayBuffer()));
    const a=JSON.parse(new TextDecoder().decode(buffer));
    if(a.length!==M.automatic)throw Error('Excerpt inventory mismatch.');
    excerptMap=new Map(a.map(r=>[r.id,r]));
    extracts=a;return extracts;
  })().catch(e=>{excerptPromise=null;throw e});
  return excerptPromise;
}
function options(id,items,initial=''){
  const el=$(id);el.replaceChildren();
  for(const [k,label]of items)el.add(new Option(label,k));
  el.value=initial;
}
// Keep the relationship explicit. An observation can describe more than one comparison.
function refreshLinks(q={},pool=rows){
  const fc=new Map(),oc=new Map();
  for(const r of pool){
    const seenF=new Set(),seenO=new Set();
    for(const {condition:f,outcome:o} of r.responseLinks){
      if(!q.outcome||o===q.outcome)seenF.add(f);
      if(!q.factor||f===q.factor)seenO.add(o);
    }
    for(const k of seenF)fc.set(k,(fc.get(k)||0)+1);
    for(const k of seenO)oc.set(k,(oc.get(k)||0)+1);
  }
  for(const [id,label,m] of [['factor','Any condition',fc],['outcome','Any outcome',oc]]){
    if(q[id]&&!m.has(q[id]))m.set(q[id],0);
    options('#'+id,[['',label],...[...m].sort(([a],[b])=>a.localeCompare(b,'en')).map(([v,n])=>[v,v+' ('+fmt(n)+')'])],q[id]||'');
  }
}
// Test values within one measure. A reported zero has no sign.
// The comparison uses the order on the card, which need not be chronological.
const pairTests=[
  ['@rank','Order reverses','Two readings of the same quantity switch places. The higher one in the first condition is lower in the second.'],
  ['@both','Opposite trends','In each result, one measure is higher on the second side and another is lower.'],
  ['@sign','Opposite signs','One reported value is above zero and the other is below.'],
  ['@same','Equal readings','At least one pair has the same reported number on both sides.']
];
function matchesPair(r,m,choice){
  if(!choice||choice==='*'||choice===m.unit)return true;
  if(choice[0]!=='@'||!m.readings.every(v=>v.relation==='reported'))return false;
  const [a,b]=m.readings.map(v=>v.value);
  if(choice==='@rank')return Boolean(m.rankGroup)&&r.measurements.some(n=>
    n!==m&&n.rankGroup===m.rankGroup&&n.unit===m.unit&&n.readings.every(v=>v.relation==='reported')&&
    ((a<n.readings[0].value&&b>n.readings[1].value)||(a>n.readings[0].value&&b<n.readings[1].value)));
  if(choice==='@same')return a===b;
  if(choice==='@sign')return (a<0&&b>0)||(a>0&&b<0);
  return choice==='@both'&&a!==b&&r.measurements.some(({readings:[x,y]})=>
    x.relation==='reported'&&y.relation==='reported'&&(a<b?x.value>y.value:x.value<y.value));
}
function buildTopics(){
  const el=$('#field');
  el.add(new Option('All topics',''));
  for(const [name,values]of Object.entries(M.topics)){
    const grp=document.createElement('optgroup');grp.label=name;
    grp.append(new Option('All '+name.toLowerCase(),'+'+name));
    for(const field of values)grp.append(new Option(field,field));
    el.append(grp);
  }
  const archive=[['','All collections'],...M.providers.map(p=>[p.provider,p.label])];
  options('#provider',archive);
  const unitCounts=new Map();
  const quantified=rows.filter(r=>r.measurements?.length);
  for(const r of quantified)for(const u of new Set(r.measurements.map(m=>m.unit)))unitCounts.set(u,(unitCounts.get(u)||0)+1);
  const sorted=[...unitCounts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'en'));
  options('#unit',[['','All results'],['*','Paired numbers ('+fmt(quantified.length)+')']]);
  const group=(label,list)=>{
    const el=document.createElement('optgroup');el.label=label;
    for(const [code,title,n] of list)if(n)el.append(new Option(title+' ('+fmt(n)+')',code));
    $('#unit').append(el);
  };
  group('Compare readings',pairTests.map(([code,label])=>[code,label,quantified.filter(r=>r.measurements.some(m=>matchesPair(r,m,code))).length]));
  group('Choose a unit',sorted.map(([u,n])=>[u,'Unit · '+u,n]));
  options('#basis',[['','All methods'],...Object.entries(M.resultMethods).filter(([v])=>M.methodCounts[v]).map(([v])=>[v,v+' ('+fmt(M.methodCounts[v])+')'])]);
  options('#office',[['','Any patent office'],...Object.entries(M.offices).sort().map(([id,n])=>[id,id+' · '+fmt(n)])]);
  options('#pattern',[['','All patterns'],['@paired','Read together ('+fmt(rows.filter(r=>r.readWith?.length).length)+')'],...Array.from(byPattern,([name,items])=>[name,name+' ('+fmt(items.length)+')'])]);
}
function setHint(){
  const long={obs:'Search a material, an effect or a reference…',extract:'Search a result, a paper title or a reference…',refs:'Search whole words in titles, comparison phrases, IDs or DOIs…',saved:'Search your saved items…'};
  $('#q').placeholder=narrow.matches?{obs:'Search observations…',extract:'Search excerpts…',refs:'Title words, ID or DOI…',saved:'Search saved items…'}[mode]:{obs:'Material, effect or ID…',extract:'Result, title or ID…',refs:'Title words, ID or DOI…',saved:'Search saved items…'}[mode];
  $('#q').setAttribute('aria-label',views[mode]+' search. '+long[mode]);
}
function configure(){
  for(const m of ['obs','extract','refs'])$('#'+m).setAttribute('aria-pressed',mode===m);
  $('#saved').setAttribute('aria-pressed',mode==='saved');
  const choose={
    obs:[['','All sources'],['Patent','Patents'],['Publication','Publications'],['Preprint','Preprints'],['@files','With supporting files'],['@video','With linked video']],
    extract:[['','All excerpts'],...Object.keys(M.kinds).sort().map(name=>[name,name])],
    refs:[['','All sources'],['patents','All patents'],['papers','All non-patents'],...Object.entries(M.bySource).sort((a,b)=>b[1]-a[1]).map(([id,count])=>[id,M.sources[id]])],
    saved:[['','All saved'],['obs','Observations'],['extract','Excerpts'],['refs','Sources']]
  };
  options('#status',choose[mode]);
  $('#status').setAttribute('aria-label',mode==='extract'?'Excerpt pattern':mode==='saved'?'Saved item type':'Source type');
  options('#order', [['',mode==='saved'?'Last saved':'Catalog order'],['new','Newest first'],['old','Oldest first'],...(mode==='refs'?[]:[['title','Title A–Z'],['topic','Topic A–Z']])]);
  $('#patternBox').hidden=mode!=='obs';$('#pattern').value='';
  $('#matchBox').hidden=mode!=='refs';$('#more').hidden=mode==='saved';
  $('#basisBox').hidden=mode!=='obs';$('#basis').value='';
  $('#unitBox').hidden=mode!=='obs';$('#unit').value='';
  $('#factorBox').hidden=$('#outcomeBox').hidden=mode!=='obs';
  refreshLinks();
  $('#providerSelect').hidden=mode!=='refs';$('#officeSelect').hidden=mode!=='refs'||!Object.keys(M.offices).length;$('#office').value='';
  $('#withinBox').hidden=mode!=='extract';$('#within').checked=false;
  $('#groupBox').hidden=mode!=='refs';$('#group').checked=false;
  $('#match').value='';$('#provider').value='';$('#after').value='';$('#before').value='';
  $('#more').setAttribute('aria-expanded','false');$('#advanced').hidden=true;
  const helper=$('#indexHelp');helper.hidden=mode==='obs';
  helper.innerHTML={
    obs:'',
    extract:'One sentence per abstract. Choose More filters → Topic phrase in the sentence to restrict matches to the quoted text.',
    refs:'Some leads mention a term only in passing. <button id="keyLookup">Check an ID</button> &nbsp;·&nbsp; <button id="jumpCases">Numbered patent comparisons '+icon('next')+'</button>',
    saved:'Saved in this tab until reload. <span id="pairOption"><button id="comparePair">Compare two observations</button> &nbsp;·&nbsp; </span><span id="pairHint">Save two observations to compare them. </span><span id="keepOption"'+(saved.size?'':' hidden')+'><button id="keepList">Export to keep them</button> &nbsp;·&nbsp; </span><button id="restoreList">Restore JSON</button> &nbsp;·&nbsp; <button id="resume">Back to '+esc(views[prior].toLowerCase())+'</button>'
  }[mode];
  if($('#keyLookup'))$('#keyLookup').onclick=()=>checkIdDialog();
  if($('#jumpCases'))$('#jumpCases').onclick=()=>{clearFilters(false);$('#match').value='numbered';render()};
  if($('#keepList'))$('#keepList').onclick=()=>exportDialog(true);
  if($('#comparePair')){$('#comparePair').onclick=savedComparison;pairAccess()}
  if($('#restoreList'))$('#restoreList').onclick=restoreDialog;
  if($('#resume'))$('#resume').onclick=()=>switchTo(prior,true);
  setHint();
}
function switchTo(v,clear=false){
  if(dialog.open)dialog.close();
  if(v==='saved'&&mode!=='saved')prior=mode;
  if(mode==='saved'||v==='saved'||clear){$('#q').value='';$('#field').value=''}
  mode=v;configure();render();
}
function clearFilters(run=true){
  $('#group').checked=false;$('#within').checked=false;
  for(const id of ['q','field','pattern','factor','outcome','unit','basis','status','match','office','provider','after','before','order'])$('#'+id).value='';
  $('#more').setAttribute('aria-expanded','false');$('#advanced').hidden=true;
  if(run)render();
}
function parameters(){
  const q={};
  for(const id of ['field','pattern','factor','outcome','unit','basis','status','match','office','provider','order'])q[id]=$('#'+id).value;
  const input=$('#q').value.trim();
  q.text=mode==='obs'&&editedLinks.has(input)?input:archiveAddress(input);
  q.within=mode==='extract'&&$('#within').checked;
  q.group=mode==='refs'&&$('#group').checked;
  for(const id of ['after','before'])q[id]=Number($('#'+id).value)||0;
  return q;
}
function localText(r){
  let text=localIndexes.get(r);
  if(!text){
    const s=r.source;
    text=fold([r.id,r.topic,r.topics,r.patterns,...(r.readWith||[]).map(x=>x.question),...(r.responseLinks||[]).flatMap(x=>[x.condition,x.outcome]),...(r.measurements||[]).flatMap(m=>[m.name,m.unit,m.rankGroup]),r.title,r.observation,...(r.comparison||[]).flatMap(c=>[c.label,c.result]),r.reference,r.location,r.abstractCue?.text,s.key,...keysFor(r).flatMap(k=>[k,keyLabel(k)]),s.pmid,s.doi,s.title,s.journal,s.year,s.ipc,s.office,r.kind,r.collection,...(r.triggers||[]).map(t=>t.term)].join(' '));
    localIndexes.set(r,text);
  }
  return text;
}
// Keep complete IDs distinct from partial search terms. A general text search
// for E15-40 would also find any card with 40 in its title, year or citation.
function exactLocal(text){
  if(mode==='obs'&&editedLinks.has(text)){
    const matches=editedLinks.get(text);
    return row=>matches.has(row.id);
  }
  let m;
  if((m=text.match(/^#?E15[-–—\s]+(\d+)$/i))){
    const id='E15-'+m[1].replace(/^0+(?=\d)/,'').padStart(2,'0');
    return row=>row.id===id;
  }
  if(/^X-[A-Za-z]{2,}\S*[\d.]\S*$/i.test(text))return row=>row.id.toLowerCase()===text.toLowerCase();
  const decoded=doiInURL(text);
  if(decoded)return row=>row.source.doi?.toLowerCase()===decoded.toLowerCase()||row.supportingFiles?.some(f=>f.doi===decoded.toLowerCase());
  if((m=text.match(/^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/)|doi\s*:?\s*)?(10\.\d{4,9}\/[^\s?#]+)(?:[?#].*)?$/i))){
    const doi=m[1].toLowerCase();
    return row=>row.source.doi?.toLowerCase()===doi||row.supportingFiles?.some(f=>f.doi===doi);
  }
  if(/^(?:key:|https?:\/\/|(?:PMID|PMC|MED|OpenAlex|arxiv|nasa|usgs|scielo|OAW|AX|NT|WPT)\s*:?\s*\S*\d|W\d{5,}$|[A-Z]{2}[-\s]?(?:RE|D|PP|H)?\d{5,}[-0-9A-Z]*$)/i.test(text)){
    let key;
    try{key=toInputKey(text)}catch{return null}
    return row=>idsFor(row).includes(key)||row.supportingFiles?.some(f=>f.key===key);
  }
  return null;
}
function local(q,src){
  const topics=q.field?new Set(q.field.startsWith('+')?M.topics[q.field.slice(1)]:[q.field]):null;
  const exact=exactLocal(q.text);
  const terms=fold(q.text).split(' ').filter(Boolean);
  if(q.text&&!terms.length)return [];
  const out=src.filter(r=>{
    if(q.status==='@files'){if(!r.supportingFiles?.length)return false}
    else if(q.status==='@video'){if(!r.supportingFiles?.some(f=>f.video))return false}
    else if(q.status&&(mode==='saved'?itemMode(r):mode==='extract'?r.kind:typeOf(r))!==q.status)return false;
    if(q.pattern==='@paired'?!r.readWith?.length:q.pattern&&!r.patterns?.includes(q.pattern))return false;
    if((q.factor||q.outcome)&&!r.responseLinks?.some(x=>(!q.factor||x.condition===q.factor)&&(!q.outcome||x.outcome===q.outcome)))return false;
    if(q.basis&&r.resultBasis!==q.basis)return false;
    if(q.unit&&!r.measurements?.some(m=>matchesPair(r,m,q.unit)))return false;
    if(topics&&!(r.topics||[r.topic]).some(tp=>topics.has(tp)))return false;
    if(q.within&&!r.topicMatches?.some(m=>m.where==='excerpt'&&(!topics||topics.has(m.topic))))return false;
    const year=Number(r.source.year)||0;
    if(q.after&&year<q.after||q.before&&(!year||year>q.before))return false;
    if(exact)return exact(r);
    if(!terms.length)return true;
    const text=localText(r);
    return terms.every(t=>text.includes(t));
  });
  if(q.order==='title'||q.order==='topic')out.sort((a,b)=>a[q.order].localeCompare(b[q.order],'en'));
  else if(q.order==='new')out.sort((a,b)=>(+b.source.year||0)-(+a.source.year||0));
  else if(q.order==='old')out.sort((a,b)=>(+a.source.year||9999)-(+b.source.year||9999));
  else if(terms.length&&mode!=='saved'){
    const scores=new Map(out.map(r=>{
      const t=fold(r.title),ref=fold([r.reference,r.id,r.source.doi,r.source.key].join(' '));
      return [r,terms.reduce((s,x)=>s+2*t.includes(x)+ref.split(' ').includes(x),0)];
    }));
    out.sort((a,b)=>scores.get(b)-scores.get(a));
  }
  return out;
}
const mark=(r,full=false)=>'<button data-save="'+esc(r.id)+'" aria-pressed="'+saved.has(r.id)+'" aria-label="Save '+esc(r.title)+'" title="Save for this session" class="'+(full?'':'save')+'">'+(full?icon('mark'):'')+'<span>'+(saved.has(r.id)?'Saved':'Save')+'</span>'+'</button>';
const compare=r=>'<div class="comparison">'+r.comparison.map(c=>'<div><small>'+esc(c.label)+'</small><strong>'+esc(c.result)+'</strong></div>').join('')+'</div>';
function topicLine(r){
  const t=itemMode(r);
  if(t==='obs')return '<div class="topline"><b>'+esc(r.id)+'</b><span>'+esc(r.topic)+'</span></div>';
  const years=r.source.year||'Undated';
  if(t==='extract'){
    const field=mode==='extract'?$('#field').value:'';
    const m=r.topicMatches?.find(x=>!field||x.topic===field||(field[0]==='+'&&M.topics[field.slice(1)]?.includes(x.topic)))||r.topicMatches?.[0];
    const label=m?.where==='excerpt'?m.term:m?.where==='title'?'Title · '+m.term:'Abstract';
    return '<div class="topline"><b>'+esc(r.kind)+'</b><span>'+esc(label)+'</span></div>';
  }
  return '<div class="topline"><b>'+esc([M.sources[r.origin],years].join(' · '))+'</b><span>'+esc(r.topic)+(r.topics.length>1?' +'+(r.topics.length-1):'')+'</span></div>';
}
function visibleTitle(r){
  const t=itemMode(r);
  if(t==='extract')return '“'+esc(r.title)+'”';
  if(t==='refs'){
    let s=r.title;
    if(s.length>550)s=s.slice(0,530).replace(/\s+\S*$/,'')+'…';
    return (r.displayField==='fragment'?'<s>Opening fragment &nbsp;·&nbsp; </s>':r.displayField==='id'?'<s>No title available &nbsp;·&nbsp; </s>':'')+esc(s)+(r.displayField==='fragment'?'…':'');
  }
  return esc(r.title);
}
function card(r,i){
  const t=itemMode(r),src=r.source;
  const indicator=t==='obs'?r.location:t==='extract'?(src.year||'Abstract'):r.displayField==='fragment'?'Description':'';
  let body='<article class="item-'+t+'">'+'<div class=catalogId>'+topicLine(r)+mark(r)+'</div>'+'<h3><button data-open="'+esc(r.id)+'" data-pos="'+i+'">'+visibleTitle(r)+'</button></h3>';
  if(t==='obs')body+='<p>'+esc(r.observation)+'</p>'+compare(r);
  if(t==='extract')body+='<p class="sourceTitle">'+esc(src.title)+'</p>';
  if(t==='refs'){
    if(r.checkAbstract)body+='<div class="checkTitle">Check the abstract</div>';
    if(r.clue)body+='<div class="matchline"><strong>Find “'+esc(r.clue[0])+'”</strong>'+(r.clue[1]?' near '+esc(r.clue[1]):'')+' in the description</div>';
    else body+='<div class="matchline">'+esc(wordForms[r.match])+' &nbsp;·&nbsp; '+esc(r.triggers[0].route==='Q'?'Europe PMC · '+r.triggers[0].topic:r.triggers[0].term)+(r.triggers.length>1?' &nbsp;+ '+fmt(r.triggers.length-1)+' more':'')+'</div>';
  }
  if(t==='obs'&&r.resultBasis&&r.resultBasis!=='Physical test or measurement')body+='<div class="basisLine">'+esc(r.resultBasis)+'</div>';
  const label=[r.reference,indicator].filter(Boolean).join(' · ');
  return body+'<div class="cardfoot">'+srclink(src.url,label,'ref',src.title)+'</div></article>';
}
function highlight(q){
  for(const id of ['field','pattern','factor','outcome','unit','basis','status','match','office','provider'])$('#'+id).classList.toggle('active',!!q[id]);
  $('#basisTip').hidden=!q.basis;$('#basisTip').textContent=M.resultMethods[q.basis]||'';
  const comparison=pairTests.find(t=>t[0]===q.unit);
  const tip=$('#pairTip');tip.hidden=!comparison;
  tip.textContent=comparison?comparison[2]+' Only individual reported values count. Ranges, bounds, approximations and values with ± are omitted.':'';
  const extra=q.within||q.factor||q.outcome||q.unit||q.basis||q.provider||q.office||q.after||q.before||q.group;
  $('#more').classList.toggle('active',!!extra);
  $('#reset').hidden=!(q.field||q.pattern||q.status||q.match||q.text||extra||q.order);
}
function busy(wait){
  searching=wait;grid.inert=wait;grid.setAttribute('aria-busy',wait);
  $('#surprise').disabled=wait||!current.n;$('#export').disabled=wait;
  $('#prev').disabled=wait||!current.start;$('#next').disabled=wait||current.start+limit>=current.n;
  $('#load').hidden=true;
}
function showState(){
  const {n,start,rows:here}=current,hi=start+here.length;
  $('#tally').innerHTML=(n>limit?fmt(start+1)+'–'+fmt(hi)+' of ':'')+'<b>'+fmt(n)+'</b> '+modes[mode]+(n===1?'':'s');
  $('#empty').hidden=!!n;grid.hidden=!n;
  const none=mode==='saved'&&!saved.size;
  $('#empty h2').textContent=none?'No saved items':'No matches in this view';
  $('#empty p').textContent=none?'Choose Save beside any entry to keep it in this tab.':'Try fewer words, another collection or a broader topic.';
  $('#all').textContent=none?'Return to '+views[prior].toLowerCase():'Clear filters';
  grid.className='grid '+(mode==='refs'?'index':mode);
  grid.innerHTML=here.map((r,i)=>card(r,start+i)).join('');
  const pages=Math.ceil(n/limit);
  $('#paging').hidden=n<=limit;
  $('#page').setCustomValidity('');$('#page').value=Math.floor(start/limit)+1;
  $('#page').setAttribute('aria-label','Go to page, 1 through '+pages);
  $('#outOf').textContent='of '+fmt(pages);
  busy(false);
}
async function render(start=0,scroll=false){
  clearTimeout(queryTimer);memberNav++;
  const tag=++stateTag;
  const q=parameters();
  highlight(q);busy(true);
  $('#notice').hidden=$('#empty').hidden=true;
  const hint=setTimeout(()=>{
    if(tag!==stateTag||!searching)return;
    grid.hidden=true;$('#paging').hidden=true;$('#tally').textContent='Searching…';
    $('#load').textContent=mode==='extract'?'Opening the abstract excerpts…':'Searching the index…';$('#load').hidden=false;
  },220);
  try{
    if(q.after&&q.before&&q.after>q.before)throw Error('The earliest year must come before or equal the latest year.');
    if([q.after,q.before].some(y=>y&&(y<1600||y>2099||!Number.isInteger(y))))throw Error('Enter a year between 1600 and 2099.');
    let result;
    if(mode==='refs')result=await request({action:'search',q,start,size:limit});
    else{
      const src=mode==='obs'?rows:mode==='extract'?await loadExcerpts():[...saved.values()].reverse();
      if(tag!==stateTag)return;
      if(mode==='extract'&&q.text&&!localIndexes.has(src[0])){
        $('#load').hidden=false;$('#load').textContent='Preparing the excerpts for search…';
        for(let i=0;i<src.length;i+=4000){
          for(let j=i;j<Math.min(i+4000,src.length);j++)localText(src[j]);
          await new Promise(resolve=>setTimeout(resolve,0));
          if(tag!==stateTag)return;
        }
      }
      if(mode==='obs')refreshLinks(q,local({...q,factor:'',outcome:''},src));
      localHits=local(q,src);
      const n=localHits.length;
      start=n?Math.max(0,Math.min(start,Math.floor((n-1)/limit)*limit)):0;
      result={start,n,rows:localHits.slice(start,start+limit)};
    }
    if(tag!==stateTag)return;
    current={q,...result};showState();
    if(scroll){$('.switches').scrollIntoView();$('.grid h3 button')?.focus({preventScroll:true})}
  }catch(e){
    if(tag!==stateTag||e.message==='cancelled')return;
    current={q,n:0,start:0,rows:[]};busy(false);
    $('#notice').hidden=false;$('#notice p').textContent=e.message;
    $('#tally').textContent='Search unavailable';grid.hidden=$('#paging').hidden=true;
  }finally{clearTimeout(hint)}
}
function hereByID(id){
  return current.rows.find(r=>r.id===id)||active?.r?.id===id&&active.r||obsMap.get(id)||excerptMap?.get(id)||saved.get(id);
}
function toggleMark(id){
  const r=hereByID(id);if(!r)return;
  const add=!saved.has(id);
  if(add)saved.set(id,r);else saved.delete(id);
  $('.counter').textContent=fmt(saved.size);
  if($('#keepOption'))$('#keepOption').hidden=!saved.size;
  pairAccess();
  for(const button of document.querySelectorAll('[data-save]')){
    if(button.dataset.save!==id)continue;
    button.setAttribute('aria-pressed',add);
    const s=button.querySelector('span');if(s)s.textContent=add?'Saved':'Save';
  }
  if(mode==='saved'){
    if(dialog.open)dialog.close();
    render(current.start);$('#saved').focus({preventScroll:true});
  }
}
function typeAgain(delay=180){
  stateTag++;memberNav++;clearTimeout(queryTimer);
  busy(true);
  queryTimer=setTimeout(()=>render(),delay);
}
async function navigate(index,moveFocus=''){
  if(!current.n||searching)return;
  const pos=(index+current.n)%current.n;
  const tag=++memberNav,gen=stateTag;
  try{
    let r;
    if(mode!=='refs')r=localHits[pos];
    else if(pos>=current.start&&pos<current.start+current.rows.length)r=current.rows[pos-current.start];
    else{
      const result=await request({action:'search',q:current.q,start:pos,size:1});
      if(tag!==memberNav||gen!==stateTag)return;
      r=result.rows[0];
    }
    if(r){if(!dialog.open)linkedSteps.length=0;lastLucky=r.id;detail(r,pos,moveFocus)}
  }catch(e){
    if(tag!==memberNav||e.message==='cancelled')return;
    show('Source index','<div class="content"><h2 id="modalTitle">Couldn’t open this reference</h2><p>'+esc(e.message)+'</p></div>');
  }
}
function initialize(){
  $('#obs span').textContent=fmt(rows.length);$('#extract span').textContent=fmt(M.automatic);$('#refs span').textContent=fmt(M.counts.rows);
  $('#coverage').innerHTML=fmt(M.providers.length)+' collections';
  const page=n=>{if(!searching&&current.n)render(n,true)};
  $('#prev').onclick=()=>page(current.start-limit);$('#next').onclick=()=>page(current.start+limit);
  $('#jump').onsubmit=e=>{
    e.preventDefault();
    const input=$('#page'),v=input.value.replace(/[\s,]/g,'');
    if(!/^[1-9]\d*$/.test(v)||+v>Math.ceil(current.n/limit)){
      input.setCustomValidity('Enter a page from 1 to '+fmt(Math.ceil(current.n/limit))+'.');input.reportValidity();return;
    }
    page((+v-1)*limit);
  };
  $('#page').oninput=()=>$('#page').setCustomValidity('');
  for(const m of ['obs','extract','refs'])$('#'+m).onclick=()=>{if(mode!==m)switchTo(m)};
  $('#more').onclick=()=>{
    const visible=$('#advanced').hidden;
    $('#advanced').hidden=!visible;$('#more').setAttribute('aria-expanded',visible);
  };
  $('#saved').onclick=()=>switchTo(mode==='saved'?prior:'saved',true);
  $('#reset').onclick=()=>clearFilters();
  $('#all').onclick=()=>{if(mode==='saved'&&!saved.size)switchTo(prior,true);else clearFilters()};
  $('#again').onclick=()=>render();
  $('#q').oninput=()=>typeAgain(mode==='refs'?260:120);
  $('#q').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();render()}};
  $('#after').oninput=$('#before').oninput=()=>typeAgain(550);
  for(const id of ['field','pattern','factor','outcome','unit','basis','status','match','order','provider','office','group','within'])$('#'+id).onchange=()=>render();
  $('#surprise').onclick=()=>{
    let pos=Math.floor(Math.random()*current.n);
    if(current.n>1&&((mode==='refs'?current.rows[pos-current.start]:localHits[pos])?.id===lastLucky))pos=(pos+1)%current.n;
    navigate(pos);
  };
  document.addEventListener('click',e=>{
    const prop=e.target.closest('[data-facet]');
    if(prop){
      dialog.close();clearFilters(false);mode='obs';configure();
      $('#'+prop.dataset.facet).value=prop.dataset.value;
      if(prop.dataset.together)$('#outcome').value=prop.dataset.together;
      $('#advanced').hidden=false;$('#more').setAttribute('aria-expanded','true');
      render(0,true);return;
    }
    const pat=e.target.closest('[data-pattern]');
    if(pat){dialog.close();clearFilters(false);mode='obs';configure();$('#pattern').value=pat.dataset.pattern;render(0,true);return}
    const o=e.target.closest('[data-open]'),m=e.target.closest('[data-save]');
    if(o){
      const r=hereByID(o.dataset.open);
      if(!r)return;
      const pos=o.hasAttribute('data-pos')?+o.dataset.pos:mode!=='refs'?localHits.indexOf(r):-1;
      if(dialog.open&&active&&dialog.contains(o))followCard(o);
      else linkedSteps.length=0;
      detail(r,pos);
    }else if(m)toggleMark(m.dataset.save);
  });
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    memberNav++;linkedSteps.length=0;
    stopRestore();
    if(exportJob){engine?.({action:'cancel'});exportJob=0}
    active=null;
    if(/^#E15-\d+$/.test(location.hash))setHash('');
  });
  document.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.altKey||e.metaKey||e.target.closest('textarea,input,select'))return;
    if(dialog.open&&active&&active.pos>=0&&current.n>1&&$('#nextItem')){
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
        e.preventDefault();navigate(active.pos+(e.key==='ArrowRight'?1:-1),e.key==='ArrowRight'?'nextItem':'prevItem');
      }
    }else if($('#hotkeys').checked&&!dialog.open&&e.key==='/'){e.preventDefault();$('#q').focus()}
  });
  document.addEventListener('keydown',e=>{
    if(dialog.open||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||e.isComposing||searching)return;
    if(!$('#hotkeys').checked||!['j','k','s'].includes(e.key)||e.target.closest('input,textarea,select,[contenteditable]'))return;
    const titles=Array.from(grid.querySelectorAll('h3 button'));
    if(grid.hidden||!titles.length)return;
    const pos=titles.indexOf(e.target);
    if(e.key==='s'){
      if(pos<0||e.repeat)return;
      e.preventDefault();titles[pos].closest('article').querySelector('[data-save]').click();return;
    }
    e.preventDefault();
    const next=pos<0?(e.key==='j'?0:titles.length-1):Math.max(0,Math.min(titles.length-1,pos+(e.key==='j'?1:-1)));
    titles[next].focus({preventScroll:true});
    titles[next].closest('article').scrollIntoView({block:'nearest'});
  });
  $('#guide').onclick=$('#method').onclick=()=>guide();
  $('#coverage').onclick=()=>guide(true);
  $('#export').onclick=exportDialog;
  narrow.addEventListener('change',setHint);
  buildTopics();configure();render();
  const start=()=>{const r=obsMap.get(location.hash.slice(1));if(r)detail(r,mode==='obs'?localHits.indexOf(r):-1)};
  start();window.addEventListener('hashchange',start);
}

function setHash(id){
  const base=location.href.split('#')[0];
  try{history.replaceState(null,'',base+(id?'#'+id:''))}catch(e){}
}
const labels={
 P:'Specific phrase',T:'Title term',Q:'Europe PMC query',L:'Additional language term',I:'Text in another script',
 C:'Control or comparison in a patent description',U:'Unexpected result or control cue',B:'Wider term with a material and an outcome in the record',H:'Historical wording with a material term'
};
function highlightText(url,s){
  if(!s||s.length>240||!/^https:\/\//.test(url))return '';
  return url.split('#')[0]+'#:~:text='+encodeURIComponent(s).replaceAll('-','%2D');
}
function metadataHistory(r){
  const s=r.source,rows=M.metadataChecks?.[s.key];
  if(!rows?.length||itemMode(r)==='obs')return '';
  const links=new Set();
  let body='';
  for(const [field,decision,basis,prior,registry,proof]of rows){
    const name=field==='doi'?'DOI':'title';
    const note=decision==='omitted'?'The supplied DOI could not be confirmed against this title. Use the archive record above.':
      decision==='unconfirmed'?(field==='title'?'The title may have missing or misread characters. Check the original.':'The supplied DOI could not be checked against this title.'):
      decision==='kept'?'The original DOI is registered as shown.':
      basis==='bilingual source'?'The publisher prints both language versions of this title with the same DOI.':
      basis==='reversible'?'A reversible encoding change restored the title.':
      'The '+name+' was corrected using a matching '+registry+' record.';
    body+='<p>'+esc(note)+'</p>';
    if(prior)body+='<p class="byline">Earlier '+name+'<br><span class="priorText">'+esc(prior)+'</span></p>';
    if(proof)links.add(srclink(proof,'Both titles · page '+proof.split('#page=')[1]));
    if(registry&&s.doi&&doiLink(s.doi)){
      const service=registry==='Crossref'?'https://api.crossref.org/works/':'https://api.datacite.org/dois/';
      links.add(srclink(service+encodeURIComponent(s.doi.toLowerCase()).replaceAll('%2F','/'),'Check '+registry+' record'));
    }
  }
  const label=rows.some(x=>x[1]==='omitted'||x[1]==='unconfirmed')?'Check this reference':'Reference history';
  return '<details class="metadataHistory"><summary>'+label+'</summary>'+body+[...links].join('')+'</details>';
}
function citation(r){
  const s=r.source;
  const detail=[r.reference,r.collection].filter(Boolean).join(' · ');
  const link=srclink(s.url,s.title||r.reference);
  const doi=doiLink(s.doi);
  const extra=[];
  if(r.abstractCue&&s.jumpURL)extra.push(srclink(s.jumpURL,'Find in abstract','source','Some browsers and publisher pages can highlight matching text. If the words are missing, see Search text below.'));
  else if(s.jumpURL)extra.push(srclink(s.jumpURL,'Find in the patent','source','The browser can highlight the first match for a phrase in the comparison.'));
  if(itemMode(r)==='extract'&&/^(?:MED|PMC|AX|PPR|NT|GS)\w/.test(s.key)){
    extra.push(srclink(highlightText(s.url,r.title),'Find this sentence','source','Browsers can highlight a match when wording and spacing agree with the source page.'));
  }
  if(r.clue&&['US','FR'].includes(r.origin)){
    const target=r.origin==='FR'?s.url.replace(/\/en$/,'/fr'):s.url;
    extra.push(srclink(highlightText(target,r.clue[0]),r.origin==='FR'?'Find in French':'Find comparison phrase','source','The browser highlights the first match if the source text permits.'));
  }
  if(doi&&doi.toLowerCase()!==s.url.toLowerCase())extra.push(srclink(doi,'DOI '+s.doi));
  if(s.pmid&&!s.url.includes('pubmed.ncbi.nlm.nih.gov/'))extra.push(srclink('https://pubmed.ncbi.nlm.nih.gov/'+s.pmid+'/','PMID '+s.pmid));
  if(s.archiveURL&&s.archiveURL!==s.url)extra.push(srclink(s.archiveURL,s.archiveLabel||'Archive record'));
  const origin=[s.journal,s.workType,s.language?'Language '+s.language:''].filter(Boolean).join(' · ');
  if(itemMode(r)==='refs')return '<div class="extraLinks">'+srclink(s.url,r.reference)+extra.join('')+'</div>'+(origin?'<p class="byline">'+esc(origin)+'</p>':'');
  return '<hr><h3 class="subhead">'+(r.resultBasis?'<span class="basisTag">'+esc(r.resultBasis)+'</span> &nbsp;·&nbsp; ':'')+esc(typeOf(r))+(r.location?' &nbsp;·&nbsp; '+esc(r.location):'')+'</h3>'+link+'<p class="byline">'+esc(detail)+'</p>'+(origin?'<p class="byline">'+esc(origin)+'</p>':'')+'<div class="extraLinks">'+extra.join('')+'</div>';
}
function attachments(r){
  const list=r.supportingFiles;
  if(!list?.length)return '';
  const videos=list.filter(f=>f.video).length;
  const label=videos?' · '+videos+(videos===1?' video':' videos'):'';
  return '<details class="support"><summary>Supporting files ('+list.length+')'+label+'</summary>'+
    '<p class="note tight">Crossref links these files to the paper. Formats come from the publisher’s filenames. A file may cover a different part of the study. Opening it requires internet access.</p>'+
    list.map(f=>'<div>'+srclink(f.url,(f.video?'Video · ':'')+(f.format||'File')+' · '+f.doi.slice(-4),'fileLink')+srclink(f.registry,'Check link','registryLink','Crossref record for '+f.doi)+'</div>').join('')+'</details>';
}
function extras(r){
  const c=r.context;
  if(!c)return '';
  const precedent=c.status==='Precedent';
  const line=precedent?'Related work and a possible test':'One possible use · untested';
  let h='<details><summary>Test conditions</summary>'+block('Reported context',c.observation)+'</details>';
  h+='<details><summary>'+line+'</summary><h3>'+esc(c.title)+'</h3><div class="graph"><svg role="img" class="drawing" aria-label="Illustration of this possible use" viewBox="0 0 320 154"><use href="#art'+Number(r.id.slice(4))+'"/></svg></div>';
  if(r.id==='E15-02')h+='<p class="note tight">The two patents are separate examples. This library has no evidence that one inspired the other.</p>';
  h+=block(precedent?'Documented application':'Proposal',c.application)+block('Proposed test',c.experiment,'experiment')+block('Limitations',c.limitation);
  return h+r.relatedSources.map(s=>srclink(s.url,s.title)).join('')+'</details>';
}
function excerptReasons(r){
  const places={excerpt:'In the sentence',title:'In the title',abstract:'Elsewhere in the abstract',record:'In the search record',query:'Europe PMC query'};
  const entries=r.topicMatches||[];
  if(!entries.length)return '';
  let parts=entries.map(m=>'<li><span>'+esc(m.topic)+'</span><small>'+esc(places[m.where])+' · '+esc(m.term)+'</small></li>').join('');
  return '<details class="excerptTags"><summary>Why this topic matched</summary><ul class="why">'+parts+'</ul><p class="note tight">Topic labels follow the search vocabulary. A phrase may appear in a different part of the paper. The check ignores case, accents and most punctuation.</p></details>';
}
function sourceInfo(r){
  let h='';
  if(r.checkAbstract){
    const others=new Set();
    for(const group of M.repeatedText)if(group.includes(r.source.key))for(const k of group)if(k!==r.source.key)others.add(k);
    const choices=[...others].slice(0,4).map(k=>'<button type="button" class="inline" data-also="'+esc(k)+'">'+esc(keyLabel(k))+' '+icon('next')+'</button>');
    h+='<div class="textAlert"><strong>Check the abstract</strong><p>The same text appeared under different titles. These could be translations, different versions or a catalog error. Check the publication before using the abstract.</p><div>'+choices.join('')+'</div>'+(others.size>4?'<small>Four related records are shown. Additional entries share the same abstract.</small>':'')+'</div>';
  }
  const file=/^(10\.(?:1021|1371|3389)\/.+)(\.s[0-9]{3})$/i.exec(r.source.doi||'');
  if(file){
    h+='<div class="evidence"><strong>Possible supporting file</strong><p>The ending '+esc(file[2])+' sometimes identifies a video, a table or another part of a paper. Search for the shorter DOI to look for related records. Check the source before counting this as a separate study.</p><button type="button" id="findStem" class="inline">Search '+esc(file[1])+' '+icon('next')+'</button></div>';
  }
  if(r.clue){
    const [phrase,num,times,src]=r.clue;
    h+='<div class="evidence"><strong>Find “'+esc(phrase)+'”'+(num?' near '+esc(num):'')+'</strong><p>Search the original description in '+esc(M.sets[src])+'. The scan found '+fmt(times)+' comparison '+(times===1?'phrase':'phrases')+' in that text. Check the surrounding examples and tables for the result.</p></div>';
  }
  h+='<div class="block"><h4>Why it matched</h4><ul class="why">';
  for(const v of r.triggers){
    const label=labels[v.route]||'Search term';
    if(v.route==='Q'){
      for(const id of v.term.split(/\s+/)){
        const q=M.queryInfo[id],words=q&&[...q.matchAll(/(?:TITLE_ABS|TITLE):"([^"]+)"/g)].map(x=>x[1]);
        h+='<li><span>'+esc(v.topic)+'</span> &nbsp;·&nbsp; Europe PMC search '+esc(id);
        if(words?.length)h+='<small>One or more of these terms appeared in the query match.</small><div class="queryWords">'+words.map(esc).join(' · ')+'</div>';
        if(q)h+=srclink('https://europepmc.org/search?query='+encodeURIComponent(q),'Run this search');
        h+='</li>';
      }
    }else h+='<li><span>'+esc(v.topic)+'</span> &nbsp;·&nbsp; '+esc(v.term)+'<small>'+esc(label)+'</small></li>';
  }
  h+='</ul><p class="note">Terms can appear in different parts of the same record. They may refer to earlier work, background material or a proposed test.</p></div>';
  const from=esc(r.collection),src=r.source;
  h+='<div class="block"><h4>Where it came from</h4><p>'+from+'</p>';
  if(r.displayField==='fragment')h+='<p class="note tight">The heading is an opening fragment with boilerplate removed. The archive did not supply a linked title.</p>';
  else if(r.displayField==='id')h+='<p class="note tight">The heading combines the ID and a search term. No usable title was available.</p>';
  else if(r.titleFrom&&!r.providers.includes(Object.keys(M.sets).find(k=>M.sets[k]===r.titleFrom)))h+='<p class="note tight">Title from '+esc(r.titleFrom)+'.</p>';
  if(src.field)h+='<p class="note tight">OpenAlex field · '+esc(src.field)+'</p>';
  if(r.providers.includes('GB'))h+='<p class="note tight">The link opens a row in the historical OCR collection. Check the page text for transcription errors.</p>';
  if(src.office){
    const a=['Office '+src.office,src.ipc?'IPC '+src.ipc:'',src.titleLanguage?'Title in '+src.titleLanguage:'',src.abstractLanguage?'Abstract in '+src.abstractLanguage:''];
    h+='<p class="note tight">'+esc(a.filter(Boolean).join(' · '))+'</p><p class="note tight">For the publication date, check the patent page. Dates in this archive can be unreliable.</p>';
  }
  if(r.origin==='FR')h+='<p class="note tight">For French phrases, select the original French text on the source page.</p>';
  return h+'</div>';
}
const linkedSteps=[];
function followCard(button){
  const focused=[...dialog.querySelectorAll('[data-open]')].indexOf(button);
  const expanded=[...dialog.querySelectorAll('details')].map(el=>el.open);
  linkedSteps.push({r:active.r,pos:active.pos,top:dialog.scrollTop,focused,expanded});
  if(linkedSteps.length>50)linkedSteps.shift();
}
function returnToCard(){
  const last=linkedSteps.pop();
  if(!last)return;
  detail(last.r,last.pos);
  dialog.querySelectorAll('details').forEach((el,i)=>el.open=!!last.expanded[i]);
  dialog.scrollTop=last.top;
  dialog.querySelectorAll('[data-open]')[last.focused]?.focus({preventScroll:true});
}
function exploreProperties(r){
  let h='<details class="byProperty"><summary>Find similar conditions or outcomes</summary>';
  let pairs='';
  for(const {condition:f,outcome:o} of r.responseLinks){
    const n=rows.filter(a=>a.responseLinks.some(p=>p.condition===f&&p.outcome===o)).length;
    if(n>1)pairs+='<button class="pattern" data-facet="factor" data-value="'+esc(f)+'" data-together="'+esc(o)+'">'+esc(f)+' + '+esc(o)+' · '+fmt(n)+icon('next')+'</button>';
  }
  if(pairs)h+='<h4>Search both together</h4><div class="propertyList">'+pairs+'</div>';
  for(const [id,key,label] of [['factor','condition','Conditions or events'],['outcome','outcome','Reported properties']]){
    h+='<h4>'+label+'</h4><div class="propertyList">';
    for(const v of new Set(r.responseLinks.map(p=>p[key]))){
      const n=rows.filter(a=>a.responseLinks.some(p=>p[key]===v)).length;
      h+='<button class="pattern" data-facet="'+id+'" data-value="'+esc(v)+'">'+esc(v)+' · '+fmt(n)+icon('next')+'</button>';
    }
    h+='</div>';
  }
  return h+'<p class="note tight">These labels help find related observations. A comparison can involve several changes at once.</p></details>';
}
function comparisonContent(item,more=false,full=false){
    const where=item.resultBasis+' · '+item.location;
    return topicLine(item)+'<h3>'+esc(item.title)+'</h3>'+(full?'<p class="pairText">'+esc(item.observation)+'</p>':'')+compare(item)+
      '<p class="where">'+esc(where)+'</p>'+
      srclink(item.source.url,item.reference,'source',item.source.title)+(full?'<p class="pairSource">'+esc(item.source.title)+'</p>':'')+
      (more?'<div><button class="inline readPeer" data-open="'+esc(item.id)+'">Read '+esc(item.id)+' in full '+icon('next')+'</button></div>':'');
}
function sideReadings(r){
  if(!r.readWith?.length)return '';
  return r.readWith.map(link=>{
    const other=obsMap.get(link.withID);
    if(!other)return '';
    return '<details class="sideRead"><summary><span>Read together</span><b>'+esc(link.question)+'</b></summary>'+
     '<div class="sideResults"><section>'+comparisonContent(r)+'</section><section>'+comparisonContent(other,true)+'</section></div>'+
     '<p class="note">These observations come from separate studies. Their mechanisms may differ.</p></details>';
  }).join('');
}
function parallels(r){
  if(!r.patterns?.length)return '';
  let h='<div class="parallels"><h4>Across fields</h4>';
  for(const pattern of r.patterns){
    const group=byPattern.get(pattern),i=group.indexOf(r);
    const other=group.slice(i+1).concat(group.slice(0,i)).find(x=>x.topic!==r.topic);
    if(!other)continue;
    h+='<div><button class="pattern" data-pattern="'+esc(pattern)+'">'+esc(pattern)+' · '+fmt(group.length)+icon('next')+'</button><br><button class="sibling" data-open="'+esc(other.id)+'">'+esc(other.title)+'</button></div>';
  }
  return h+'</div>';
}
function linksFor(r){
  const other=linked(r);
  let h='';
  if(other&&itemMode(r)!=='obs')h+='<button class="inline" data-open="'+esc(other.id)+'">Read the linked observation '+esc(other.id)+' '+icon('next')+'</button>';
  if(r.shared)h+='<div><button id="shared" class="inline">All '+fmt(r.shared.count)+' records with this '+(r.shared.method==='PMID'?'PubMed ID':'DOI')+' '+icon('next')+'</button></div>';
  if(itemMode(r)!=='refs'&&r.source.key&&(itemMode(r)==='extract'||M.inIndex.includes(r.source.key)))h+='<div><button id="inIndex" class="inline">Look up this reference in the index '+icon('next')+'</button></div>';
  if(r.source.key&&Object.keys(M.sources).some(p=>r.source.key.startsWith(p)))h+='<div><button id="checkThisId" class="inline">Check this ID in the input files '+icon('next')+'</button></div>';
  return h;
}
function detail(r,pos=-1,focus=''){
  const view=itemMode(r),ob=view==='obs';
  const top=view==='refs'?'<div class="topline"><b>'+esc(M.sources[r.origin])+'</b><span>'+esc(r.source.year||'Undated')+(r.displayField!=='title'?' · '+esc(fieldName(r)):'')+'</span></div>':topicLine(r);
  let body='<div class="content">'+top+'<h2 id="modalTitle" class="'+(ob?'':'shortHeading')+'">'+(view==='extract'?'“'+esc(r.title)+'”':esc(r.title)+(r.displayField==='fragment'?'…':''))+'</h2>';
  if(ob)body+='<p class="lead">'+esc(r.observation)+'</p>'+compare(r);
  if(view==='extract')body+='<p class="note">One sentence selected automatically. The abstract may describe a model, an estimate or a comparison under specific conditions.</p>';
  body+=citation(r)+metadataHistory(r)+attachments(r);
  if(ob&&r.abstractCue){
    const a=r.abstractCue;
    body+='<details class="spanInfo cueSearch"><summary>Search text for this result</summary><p class="note tight">If the link opens without highlighting, search the abstract for these words. Read the surrounding sentences for context.</p><p class="words">'+esc(a.text)+'</p><p class="note tight">'+esc(a.provider)+' · '+esc(a.rawID)+(a.fileNumber!=null?' · File '+a.fileNumber:'')+' · Characters '+fmt(a.first)+' to '+fmt(a.last)+' in the archived abstract. Formatting on the source page may differ.</p></details>';
  }
  if(view==='refs')body+=sourceInfo(r);
  if(view==='extract')body+=excerptReasons(r);
  if(view==='extract'&&r.abstractSpan){
    const a=r.abstractSpan;
    const loc=esc(a.provider)+(a.fileNumber!=null?' · File '+a.fileNumber:'')+' · '+esc(a.rawID);
    body+='<details class="spanInfo"><summary>Where this sentence appears</summary><h4>'+loc+'</h4><p>Characters '+fmt(a.first)+' to '+fmt(a.last)+' of '+fmt(a.characters)+' in the screened abstract.</p><p class="note tight">Positions start at one, after normalizing spaces and removing soft hyphens. The publisher may format the text differently. The export includes the hash of the full abstract for verification.</p></details>';
  }
  if(view==='extract')body+=block('Search labels',r.topics.join(' · '))+'<p class="note tight">These labels come from search terms in the record. They can differ from the subject of this sentence.</p>';
  if(ob)body+=orderPanels(r)+sideReadings(r)+parallels(r)+exploreProperties(r)+pairedResults(r)+extras(r);
  body+=linksFor(r);
  const moves=pos>=0&&current.n>1;
  body+='<div class="bottom"><button class="outline" id="investigate">Research further</button>'+(moves?'<div class="left"><button id="prevItem" aria-label="Previous result">← Previous</button><button id="nextItem" class="accent">Next '+icon('next')+'</button></div>':'')+'</div></div>';
  active={r,pos};setHash(ob?r.id:'');
  const label=linkedSteps.length?'<button type="button" id="traceBack" title="Return to the previous item">← Back</button>':({obs:'Observation',extract:'Abstract excerpt',refs:'Source index'})[view];
  show(label,body,mark(r,true));
  if($('#traceBack'))$('#traceBack').onclick=returnToCard;
  if(moves){
    $('#prevItem').onclick=()=>navigate(pos-1,'prevItem');
    $('#nextItem').onclick=()=>navigate(pos+1,'nextItem');
  }
  if(focus&&$('#'+focus))$('#'+focus).focus({preventScroll:true});
  for(const b of dialog.querySelectorAll('[data-also]'))b.onclick=()=>{
    dialog.close();clearFilters(false);mode='refs';configure();
    $('#q').value=b.dataset.also;render(0,true);
  };
  if($('#findStem'))$('#findStem').onclick=()=>{
    dialog.close();clearFilters(false);mode='refs';configure();
    $('#q').value=r.source.doi.slice(0,-5);render(0,true);
  };
  if($('#shared'))$('#shared').onclick=()=>{
    dialog.close();clearFilters(false);mode='refs';configure();
    $('#q').value=r.shared.key;render(0,true);
  };
  if($('#inIndex'))$('#inIndex').onclick=()=>{
    dialog.close();clearFilters(false);mode='refs';configure();
    $('#q').value=r.source.key;render(0,true);
  };
  if($('#checkThisId'))$('#checkThisId').onclick=()=>checkIdDialog(r.source.key);
  $('#investigate').onclick=()=>promptBox(r,pos);
}
function promptBox(r,pos){
  const where=r.location||r.reference;
  const p='Read '+r.source.url+' ('+where+'). Find the smallest comparison supported by the source. Give both conditions, both outcomes, the units and a page, table, figure or example number. State what else changed, and whether the result was measured, simulated or proposed. Check for corrections, replications or counterexamples and link to them. If the text is unavailable, say what you can verify. Leave the possible applications open.';
  show('Research tools','<div class="content"><h2 id="modalTitle">Source verification</h2><p>Copy this prompt into a research chat. The prompt stays on this device until copied.</p><textarea rows="9" aria-label="Research prompt" readonly>'+esc(p)+'</textarea><div class="row"><button id="back">← Back</button><button class="filled" id="copy">Copy prompt</button></div></div>','',true);
  $('#back').onclick=()=>detail(r,pos);
  $('#copy').onclick=async e=>{
    const t=$('textarea'),b=e.currentTarget;t.select();
    try{await navigator.clipboard.writeText(t.value);b.textContent='Copied'}
    catch{let copied=false;try{copied=document.execCommand('copy')}catch{}b.textContent=copied?'Copied':'Select and copy'}
  };
}
function orderPanels(r){
  if(!r.measurements?.some(m=>m.rankGroup))return '';
  const groups=new Set(r.measurements.map(m=>m.rankGroup).filter(Boolean));
  const selected=current.q?.unit==='@rank';
  let h='';
  for(const label of groups){
    const pair=r.measurements.filter(m=>m.rankGroup===label&&matchesPair(r,m,'@rank'));
    if(pair.length!==2)continue;
    const head=r.comparison.map(v=>'<th scope="col">'+esc(v.label)+'</th>').join('');
    const line=(m,other)=>'<tr><th scope="row">'+esc(m.name)+'</th>'+m.readings.map(({value},i)=>{
      const larger=value>other.readings[i].value;
      return '<td'+(larger?' class="larger"':'')+'>'+esc(String(value))+
        (larger?'<span>Higher</span>':'')+'</td>';
    }).join('')+'</tr>';
    h+='<details class="rankPanel"'+(selected?' open':'')+'><summary>Order reverses · '+esc(label)+'</summary>'+
      '<table><caption>'+esc(label)+' · '+esc(pair[0].unit)+'</caption><thead><tr><th scope="col">Measurement</th>'+head+'</tr></thead>'+
      '<tbody>'+line(pair[0],pair[1])+line(pair[1],pair[0])+'</tbody></table>'+
      '<p class="note tight">Each column marks its higher reading. A small difference may be within measurement uncertainty.</p></details>';
  }
  return h;
}
function pairedResults(r){
  if(!r.measurements?.length)return '';
  const text=v=>{
    if(v.relation==='range')return v.value+' to '+v.through;
    if(v.relation==='plus or minus')return v.value+' ± '+v.spread;
    return (v.relation==='reported'?'':v.relation+' ')+v.value;
  };
  let h='<details class="pairList"><summary>Measurements for export</summary>';
  for(const m of r.measurements){
    h+='<h4>'+esc(m.name)+' · '+esc(m.unit)+'</h4>';
    h+=compare({comparison:m.readings.map((v,i)=>({label:r.comparison[i].label,result:text(v)}))});
    if(m.note)h+='<p class="note tight">'+esc(m.note)+'</p>';
  }
  return h+'<p class="note tight">Use More filters to compare the two sides or find other pairs in the same unit. Export keeps the conditions, values and source together.</p></details>';
}

// The two positions belong to this dialog only. Leave bookmark order and active filters alone.
function pairAccess(){
  if(!$('#pairOption'))return;
  const ready=[...saved.keys()].filter(id=>obsMap.has(id)).length>=2;
  $('#pairOption').hidden=!ready;
  $('#pairHint').hidden=ready;
}
function savedComparison(){
  const choices=[...saved.keys()].reverse().map(id=>obsMap.get(id)).filter(Boolean);
  if(choices.length<2)return;
  const chosen=choices.slice(0,2);
  active=null;setHash('');linkedSteps.length=0;
  const slots=[0,1].map(i=>'<section>'+
    (choices.length>2?'<label class="select"><select id="pick'+i+'" aria-label="'+(i?'Second':'First')+' saved observation"></select>'+icon('down')+'</label>':'')+
    '<div aria-live="polite" id="pickBody'+i+'"></div></section>').join('');
  show('Saved observations','<div class="content myComparison"><h2 id="modalTitle">Compare two observations</h2>'+
    '<p class="note">Each result belongs to the conditions in its own source.</p>'+
    '<div class="sideResults">'+slots+'</div>'+
    '<div class="choice"><button type="button" class="filled" id="pairJSON">'+icon('download')+' Pair as JSON</button>'+
    '<button type="button" class="outline" id="pairCSV">'+icon('download')+' Pair as CSV</button></div></div>');
  dialog.classList.add('pairDialog');
  const redraw=i=>{$('#pickBody'+i).innerHTML=comparisonContent(chosen[i],false,true)};
  const sync=()=>{
    for(let i=0;i<2;i++){
      const selector=$('#pick'+i);
      if(!selector)continue;
      for(const option of selector.options)option.disabled=option.value===chosen[1-i].id;
      selector.value=chosen[i].id;
    }
  };
  for(let i=0;i<2;i++){
    redraw(i);
    const selector=$('#pick'+i);
    if(!selector)continue;
    for(const r of choices)selector.add(new Option(r.id+' · '+r.title,r.id));
    selector.onchange=()=>{
      const item=choices.find(x=>x.id===selector.value);
      if(item&&item!==chosen[1-i]){chosen[i]=item;redraw(i)}
      sync();
    };
  }
  sync();
  for(const format of ['json','csv']){
    $('#pair'+format.toUpperCase()).onclick=()=>downloadFile(fileContent(chosen,format),
      chosen.map(r=>r.id).join('-and-')+'.'+format,format==='json'?'application/json':'text/csv;charset=utf-8');
  }
}

function providerList(){
  let html='<ul class="detailTable">';
  for(const p of M.providers){
    const f=['titles','abstracts','descriptions'].filter(v=>p[v]).map(v=>fmt(p[v])+' '+v);
    html+='<li>'+srclink(p.url,p.label)+'<p><strong>'+fmt(p.rows)+'</strong> input rows · '+fmt(p.index)+' index entries</p><p class="note">'+esc(p.method)+'</p><p class="note">'+f.join(' · ')+'</p></li>';
  }
  return html+'</ul>';
}
function guide(openScope=false){
  active=null;setHash('');
  const n=M.counts,t=Object.values(M.topics).flat().length;
  const jump=(id,label)=>'<div><button class="inline" data-open="'+id+'">'+label+' '+icon('next')+'</button></div>';
  let body='<div class="content about"><h2 id="modalTitle">Search method</h2>';
  body+='<p class="lead">Search by material, measured quantity or observed change. For example, <i>clumped</i> in Observations returns a freeze–thaw test of latex paint.</p>';
  body+=jump('E15-02','E15-02 · Coagulation of latex paint after thawing');
  body+='<h3>Search fields</h3>';
  body+=block(fmt(rows.length)+' observations','Each entry gives two test conditions, the reported results and a reference. Search accepts partial words, exact IDs such as E15-40 and source links. The first 27 entries include separate notes on applications.');
  body+=block(fmt(M.automatic)+' abstract excerpts','An automatic search selects one English sentence per abstract containing a change, comparison or trend. The baseline and units may appear elsewhere in the abstract. Partial words match.');
  body+=block(fmt(n.rows)+' references','The Source index matches whole words, IDs and DOIs. It also accepts PubMed and Google Patents links, including links to individual patent paragraphs.');
  body+='<h3>Comparison filters</h3>';
  body+=block('Read together','A link below the citation opens a second experiment with a related result. E15-02 and E15-715 both report changes in flow after freezing and thawing. The materials and tests differ.');
  body+=jump('E15-715','E15-715 · Flow distance of heated cheese');
  body+=block('More filters → All results → Order reverses','In E15-1197 the rear foot of a robot has greater friction on acrylic than the front foot. A magnetic field reduces friction on both feet. The larger reduction at the rear reverses their order.');
  body+=jump('E15-1197','E15-1197 · Maximum friction of front and rear feet');
  body+='<details class="methodKey"><summary>Paired values and units</summary>';
  body+=block('Reading order','The first value corresponds to the first condition shown. Check the endpoint before calculating a ratio. In E15-02, four cycles is the last inspection of the stabilized paint. Its failure time is unknown.');
  body+=block('Numeric filters',fmt(rows.filter(r=>r.measurements?.length).length)+' observations contain paired values. The filters exclude ranges, estimates, bounds and readings with ±. An order reversal requires the same quantity and unit for both pairs. Ties are excluded.');
  body+=block('Condition and outcome tags','A tag may apply to both samples. Several conditions can vary in the same comparison, so the tags alone cannot identify a cause.')+'</details>';
  body+='<details class="methodKey"><summary>Measurement and calculation methods</summary><p class="note tight">More filters → All methods classifies the specific comparison. A publication can include both measurements and simulations.</p>'+Object.entries(M.resultMethods).map(([name,explain])=>block(name+' · '+fmt(M.methodCounts[name]||0),explain)).join('')+'</details>';
  body+=block('Numbered comparisons','In the Source index, '+fmt(n.numbered)+' patent descriptions contain a numbered comparison phrase. Search the original patent for the phrase. '+fmt(n.paragraph)+' entries have a nearby paragraph number, which may differ from the paragraph containing the result.');
  const targets=rows.filter(r=>r.abstractCue).length;
  if(targets)body+=block('Abstract locations','For '+fmt(targets)+' observations, Find in abstract links to a specific phrase. If the browser opens the page without highlighting it, copy the phrase from Search text for this result into the browser’s Find field.');
  body+=block('Saved items','Closing or reloading this tab clears Saved. Export as JSON before reloading. Saved → Restore JSON matches IDs in this edition and skips excerpts whose wording has changed. Two saved observations can be compared and exported as a pair.');
  body+='<hr><h3>Source coverage</h3>';
  body+='<div><button id="coverageLookup" class="inline">Check an ID against the input files '+icon('next')+'</button></div>';
  body+='<div class="metric"><div><b>'+fmt(M.inputs)+'</b><small>Rows read from '+M.providers.length+' collections</small></div><div><b>'+fmt(M.ids)+'</b><small>Distinct source IDs</small></div><div><b>'+fmt(n.rows)+'</b><small>Indexed IDs</small></div><div><b>'+fmt(n.comparative)+'</b><small>Patent entries with comparison phrases</small></div></div>';
  body+=block('Counting records','Repeated IDs count once within each numbering system. A paper can have several IDs. '+fmt(M.empty)+' input rows lacked a usable title, abstract or description.');
  body+='<details id="scope"'+(openScope?' open':'')+'><summary>All '+M.providers.length+' collections, with links and row counts</summary><p class="note tight">The collections overlap. A row with both a title and an abstract counts in both columns.</p>'+providerList()+'</details>';
  body+='<details><summary>Search terms and exclusions</summary>';
  body+=block(t+' topics',fmt(M.grades.phrase)+' records matched specific terms or a Europe PMC query. '+fmt(M.grades.context)+' matched a broader term plus words for a material and an outcome. '+fmt(M.grades.other)+' came from other clues, including old terminology, comparisons and mentions of unexpected results.');
  body+=block('Matching','Search terms can occur in separate fields of a record. A topic match can refer to background material or a cited study.');
  body+=block('Coverage limits','The vocabulary favors materials, physical effects, energy, water, food and buildings. Most terms are English. Some searches include French, Portuguese, Spanish, German, Italian, Chinese, Japanese, Korean or Russian. Missing text, transcription errors and unlisted synonyms reduce coverage. Results shown only in figures may be absent.');
  body+=block('Abstracts','Excerpts preserve the wording after text cleanup. A sentence can describe earlier work or a simulation. Duplicate checks use IDs, DOIs, long titles and repeated sentences.');
  body+=block('Exclusions','Screening excludes many clinical and unrelated records. Retraction checks use archive flags, title notices, DOIs and PubMed IDs. Later corrections may be absent. Inclusion establishes neither replication nor novelty. Patent status requires a separate check.');
  body+=srclink(M.restURL,'Crossref · Retraction Watch data')+'</details>';
  body+='<details><summary>Duplicate records and metadata checks</summary>';
  body+=block('Shared identifiers',fmt(M.shared.shared_rows)+' entries form '+fmt(M.shared.shared_groups)+' groups with a shared DOI or PMID. More filters in the Source index can retain the first match per group in the selected sort order. A shared DOI does not merge conflicting PMIDs. Editions and related patents may appear separately.');
  if(M.earlierSteps)body+=block('Earlier bibliography','Check an ID includes screening histories for '+fmt(Object.keys(M.earlierSteps).length)+' PMIDs in the earlier bibliography. PMID 17373580 illustrates how a work can remain in OpenAlex after its PubMed entry is excluded.');
  if(M.metadataChecks)body+=block('Title and DOI checks',fmt(Object.keys(M.metadataChecks).length)+' references have a review record. For example, open W6884312545 in the Source index and select Reference history for the original values, edits and unresolved fields.');
  if(M.textChecks)body+=block('Shared abstracts',fmt(M.textChecks.flagged_keys)+' records contain identical abstracts of at least 180 characters under different titles. Possible causes include translations, new editions and catalog errors. These records are flagged in the index and excluded from excerpts.');
  body+='</details><details><summary>OpenAlex, patent dates and raw file offsets</summary>';
  if(M.al){
    const c=M.al.stats,i=M.al.ids;
    body+=block('OpenAlex','All '+fmt(i.files)+' files passed size and SHA-256 checks. Of '+fmt(c.processed)+' rows, '+fmt(c.titles)+' had titles, '+fmt(c.abstracts)+' had reconstructed abstracts and '+fmt(c.empty)+' had neither. The search checked the text of '+fmt(c.unkeyed)+' rows with missing or invalid work IDs and found no matches. '+fmt(i.PMIDs_already_in_PM_EP)+' linked PMIDs also appeared in PubMed or Europe PMC inputs.');
    body+='<p class="note tight">This is Hilbium’s conversion of OpenAlex through 14 January 2026. It includes datasets as well as papers.</p>';
    body+=block('File 0, row 0','In the OpenAlex, PubMed, PMC and worldwide patent inventories, both file and row positions start at zero. The search audit lists the input files.');
  }
  if(M.wp){
    const i=M.wp;
    body+=block('WOPTO',fmt(i.rows)+' patent rows across '+fmt(i.office_codes)+' authority codes. '+fmt(i.already_in_FR_FB_GB)+' publication numbers also occur in the French or British collections. Inconsistent dates led to exclusion of the date column. Use the original publication for dates.');
  }
  body+='</details><hr><h3>Search audit</h3><p>The download includes source coverage, screening counts, '+fmt(M.queries)+' Europe PMC queries and the overlap analysis.</p><a class="downloadLink outline" href="./Search-audit.zip" download>Download search audit</a>';
  body+='<h4>Credits</h4><p class="note">Courtesy of the U.S. National Library of Medicine. This snapshot may be out of date. NLM does not endorse this library.</p>';
  body+='<p class="note tight">British patent metadata and OCR from Berkes, Chen and Tranchero, <i>300 Years of British Patents</i>. Excerpts and labels are adapted for search. The material from that collection is shared under <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>.</p>';
  if(M.wp)body+='<p class="note tight">World patent titles and metadata from <a href="https://huggingface.co/datasets/baber/WOPTO" target="_blank" rel="noopener noreferrer">baber/WOPTO</a>, derived from Google Patents Public Data. Adapted for search under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>.</p>';
  body+='<p class="note tight">OpenAlex data and the Hilbium conversion are released under CC0. See <a href="https://arxiv.org/abs/2205.01833" target="_blank" rel="noopener noreferrer">Priem, Piwowar and Orr (2022)</a>. Individual publications and quoted text remain subject to their respective rights.</p></div>';
  show('Search notes · 3rd edition',body);
  $('#coverageLookup').onclick=()=>checkIdDialog();
  if(openScope)$('#scope').scrollIntoView({block:'start'});
}

function aboutLibrary(){
  active=null;setHash('');
  const paint=obsMap.get('E15-02');
  let body='<div class="content about"><h2 id="modalTitle">About Example 15</h2>';
  body+='<p class="lead">This index groups observations from papers and patents by what was tested and what changed. Its purpose is to make an effect reported in one field easier to find for use in another.</p>';
  body+='<h3>Origin of the name</h3>';
  body+='<p>Examples 14 and 15 of US3151090A (1964) report freeze–thaw tests on latex paint. The formulation in Example 15 omitted the freeze stabilizer.</p>';
  body+=compare(paint)+srclink(paint.source.jumpURL,'US3151090A · Examples 14 and 15');
  body+='<p class="note">The stabilized paint still flowed at the last reported inspection, after four cycles.</p>';
  body+='<button class="inline" data-open="E15-02">E15-02 · Latex paint after thawing '+icon('next')+'</button><hr>';
  body+='<h3>Related application</h3>';
  body+='<p>Once the paint thaws, the clumps remain visible. A separate patent from 1979 describes a sealed latex dispersion that records whether a shipment has frozen. The two patents document separate tests. A historical connection has not been established.</p>';
  body+=srclink(paint.relatedSources[0].url,'US4148748A · Freeze-thaw indicator');
  body+='<p>The filter <b>Leaves a trace</b> groups effects that remain measurable after the original condition ends.</p>';
  body+='<button class="inline" data-pattern="Leaves a trace">Observations under “Leaves a trace” '+icon('next')+'</button>';
  body+='<h3>Concentration dependence</h3><p>At 25 °C, adding salt to a xanthan gum solution reduced zero-shear viscosity by 63% at 1,000 ppm gum and increased it by 280% at 4,000 ppm.</p>';
  body+='<button class="inline" data-open="E15-1027">E15-1027 · Viscosity of xanthan gum solutions '+icon('next')+'</button></div>';
  body+='<p class="note"><a href="./accessibility/">Accessibility</a> · <a href="./terms/">Terms of use</a> · <a href="./privacy/">Privacy notice</a> · <a href="./contact/">Contact</a></p>';
  show('About Example 15',body);
}
$('#about').onclick=$('#story').onclick=aboutLibrary;
// A tube around a (2,3) torus knot, using a character cell as a pixel.
function trefoil(angle) {
  const W=78, H=31, {cos,sin,sqrt,round,PI}=Math;
  const screen=Array.from({length:H},()=>Array(W).fill(' '));
  const z=new Float32Array(W*H).fill(-Infinity);
  const ramp='.:--=+*#%@';
  for(let i=0;i<512;i++) {
    const t=2*PI*i/512;
    const x=sin(t)+2*sin(2*t), y=cos(t)-2*cos(2*t), h=-sin(3*t);
    const cx=x*cos(angle)+h*sin(angle), cz=h*cos(angle)-x*sin(angle);
    const cy=y*cos(.30)-cz*sin(.30), depth=cz*cos(.30)+y*sin(.30);
    const a=W/2+cx*10, b=H/2+1.35+cy*4.45;
    for(let row=round(b)-3;row<=round(b)+3;row++) {
      for(let col=round(a)-6;col<=round(a)+6;col++) {
        if(col<0||row<0||col>=W||row>=H)continue;
        const u=(col-a)/5.6, v=(row-b)/2.49;
        const d=1-u*u-v*v;
        if(d<0)continue;
        const w=sqrt(d), k=row*W+col;
        if(depth+w*.56<=z[k])continue;
        z[k]=depth+w*.56;
        const light=.39*u+.62*v-.68*w;
        const shade=round(6.4+light*4.5-z[k]*.69);
        screen[row][col]=ramp[Math.min(9,Math.max(0,shade))];
      }
    }
  }
  return screen.map(row=>row.join('')).join('\n');
}
{
  const surface=$('#trefoil'), spin=$('#spin');
  let angle=-.28, timer=0;
  surface.textContent=trefoil(angle);
  function stopKnot(){
    clearInterval(timer);timer=0;spin.textContent='spin';
  }
  spin.onclick=()=>{
    if(timer){stopKnot();return}
    spin.textContent='stop';
    timer=setInterval(()=>{
      if(dialog.open)return;
      angle+=.052;surface.textContent=trefoil(angle);
    },67);
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopKnot()});
  $('#code').onclick=()=>{
    stopKnot();
    show('trefoil.js','<div class="content code"><h2 id="modalTitle">An ASCII trefoil</h2><p>The function samples a (2,3) torus knot at 512 points. Each point is the center of a sphere. The array <code>z</code> stores the depth of the nearest visible surface in each character cell.</p><p>Input angle in radians. Output is a 78 × 31 character grid.</p><pre tabindex="0">'+esc(trefoil.toString())+'</pre></div>');
  };
}

// Resolve a common citation to the exact canonical identifier used by the
// screen. Never send a query, import markup or infer identity from a title.
function archiveAddress(value){
  if(!M.pageLinks||!/^https?:\/\//i.test(value))return value;
  let u;
  try{u=new URL(value)}catch{return value}
  const pages=M.pageLinks;
  if(u.hostname==='huggingface.co'&&u.pathname==='/datasets/matthewleechen/300YearsOfBritishPatents/viewer/default/train'){
    const pos=u.searchParams.get('row');
    if(/^\d+$/.test(pos||'')&&Object.hasOwn(pages.gb,pos))return 'key:'+pages.gb[pos];
    return value;
  }
  const path=u.origin+u.pathname;
  return Object.hasOwn(pages.repository,path)?'key:'+pages.repository[path]:value;
}
function toInputKey(value){
  let s=publishedIdentifier(archiveAddress(value.trim())),m;
  const raw=/^key:\s*/i.test(s);
  if(raw)s=s.replace(/^key:\s*/i,'');
  if(!raw){
    if(/^(\d+)$/.test(s))throw Error('Include the source with the number, such as PMID 37721817 or US3151090A.');
    if(/^(?:doi\s*:|10\.\d{4,9}\/|https?:\/\/(?:dx\.)?doi\.org\/)/i.test(s))throw Error('Use the main Source index search for a DOI. The directory covers source IDs. A DOI can belong to several of them.');
    if((m=s.match(/^(?:MED|PMID)\s*:?\s*(\d+)$/i)))s='MED'+m[1];
    else if((m=s.match(/^(?:(?:openalex|OA)\s*:?\s*)?W(\d+)$/i)))s='OAW'+m[1];
    else if((m=s.match(/^PMC\s*:?\s*(\d+)$/i)))s='PMC'+m[1];
    else if((m=s.match(/^arxiv\s*:?\s*([\w./-]+?\d)(?:v\d+)?$/i)))s='AX'+m[1];
    else if((m=s.match(/^(nasa|usgs|scielo)[\s:]+([\w./-]+)$/i)))s=({nasa:'NT',usgs:'GS',scielo:'SC'})[m[1].toLowerCase()]+m[2];
    else if(/^US[\s-]*(?:PP|RE|H|D|T)?[0-9][a-z \d-]*$/i.test(s)){
      s=grantKey(s);
    }else if(!/^(?:WPT|PAT|MED|OAW)/.test(s)){
      const pub=s.toUpperCase().replace(/[\s-]/g,'');
      const cc=pub.slice(0,2);
      if(/^[A-Z]{2}[A-Z0-9]*[0-9][A-Z0-9]*$/.test(pub)){
        if(cc==='GB'||cc==='FR')s=pub;
        else if(M.wpOffices.includes(cc))s='WPT'+pub;
      }
    }
  }
  if(!s||s.length>320||/[\s#<>"\0]/.test(s)||!Object.keys(M.sources).some(prefix=>s.startsWith(prefix)&&s.length>prefix.length))
    throw Error('Use an OpenAlex work ID, a PMID, an arXiv ID, a patent publication number or an exact source key. Copy a key from a record using “key:” before the ID.');
  return s;
}
function checkIdDialog(from=null){
  const previous=from&&active?{r:active.r,pos:active.pos,top:dialog.scrollTop,open:[...dialog.querySelectorAll('details')].map(a=>a.open)}:null;
  let tick=0;
  const examples=['PMID 37721817','W4386325786','US3151090A','GB184008503A'];
  let h='<div class="content inputCheck"><h2 id="modalTitle">Was this ID in the search?</h2>';
  h+='<p class="note">Check an identifier against the inputs to all '+M.providers.length+' collections. The browser downloads the required index files.</p>';
  h+='<form id="keyForm"><label for="inputId">Publication number or source ID</label><div class="keyLine"><input id="inputId" type="text" spellcheck="false" maxlength="360" autocomplete="off" placeholder="PMID 37721817" required><button type="submit" class="filled">Check</button></div></form>';
  h+='<div class="idExamples">Try '+examples.map(k=>'<button type="button" data-example="'+k+'">'+k+'</button>').join(' ')+'</div>';
  h+='<div id="idResult" aria-live="polite" aria-atomic="true"></div><details class="keyGuide"><summary>Which IDs can I use?</summary>';
  h+='<p class="note tight">Enter a PMID, PMC number, OpenAlex W number, arXiv ID or patent publication number. Include the country and publication kind, such as JP2005060159A. You can also paste the Google Patents link. US grants are grouped by grant number. Applications keep their publication kind. To enter a source key exactly, type <b>key: </b> and the key from the export, including capitalization.</p>';
  h+='<p class="note tight">A paper can have several IDs. Check each one separately. To find a DOI or a title among the selected references, use the main Source index search.</p></details></div>';
  show(previous?'<button type="button" id="keyBack">← Back</button>':'Input collections',h,'',true);
  const input=$('#inputId'),result=$('#idResult');
  async function run(){
    const seq=++tick;
    result.textContent='Checking the index…';
    try{
      const key=toInputKey(input.value);
      const {members,selected}=await request({action:'checkInput',key,first:M.keyPages.first});
      if(!dialog.open||!result.isConnected||seq!==tick)return;
      const ids=new Set(members.map(([s])=>s)),match=M.providers.filter(p=>ids.has(p.provider));
      const b=new Set(members.filter(v=>v[1]).map(v=>v[0]));
      let body='<div class="keyFound"><div class="caption">Source key</div><strong id="checkedKey">'+esc(key)+'</strong>';
      if(!match.length){
        body+='<h3>No input match for this key</h3><p class="note tight">This exact key was absent from the input files. Check the spelling, publication kind and any other IDs. The work may still appear under another identifier.</p>';
      }else{
        body+='<h3>Found in '+fmt(match.length)+(match.length===1?' collection':' collections')+'</h3>';
        body+='<ul>'+match.map(p=>{
          const k=p.provider,retained=selected.includes(k);
          return '<li data-input="'+esc(k)+'"><div>'+esc(p.label)+'</div><small class="'+(retained?'keptKey':'')+'">'+(retained?'In the source index':'In the input only')+'</small>'+(b.has(k)?'<p class="note tight">At least one row with this ID had neither a title nor an abstract.</p>':'')+'</li>';
        }).join('')+'</ul>';
        if(selected.length)body+='<button id="showKey" class="inline">Find this key in the source index '+icon('next')+'</button>';
        body+='<p class="note tight">An input match means the ID appeared in a file. Available text and screening criteria vary. The same work can have other IDs.</p>';
      }
      if(M.earlierSteps&&Object.hasOwn(M.earlierSteps,key)){
        const step=M.earlierSteps[key];
        const stages=['This ID was absent from the expanded Europe PMC results.','Europe PMC returned this ID. The first filter left it out.','It passed the first Europe PMC filter. The second left it out.','It passed both Europe PMC filters.'];
        body+='<div class="idLinks" id="earlierTrace">Earlier bibliography<p class="note tight">This PMID was one of the '+fmt(Object.keys(M.earlierSteps).length)+' in the earlier search. '+stages[step]+'</p>';
        const also=M.earlierKeys[key]||[];
        if(also.length)body+='<p class="note tight">Other indexed records with this PMID</p><div>'+also.map(k=>'<button type="button" data-prior="'+esc(k)+'">'+esc(keyLabel(k))+'</button>').join('')+'</div>';
        body+='</div>';
      }
      const edited=connections.get(key);
      const alt=edited?keysFor(edited).filter(k=>k!==key):[];
      if(alt.length)body+='<div class="idLinks">Other IDs linked to '+esc(edited.id)+'<div>'+alt.map(k=>'<button type="button" data-alias="'+esc(k)+'">'+esc(keyLabel(k))+'</button>').join('')+'</div></div>';
      if(edited)body+='<button id="goObservation" class="inline">'+esc(edited.id)+' · '+esc(edited.title)+' '+icon('next')+'</button>';
      result.innerHTML=body+'</div>';
      for(const button of result.querySelectorAll('[data-alias]'))button.onclick=()=>{input.value='key: '+button.dataset.alias;run()};
      for(const btn of result.querySelectorAll('[data-prior]'))btn.onclick=()=>{
        dialog.close();clearFilters(false);mode='refs';configure();
        $('#q').value=btn.dataset.prior;render(0,true);
      };
      if($('#showKey'))$('#showKey').onclick=()=>{
        dialog.close();clearFilters(false);mode='refs';configure();
        $('#q').value=key;render(0,true);
      };
      if(edited)$('#goObservation').onclick=()=>{
        if(previous?.r===edited){$('#keyBack').click();return}
        linkedSteps.length=0;detail(edited,mode==='obs'?localHits.indexOf(edited):-1);
      };
    }catch(e){
      if(seq===tick&&result.isConnected)result.textContent=e.message||'Could not check this ID.';
    }
  }
  if(previous)$('#keyBack').onclick=()=>{
    detail(previous.r,previous.pos);
    dialog.querySelectorAll('details').forEach((el,i)=>el.open=!!previous.open[i]);
    dialog.scrollTop=previous.top;$('#checkThisId')?.focus({preventScroll:true});
  };
  $('#keyForm').onsubmit=e=>{e.preventDefault();run()};
  input.oninput=()=>{++tick;result.textContent=''};
  for(const button of dialog.querySelectorAll('[data-example]'))button.onclick=()=>{input.value=button.dataset.example;run()};
  if(from){input.value='key: '+from;run()}else input.focus();
}

function downloadFile(data,name,type){
  const file=data instanceof Blob?data:new Blob([data],{type});
  const url=URL.createObjectURL(file),a=document.createElement('a');
  a.href=url;a.download=name;
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),50000);
}
function fileContent(items,format){
  if(format==='json')return JSON.stringify(items,null,1);
  return '\uFEFF'+exportCSVRow(CSVFields)+items.map(exportCSV).join('');
}
function pairRows(records,unit){
  const list=[];
  for(const r of records)for(const [index,m] of (r.measurements||[]).entries()){
    if(!matchesPair(r,m,unit))continue;
    const row={record_id:r.id,heading:r.title,topic:r.topic,measure:m.name,unit:m.unit};
    for(const [i,v] of m.readings.entries()){
      const k='_'+(i+1);
      row['condition'+k]=r.comparison[i].label;
      for(const prop of ['relation','value','through','spread'])row[prop+k]=v[prop]??null;
      row['result'+k]=r.comparison[i].result;
    }
    Object.assign(row,{note:m.note||null,observation:r.observation,reference:r.reference,location:r.location,url:r.source.url,measure_no:index+1,result_basis:r.resultBasis,rank_group:m.rankGroup||null});
    list.push(row);
  }
  return list;
}
function pairContent(records,format){
  return format==='json'?JSON.stringify(records,null,1):'\uFEFF'+exportCSVRow(Object.keys(records[0]))+records.map(row=>exportCSVRow(Object.values(row))).join('');
}
const exportLimit=50000;
function exportDialog(fromSaved=false){
  const allSaved=fromSaved===true&&saved.size>0;
  if(searching)return;
  active=null;setHash('');
  const any=!!current.n;
  const many=mode==='refs'&&current.n>exportLimit;
  let list='';
  if(many)for(let start=0;start<current.n;start+=exportLimit)list+='<option value="'+start+'">Matches '+fmt(start+1)+'–'+fmt(Math.min(current.n,start+exportLimit))+'</option>';
  const selector='<select id="portion" aria-label="Range of matching references">'+list+'</select>';
  const radio=(id,title,checked)=>'<label><input type="radio" name="what" value="'+id+'"'+(checked?' checked':'')+'> '+title+'</label>';
  let h='<div class="content"><h2 id="modalTitle">Export records</h2><p class="note">Each record includes its source link. Choose JSON to reopen this list later from Saved.</p><fieldset><legend>Include</legend>';
  if(any)h+=radio('view',many?'A range of '+fmt(current.n)+' matches':fmt(current.n)+' matches in this view',!allSaved);
  if(many)h+=selector+'<p class="note">Large selections are divided into files of up to 50,000 references.</p>';
  const pairs=mode==='obs'?pairRows(localHits,current.q?.unit):[];
  if(pairs.length)h+=radio('pairs',fmt(pairs.length)+' pairs of measurements from these matches',false);
  if(saved.size)h+=radio('saved','All '+fmt(saved.size)+' saved items across the library',!any||allSaved);
  h+=radio('obs','All '+fmt(rows.length)+' edited observations',!any&&!saved.size);
  h+='</fieldset><div class="choice"><button class="filled" id="takeCSV">'+icon('download')+' CSV</button><button class="outline" id="takeJSON">'+icon('download')+' JSON</button></div>';
  h+='<p role="status" class="exportStatus"></p><hr><h3 class="subhead">Downloads</h3><p class="note">All 1,350 observations in catalog order. The audit contains the query list, source counts and screening summaries.</p><a class="downloadLink outline" href="./Example-15.csv" download>Observations CSV</a> <a class="downloadLink outline" href="./Example-15.json" download>Observations JSON</a> <a class="downloadLink outline" id="audit" href="./Search-audit.zip" download>Search audit</a></div>';
  show('Export &nbsp; / &nbsp; Example 15',h,'',true);
  const pick=()=>$('input[name="what"]:checked').value;
  for(const radio of document.querySelectorAll('input[name="what"]'))radio.onchange=()=>{if(many)$('#portion').disabled=pick()!=='view'};
  async function take(format){
    const both=[$('#takeCSV'),$('#takeJSON')],status=$('.exportStatus');
    const which=pick(),scope=which==='view'?mode:which;
    const start=which==='view'&&many?+$('#portion').value:0;
    let blob;
    both.forEach(b=>b.disabled=true);$('fieldset').disabled=true;
    try{
      if(which==='view'&&mode==='refs'){
        status.textContent='Reading reference files… Close this window to cancel.';
        const r=await request({action:'export',q:current.q,start,size:Math.min(current.n-start,exportLimit),format},
          (n,total)=>{status.textContent='Preparing '+fmt(n)+' of '+fmt(total)+' references…'});
        if(!exportJob||!status.isConnected||!dialog.open)return;
        blob=r.buffer;exportJob=0;
      }else if(which==='pairs'){
        blob=pairContent(pairs,format);
      }else{
        status.textContent='Assembling file…';
        const items=which==='saved'?[...saved.values()]:which==='obs'?rows:localHits;
        blob=fileContent(items,format);
      }
      const suffix=many&&which==='view'?'-'+(start+1)+'-'+Math.min(current.n,start+exportLimit):'';
      downloadFile(blob,'Example-15-'+scope+suffix+'.'+format,format==='csv'?'text/csv;charset=utf-8':'application/json');
      status.textContent='File prepared.';
    }catch(e){status.textContent=e.message==='cancelled'?'Export cancelled.':e.message}
    finally{
      if(status.isConnected){both.forEach(b=>b.disabled=false);$('fieldset').disabled=false}
    }
  }
  $('#takeCSV').onclick=()=>take('csv');$('#takeJSON').onclick=()=>take('json');
}

function stopRestore(){
  if(restoreJob){engine?.({action:'stopRestore',id:restoreJob});restoreJob=0}
}
function restoreDialog(){
  stopRestore();
  active=null;setHash('');
  show('Saved items','<div class="content"><h2 id="modalTitle">Restore a reading list</h2>'+
    '<p class="note">Choose a JSON export from Example 15. The file stays on this device. The reader matches each ID to the current edition. Existing bookmarks stay in place.</p>'+
    '<label class="listPicker">Reading list<input type="file" accept=".json,application/json" id="inputList"></label>'+
    '<p id="listStatus" role="status" class="note">Choose a file to preview the list.</p>'+
    '<div id="listReview"></div><div class="row"><button class="outline" id="stopList">Cancel</button><button id="addList" class="filled" disabled>Add to Saved</button></div></div>','',true);
  const input=$('#inputList'),status=$('#listStatus'),add=$('#addList');
  const review=$('#listReview');
  let token=0,ready=[];
  $('#stopList').onclick=()=>dialog.close();
  input.onchange=async()=>{
    stopRestore();ready=[];add.disabled=true;review.replaceChildren();
    const file=input.files[0],version=++token;
    const currentList=()=>version===token&&status.isConnected&&dialog.open;
    if(!file){status.textContent='Choose a file to preview the list.';return}
    if(file.size>128*1024*1024){status.textContent='This list is over 128 MB. Choose a smaller export.';return}
    status.textContent='Reading the list…';
    try{
      let parsed;
      try{parsed=JSON.parse((await file.text()).replace(/^\uFEFF/,''))}
      catch{throw Error('This file could not be read as JSON. Use a JSON export from Example 15.')}
      if(!currentList())return;
      const items=Array.isArray(parsed)?parsed:parsed?.records;
      if(!Array.isArray(items))throw Error('Choose a list of records exported from Example 15.');
      const unique=new Map(),remoteKeys=[];
      let bad=0,missing=0,changed=0,repeated=0,present=0,revised=0;
      for(const v of items){
        const id=v?.id??v?.record_id;
        if(typeof id!=='string'||id.length>384||!(/^(E15-[0-9]{2,8}|[XS]-\S+)$/u.test(id))){bad++;continue}
        if(unique.has(id)){repeated++;continue}
        unique.set(id,v);
        if(id.startsWith('S-'))remoteKeys.push(id.slice(2));
      }
      if(!unique.size)throw Error('No Example 15 record IDs were found in this list.');
      if([...unique.keys()].some(k=>k.startsWith('X-')))await loadExcerpts();
      if(!currentList())return;
      const resolved=new Map();
      if(remoteKeys.length){
        status.textContent='Looking up references in the index…';
        const result=await request({action:'restore',keys:remoteKeys},(n,t)=>{
          if(currentList())status.textContent='Checking the index… '+fmt(n)+' of '+fmt(t)+' parts';
        });
        if(!currentList())return;
        restoreJob=0;
        for(const r of result.rows)resolved.set(r.id,r);
      }
      const matches=[],skipped=[],candidates=new Set();
      function skip(id,item,why){
        skipped.push(id+' · '+why);
        // Use the stable key from the excerpt ID only if the exported record
        // agrees. Look up the publication in our own, local source index.
        if(id.startsWith('X-')&&item.source?.key===id.slice(2))candidates.add(id.slice(2));
      }
      for(const [id,item] of unique){
        const r=obsMap.get(id)||excerptMap?.get(id)||resolved.get(id);
        if(!r){missing++;skip(id,item,'missing');continue}
        const oldKey=item.source?.key;
        if((oldKey&&r.source.key&&oldKey!==r.source.key)||
          (id.startsWith('X-')&&item.title!==r.title)){changed++;skip(id,item,'changed');continue}
        if(saved.has(id)){present++;continue}
        if(id.startsWith('E15-')&&item.observation&&item.observation!==r.observation)revised++;
        matches.push(r);
      }
      ready=matches;add.disabled=!ready.length;
      const msg=[fmt(ready.length)+' ready to add'];
      for(const [n,label] of [[present,'already saved'],[repeated,'duplicates'],[missing,'missing from this edition'],[changed,'changed references or excerpts skipped'],[bad,'invalid rows skipped'],[revised,'with revised wording']]){
        if(n)msg.push(fmt(n)+' '+label);
      }
      status.textContent=msg.join(' · ')+'.';
      if(!skipped.length)return;
      review.innerHTML='<details><summary>See skipped IDs</summary><textarea aria-label="Skipped items and reasons" readonly spellcheck="false" wrap="soft"></textarea></details>';
      const ids=review.querySelector('textarea');
      ids.rows=Math.min(6,skipped.length+1);ids.value=skipped.join('\n');
      if(!candidates.size)return;
      const existing=new Set([...matches.map(x=>x.id),...saved.keys()]);
      const wanted=[...candidates].filter(k=>!existing.has('S-'+k));
      if(!wanted.length)return;
      review.insertAdjacentHTML('beforeend','<p class="note">A passage can change or leave the selection while its reference stays in the index. You can save the reference separately.</p>'+
       '<button id="findSources" class="outline">Find sources for skipped excerpts</button><p class="note" id="sourceStatus" role="status"></p>');
      const find=$('#findSources'),message=$('#sourceStatus');
      find.onclick=async()=>{
        find.disabled=true;message.textContent='Checking the source index…';
        try{
          const result=await request({action:'restore',keys:wanted},(n,t)=>{
            if(currentList())message.textContent='Checking '+fmt(n)+' of '+fmt(t)+' parts…';
          });
          if(!currentList())return;
          restoreJob=0;
          const found=new Map(result.rows.map(r=>[r.source.key,r]));
          const refs=wanted.filter(k=>found.has(k)).map(k=>found.get(k));
          find.hidden=true;
          message.textContent=fmt(refs.length)+' of '+fmt(wanted.length)+' additional references found. The skipped passages stay out of Saved.';
          if(!refs.length)return;
          const label=document.createElement('label'),check=document.createElement('input');
          check.type='checkbox';check.id='includeSources';
          label.append(check,' Also add '+fmt(refs.length)+(refs.length===1?' source reference':' source references'));
          review.append(label);
          check.onchange=()=>{ready=check.checked?matches.concat(refs):matches;add.disabled=!ready.length};
          check.focus({preventScroll:true});
        }catch(e){
          if(!currentList()||e.message==='cancelled')return;
          stopRestore();find.disabled=false;
          message.textContent='The index could not be opened. Check your connection and retry.';
        }
      };
    }catch(e){
      if(!currentList()||e.message==='cancelled')return;
      stopRestore();status.textContent=e.message||'The reading list could not be opened.';
    }
  };
  add.onclick=()=>{
    if(!ready.length||add.disabled)return;
    for(const r of ready)if(!saved.has(r.id))saved.set(r.id,r);
    $('.counter').textContent=fmt(saved.size);
    switchTo('saved',true);
  };
}


$('#hotkeys').onchange=e=>{
  $('.commands').hidden=!e.target.checked;
  if(e.target.checked)$('#q').setAttribute('aria-keyshortcuts','/');
  else $('#q').removeAttribute('aria-keyshortcuts');
};
initialize();
