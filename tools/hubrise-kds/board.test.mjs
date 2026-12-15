import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {actions,label,simulationDriver} from './actions.mjs';
const source=readFileSync(new URL('./board.js',import.meta.url),'utf8').replace(/^import .*;/,'');
test('fixture board, lifecycle, marked print invocation and allowlisted event log',async()=>{
  class Element{
    children=[]; dataset={}; value=''; textContent='';
    get options(){return this.children}
    append(...items){this.children.push(...items)}
    replaceChildren(...items){this.children=items}
    add(x){this.append(x)}
    cloneNode(){return this}
    close(){} showModal(){} click(){return this.onclick?.()}
    classList={add(){},remove(){}};
  }
  const nodes=new Map(),getElementById=k=>{if(!nodes.has(k))nodes.set(k,new Element());return nodes.get(k)};
  getElementById('finished').checked=true;
  const document={body:new Element(),createElement:()=>new Element(),getElementById};
  let printed=0,log;
  const mock={mode:'fixture',orders:['Website','Just Eat','Uber Eats'].map((channel,n)=>({
    id:'sample-'+n,status:'new',channel,items:['1 × Example'],private:'do not export'}))};
  runInNewContext(source,{document,actions,label,simulationDriver,confirm:()=>true,
    Option:class {constructor(text,value){this.value=value}},
    fetch:async path=>{assert.equal(path,'/tickets');return {ok:true,json:async()=>mock}},
    URL:{createObjectURL(blob){log=blob;return 'blob:sample'}},Blob,
    setTimeout(){},setInterval(){},window:{print(){printed++}}});
  await new Promise(resolve=>setImmediate(resolve));
  const cards=()=>getElementById('cards').children;
  assert.equal(cards().length,3);
  const button=(el,name)=>el.children.find(c=>c.textContent===name).click();
  for(const next of ['Accepted','Preparing','Ready for collection','In delivery','Completed'])
    await button(cards()[0],next);
  await button(cards()[1],'Accepted');await button(cards()[1],'Cancelled');
  await button(cards()[2],'Test print preview');
  const dialog=document.body.children[0];
  assert.match(dialog.children[0].textContent,/DO NOT PREPARE/);
  button(dialog,'Print marked test receipt');
  assert.equal(printed,1);
  assert.match(readFileSync(new URL('./index.html',import.meta.url),'utf8'),/DEVELOPER TEST ONLY — DO NOT PREPARE/);
  getElementById('export').click();
  const exported=await log.text();
  assert(!exported.includes('do not export'));
  assert(!exported.includes('Example'));
  assert.equal(JSON.parse(exported).events.length,10);
});
