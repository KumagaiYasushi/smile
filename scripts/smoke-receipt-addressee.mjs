import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

export async function smokeReceiptAddressee(client,db){
  const json=async(...args)=>(await client.request(...args)).json();
  const extract=async response=>execFileSync('pdftotext',['-layout','-','-'],{input:Buffer.from(await response.arrayBuffer()),encoding:'utf8'}).replace(/\s+/g,'');
  for(const event_type of ['BASIC_COURSE','LECTURE','SEMINAR','OTHER']){
    const event=await json('/api/seminars','POST',{name:'架空の宛名訂正検証',event_type,occurrence_type:'SINGLE',dates:[]},201);
    try{
      const person=await json(`/api/seminars/${event.id}/participants`,'POST',{name:'架空参加者',receipt_name:'発行時の架空宛名',payment_method:'bank_transfer',payment_status:'paid',paid_amount:8800,amount_due:8000},201);
      const base=`/api/seminars/${event.id}/participants/${person.id}/receipt`;
      const original=(await json(base,'POST')).receipt;
      const names=['participants','participant_receipts','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','participant_waitlist_entries','seminars'];
      const snapshot=()=>Object.fromEntries(names.map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));
      const before=snapshot(),response=await client.request(base+'/addressee');
      assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).current_revision,0);
      for(const body of [{},{name:'',expected_revision:0},{name:'a\nb',expected_revision:0},{name:'a',expected_revision:'0'},{name:'a',expected_revision:0,amount:1}])await client.request(base+'/addressee','POST',body,400);
      await client.request(base+'/addressee','POST',{name:'宛名',expected_revision:0},403,{Origin:'https://foreign.invalid'});
      const saved=await json(base+'/addressee','POST',{name:'医療法人 架空会 御中',expected_revision:0});
      assert.equal(saved.revision,1);assert.equal(saved.changed,true);assert.equal(saved.history.current_name,'医療法人 架空会 御中');
      assert.deepEqual(await json(base),original);
      assert.deepEqual(await json(base,'POST'),{receipt:original,reused:true});
      await client.request(base+'/addressee','POST',{name:'競合する宛名',expected_revision:0},409);
      const same=await json(base+'/addressee','POST',{name:'医療法人 架空会 御中',expected_revision:1});assert.equal(same.changed,false);assert.equal(same.history.items.length,1);
      const pdf=await client.request(base+'/pdf?revision=1');assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.match(pdf.headers.get('content-disposition'),/-name-v1\.pdf/);assert.equal(pdf.headers.get('cache-control'),'no-store');
      const corrected=await extract(pdf);for(const text of ['医療法人架空会御中','宛名訂正第1版','8,800',original.receipt_number])assert.ok(corrected.includes(text),text);
      const originalText=await extract(await client.request(base+'/pdf'));assert.ok(originalText.includes('発行時の架空宛名'));assert.ok(!originalText.includes('宛名訂正第1版'));assert.ok(!originalText.includes('医療法人架空会御中'));
      for(const suffix of ['?revision=bad','?revision=-1','?revision=1&revision=2'])await client.request(base+'/pdf'+suffix,'GET',undefined,400);
      await client.request(base+'/pdf?revision=999','GET',undefined,404);
      await client.request(base+'/addressee?before=0','GET',undefined,400);
      await client.request(base+'/addressee?before=1&before=2','GET',undefined,400);
      await client.request(`/api/seminars/${event.id+99999}/participants/${person.id}/receipt/addressee`,'GET',undefined,404);
      await client.request(`/api/seminars/${event.id+99999}/participants/${person.id}/receipt/addressee`,'POST',{name:'宛名',expected_revision:1},404);
      for(const method of ['PATCH','DELETE'])await client.request(base+'/addressee',method,{},405);
      assert.deepEqual(snapshot(),before);
    }finally{await client.request(`/api/seminars/${event.id}`,'DELETE');}
  }
  console.log('PASS: receipt addressee revisions for four types, original snapshots/money/outbox preserved, versioned PDFs, no-op/concurrency/scope/auth/CSRF/input guards and read-only original retrieval');
}
