import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {orderDetails} from '../../tools/hubrise-kds/order-details.mjs';
const db=new PGlite();
const tenant='94f97f02-70ec-445a-87a4-b51c0956d193',location='a0ba64ac-e268-44d3-8345-fce8d24999b6';
const owner='20000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000002';
const state='30000000-0000-4000-8000-000000000001';
before(async()=>{
 await db.exec('create role anon;create role authenticated;create role service_role;');
 await db.exec(await readFile(new URL('../../tools/hubrise-kds/sql/luton-market.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../drizzle/migrations/0010_luton_hubrise_managed_connection.sql',import.meta.url),'utf8'));
 await db.exec('set role service_role');
});
after(()=>db.close());
const grant=async(op,arg={},actor=owner,scope=tenant)=>(await db.query(
 'select public.mealdeck_luton_hubrise_grant($1,$2,$3,$4,$5) as result',
 [scope,location,op,actor,JSON.stringify(arg)])).rows[0].result;
const market=async(op,arg,actor=null)=>(await db.query(
 'select public.mealdeck_luton_market($1,$2,$3,$4,$5,$6) as result',
 [tenant,location,'175yq-0',op,JSON.stringify(arg),actor])).rows[0].result;
test('durable grant requires scope, owner actor and single-use exchange, then locks before revoke',async()=>{
 await assert.rejects(grant('begin',{state},null),/owner/);
 await assert.rejects(grant('get',{},owner,other),/scope/);
 assert.equal((await grant('get')).phase,'disconnected');
 assert.equal(await grant('begin',{state}),true);
 assert.equal(await grant('begin',{state},other),false);
 assert.equal(await grant('claim',{state},other),false);
 assert.equal(await grant('claim',{state}),true);
 assert.equal(await grant('claim',{state}),false);
 assert.equal(await grant('save',{state,cipher:'token.plain'},other),false);
 assert.equal(await grant('save',{state,cipher:'abc=.def='}),true);
 assert.equal((await grant('get')).phase,'connected');
 assert.equal((await grant('revoke_claim')).phase,'revoking');
 assert.equal(await grant('revoke_claim'),false);
 assert.equal(await grant('revoked',{cipher:'other'}),false);
 assert.equal(await grant('revoked',{cipher:'abc=.def='}),true);
 assert.deepEqual(await grant('get'),{phase:'disconnected',cipher:null});
});
test('authenticated browser role cannot read tokens or invoke grant RPC',async()=>{
 await db.exec('reset role;set role authenticated');
 await assert.rejects(grant('get'),/permission denied/);
 await assert.rejects(db.query('select * from mealdeck_private.luton_hubrise_grant'),/permission denied/);
 await db.exec('reset role;set role service_role');
});
test('authoritative repeating identity maps to one private record, guest/conflict remain unlinked',async()=>{
 const customers=[{id:'same'},{id:'same'},{id:'different'},{id:null,first_name:'Same'},{id:'same',anonymised:true}];
 for(let i=0;i<customers.length;i++){
  const ticket={id:'customer-'+i,status:'new',channel:'Just Eat',details:orderDetails({customer:customers[i]})};
  assert.equal(await market('record',{ticket,event:'customer-event-'+i,at:new Date().toISOString()}),true);
 }
 const rows=await market('list',{},owner);
 const results=customers.map((_,i)=>rows.find(r=>r.id==='customer-'+i).details.customerAssociation);
 assert.ok(results[0]);assert.equal(results[0],results[1]);assert.notEqual(results[0],results[2]);
 assert.equal(results[3],undefined);assert.equal(results[4],undefined);
 await db.exec('reset role');
 const count=await db.query('select count(*)::int as n from mealdeck_private.luton_hubrise_customers');
 assert.equal(count.rows[0].n,2);
 await db.exec('set role service_role');
});
