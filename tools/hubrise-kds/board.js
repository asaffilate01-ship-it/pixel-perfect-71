import { actions, label, simulationDriver } from './actions.mjs';
const get = id => document.getElementById(id);
const node = (type,text) => {
  const el=document.createElement(type);
  el.textContent=text;
  return el;
};
let data, busy=false, stopped=false;
const events=[], last=new Map(), history=new Map();
async function api(path,method='GET',body){
  const response=await fetch(path,{method,body,headers:{'X-MealDeck-Mode':'developer','Content-Type':'text/plain'},cache:'no-store'});
  if(!response.ok)throw Error('Check connection');
  return response.json();
}
function record(order){
  if(last.get(order.id)===order.status)return;
  last.set(order.id,order.status);
  const previous=history.get(order.id)||[];
  const progress={new:'Order received',accepted:'Order accepted',in_preparation:'Kitchen preparing',awaiting_collection:'Ready for collection',in_delivery:'Courier collected',completed:'Delivered',cancelled:'Cancelled',rejected:'Rejected',delivery_failed:'Delivery failed'};
  const message=progress[order.status]||label[order.status]||order.status;
  history.set(order.id,[...previous,message]);
  events.push({time:new Date().toISOString(),id:order.id,status:order.status,mode:data.mode});
}
function draw(){
  get('cards').replaceChildren();
  if(!data?.orders)return;
  const rows=data.orders.filter(t=>(!get('filter').value||t.channel===get('filter').value)
    &&(get('finished').checked||actions[t.status]));
  get('info').textContent=rows.length+' shown · '+data.orders.length+' total · '+(data.mode==='fixture'?'Local samples':'Last 24 hours · refreshed '+data.time);
  for(const t of rows){
    const card=node('article','');
    card.dataset.stop=String(['cancelled','rejected','delivery_failed'].includes(t.status));
    card.append(node('small','TEST · '+t.channel+' · '+t.id),node('h2',label[t.status]||t.status));
    const list=node('ul','');
    for(const item of t.items)list.append(node('li',item));
    card.append(list);
    if(data.mode==='fixture')card.append(node('p',simulationDriver(t.channel)+' · simulated'));
    if(data.manage||data.mode==='fixture'){
      for(const next of actions[t.status]||[]){
        const b=node('button',label[next]);
        b.disabled=busy;
        b.onclick=async()=>{
          if(busy||stopped)return;
          if(['rejected','cancelled','delivery_failed'].includes(next)&&!confirm('Mark test '+t.id+' as '+label[next]+'?'))return;
          if(data.mode==='fixture'){t.status=next;record(t);draw();return}
          await refresh('/status/'+t.id+'/'+t.status+'/'+next);
        };
        card.append(b);
      }
    }
    const tracking=node('details','');
    tracking.append(node('summary','Tracking and message previews'));
    for(const message of history.get(t.id)||[])tracking.append(node('p',message));
    card.append(tracking);
    const slip=node('button','Test print preview');
    slip.onclick=()=>{
      const dialog=node('dialog','');
      const close=node('button','Close');
      close.onclick=()=>dialog.close();
      dialog.append(node('h2','TEST ONLY · DO NOT PREPARE'),node('p',t.id+' · '+label[t.status]),list.cloneNode(true),close);
      const paper=node('button','Print marked test receipt');
      paper.onclick=()=>{
        dialog.close();
        card.classList.add('preview');
        try {window.print()} finally {card.classList.remove('preview')}
      };
      dialog.append(paper);
      document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
    };
    card.append(slip);
    get('cards').append(card);
  }
}
async function refresh(change){
  if(busy||stopped)return;
  busy=true;
  try{
    if(change){draw();await api(change,'POST')}
    if(data?.mode!=='fixture')data=await api('/tickets');
    if(stopped)return;
    get('login').hidden=data.mode!=='disconnected';
    get('notice').textContent='';
    if(!get('login').hidden){
      get('mode').textContent='Disconnected';
      get('auth').href=(await api('/authorize','POST')).url;
      get('info').textContent='';
      return;
    }
    get('mode').textContent=data.mode==='fixture'?'Offline samples':data.manage?'HubRise · test updates enabled':'HubRise · read only';
    data.time=new Date().toLocaleTimeString('en-GB');
    data.orders.forEach(record);
    const filter=get('filter'),old=filter.value;
    filter.replaceChildren(new Option('All orders',''));
    for(const name of new Set(data.orders.map(t=>t.channel)))filter.add(new Option(name,name));
    if([...filter.options].some(o=>o.value===old))filter.value=old;
  }catch{
    data=null;
    get('mode').textContent='Connection uncertain';
    get('info').textContent='';
    get('notice').textContent='Refresh to verify the latest status before retrying. Reload this page if the session expired.';
  }finally{busy=false;if(!stopped)draw()}
}
get('connect').onclick=async()=>{
  const code=get('code').value;get('code').value='';
  get('connect').disabled=true;
  try{await api('/connect','POST',code);await refresh()}
  catch{await refresh();get('notice').textContent='Connection failed. Open HubRise again for a new Luton developer code.'}
  finally{get('connect').disabled=false}
};
get('refresh').onclick=()=>refresh();
get('filter').onchange=get('finished').onchange=draw;
get('leave').onclick=async()=>{
  stopped=true;get('cards').replaceChildren();
  try{await api('/disconnect','POST');location.reload()}
  catch{get('notice').textContent='Stop the local server to clear the session.'}
};
get('export').onclick=()=>{
  const link=node('a','');
  link.href=URL.createObjectURL(new Blob([JSON.stringify({environment:'developer',events},null,2)],{type:'application/json'}));
  link.download='mealdeck-developer-events.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
refresh();
setInterval(()=>{if(data?.mode==='developer'&&!document.hidden)refresh()},20000);
