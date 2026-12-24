// Only called for the newly installed, separately marked restart instance.
export async function seedRestartSamples(db, actorId) {
  if(process.env.SMILE_VERIFICATION_MODE!=='1')throw new Error('確認専用の環境で実行してください');
  const {createParticipant}=await import('../lib/db.ts');
  const {createReceiptStore}=await import('../lib/receipts.ts');
  const {createSocietyMemberStore}=await import('../lib/society-members.ts');
  return db.transaction(()=>{
    db.exec('CREATE TABLE IF NOT EXISTS review_restart_samples(version INTEGER PRIMARY KEY,created_at TEXT NOT NULL)');
    if(db.prepare('SELECT version FROM review_restart_samples WHERE version=1').get())return false;
    const samples=db.prepare('SELECT event_ids_json FROM verification_samples WHERE version=1').get();
    if(!samples)throw new Error('確認用サンプルが準備されていません');
    const eventId=JSON.parse(samples.event_ids_json)[0];
    if(!db.prepare('SELECT id FROM seminars WHERE id=?').get(eventId))throw new Error('確認用イベントがありません');
    // Refuse to add a restart fixture on top of a separately used database.
    if(db.prepare('SELECT count(*) AS n FROM participants').get().n!==3||db.prepare('SELECT count(*) AS n FROM participant_receipts').get().n!==0)throw new Error('入力済みのデータがあるため、再開用サンプルは追加しません');
    const person=createParticipant({seminar_id:eventId,name:'【架空】請求額と入金額の確認用',receipt_name:'',role:'dentist',email:'invoice@example.invalid',phone:'',amount_due:8000,paid_amount:8800,payment_status:'paid',payment_method:'bank_transfer',attended:false,receipt_number:'RESTART-20261209-1',notes:'再開時に新しく作った架空サンプル。請求8000円・入金8800円・過入金800円。'},actorId);
    createReceiptStore(db).issue(eventId,person.id,actorId);
    createParticipant({seminar_id:eventId,name:'【架空】資料案内の確認用',receipt_name:'',role:'dentist',email:'materials@example.invalid',phone:'',amount_due:8000,paid_amount:8000,payment_status:'paid',payment_method:'bank_transfer',attended:false,receipt_number:'',notes:'全員選択を確認するための新しい架空サンプル。'},actorId);
    // Stop the normal directory's real-name defaults only in this new fixture.
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='society_members'").get())throw new Error('研究会名簿が既にあるため、再開用サンプルは追加しません');
    db.exec('CREATE TABLE IF NOT EXISTS society_directory_seed(id INTEGER PRIMARY KEY CHECK(id=1)); INSERT OR IGNORE INTO society_directory_seed(id) VALUES(1)');
    const members=createSocietyMemberStore(db);
    members.save({name:'【架空】講師A',role:'SOCIETY_LECTURER',active:true},actorId);
    members.save({name:'【架空】サポートA',role:'SOCIETY_SUPPORT',active:true},actorId);
    db.prepare('INSERT INTO review_restart_samples(version,created_at) VALUES(1,?)').run(new Date().toISOString());
    return true;
  }).immediate();
}
