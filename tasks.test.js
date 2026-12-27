const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {readFileSync,mkdtempSync,rmSync} = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const app=require('./server');
const openDatabase=require('./database');
const {sessionKey}=require('./auth');
let server,url;
before(async()=>{server=app.listen(0,'127.0.0.1');await once(server,'listening');url='http://127.0.0.1:'+server.address().port;});
after(()=>server.close());
function fixture(t) {
 const db=openDatabase(':memory:');app.locals.db=db;t.after(()=>db.close());
 for(const id of [1,2,3,4]){
  db.prepare('INSERT INTO users VALUES (?,?,?)').run(id,`task${id}@example.org`,'fake');
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(sessionKey({headers:{cookie:'tack='+id}}),id,Date.now()+60000);
 }
 db.exec(`INSERT INTO boards VALUES(1,1,'Owner board'),(2,4,'Private board'),(3,2,'Other board');
 INSERT INTO lists VALUES(1,1,'Today',0),(2,1,'Later',1),(3,2,'Private',0),(4,3,'Other',0);
 INSERT INTO board_members(board_id,user_id,role,accepted) VALUES(1,2,'editor',1),(1,3,'viewer',1);
 INSERT INTO cards(id,list_id,title,position) VALUES(1,3,'Never visible',0),(2,4,'Other task',0);`);
 return db;
}
function request(user,route,method='GET',body) {return fetch(url+'/api/'+route,{method,headers:{cookie:'tack='+user,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}
async function taskCard(user=1) {const response=await request(user,'boards/1/lists/1/cards','POST',{title:'Prepare report',description:'Searchable detail',due_date:'2027-01-02',priority:'urgent',assignees:[1,2],labels:[{name:'Lab',color:'green'}],checklist:[{title:'Review',completed:true}]});assert.equal(response.status,201);return response.json();}
test('new task tables upgrade an existing SQLite database without rewriting cards',t=>{
 const folder=mkdtempSync(path.join(os.tmpdir(),'tack-legacy-'));t.after(()=>rmSync(folder,{recursive:true}));const file=path.join(folder,'legacy.sqlite');
 const old=new DatabaseSync(file);old.exec(readFileSync(path.join(__dirname,'schema.sql'),'utf8').split('-- Optional task attributes')[0]);
 old.exec("INSERT INTO users VALUES(1,'legacy@example.org','hash'); INSERT INTO boards VALUES(1,1,'Legacy'); INSERT INTO lists VALUES(1,1,'Now',0); INSERT INTO cards(id,list_id,title,position) VALUES(42,1,'Keep this',7)");old.close();
 const db=openDatabase(file);assert.deepEqual({...db.prepare('SELECT id,title,position FROM cards').get()},{id:42,title:'Keep this',position:7});db.exec("INSERT INTO card_task_details(card_id,priority) VALUES(42,'high')");db.close();
 const reopened=openDatabase(file);assert.equal(reopened.prepare('SELECT priority FROM card_task_details WHERE card_id=42').get().priority,'high');assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(),[]);reopened.close();
});
test('task views honor board access, assignments and calendar data; invalid priorities fail',async t=>{
 fixture(t);const card=await taskCard();assert.equal(card.priority,'urgent');
 assert.equal((await request(0,'tasks')).status,401);assert.equal((await request(1,'tasks?view=unknown')).status,400);
 assert.equal((await request(1,'boards/1/lists/1/cards','POST',{title:'Invalid',priority:'invalid'})).status,400);
 const all=await (await request(2,'tasks')).json();assert.deepEqual(all.map(c=>c.title).sort(),['Other task','Prepare report']);assert.equal(all.find(c=>c.id===card.id).description,'Searchable detail');
 const mine=await(await request(2,'tasks?view=mine')).json();assert.deepEqual(mine.map(c=>c.id),[card.id]);assert.deepEqual(await(await request(3,'tasks?view=mine')).json(),[]);
 assert.deepEqual((await(await request(1,'tasks?view=calendar')).json()).map(c=>c.id),[card.id]);
 assert.equal((await request(2,`boards/1/lists/1/cards/${card.id}`,'PATCH',{title:'Prepare report',priority:'low'})).status,200);
 assert.equal((await(await request(3,'boards/1/cards')).json())[0].priority,'low');
 assert.equal((await request(3,`boards/1/lists/1/cards/${card.id}`,'PATCH',{title:'Nope',priority:'high'})).status,403);
 assert.equal((await request(4,`boards/1/lists/1/cards/${card.id}`,'PATCH',{title:'Nope',priority:'high'})).status,404);
});
test('archive preserves metadata, excludes active counts/search/moves, restores in original list with permissions',async t=>{
 const db=fixture(t);const card=await taskCard();const prefix=`boards/1/lists/1/cards/${card.id}`;
 assert.equal((await request(3,prefix+'/archive','PATCH',{archived:true})).status,403);assert.equal((await request(4,prefix+'/archive','PATCH',{archived:true})).status,404);
 assert.equal((await request(1,`boards/1/lists/2/cards/${card.id}/archive`,'PATCH',{archived:true})).status,404);
 assert.equal((await request(1,prefix+'/archive','PATCH',{archived:'true'})).status,400);
 assert.equal((await request(2,prefix+'/archive','PATCH',{archived:true})).status,204);
 assert.deepEqual(await(await request(1,'boards/1/cards')).json(),[]);
 assert.equal((await(await request(1,'boards')).json())[0].card_count,0);
 assert.deepEqual(await(await request(1,'tasks?view=mine')).json(),[]);
 assert.deepEqual(await(await request(1,'tasks?view=calendar')).json(),[]);
 assert.ok(!(await(await request(1,'tasks')).json()).some(c=>c.id===card.id));
 const archived=await(await request(3,'tasks?view=archive')).json();assert.equal(archived[0].priority,'urgent');assert.deepEqual(archived[0].labels,[{name:'Lab',color:'green'}]);assert.equal(archived[0].assignees.length,2);
 assert.ok(!(await(await request(4,'tasks?view=archive')).json()).some(c=>c.id===card.id));
 assert.equal((await request(1,prefix,'PATCH',{title:'Archive bypass'})).status,404);
 assert.equal((await request(1,prefix+'/move','POST',{destination:2,before:null})).status,404);
 assert.equal((await request(1,prefix+'/duplicate','POST')).status,404);
 const second=await(await request(1,'boards/1/lists/1/cards','POST',{title:'New active'})).json();
 assert.equal((await request(1,prefix+'/archive','PATCH',{archived:false})).status,204);
 const cards=await(await request(1,'boards/1/cards')).json();assert.deepEqual(cards.map(c=>c.id),[second.id,card.id]);assert.equal(cards[1].priority,'urgent');assert.deepEqual(cards[1].checklist,[{title:'Review',completed:true}]);assert.deepEqual(cards[1].assignees,[1,2]);
 assert.deepEqual(await(await request(1,'tasks?view=archive')).json(),[]);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('card and board duplicate copy details without memberships, assignment, comments or archived history',async t=>{
 const db=fixture(t);const card=await taskCard();const prefix=`boards/1/lists/1/cards/${card.id}`;db.prepare('INSERT INTO comments(card_id,author_id,body) VALUES(?,?,?)').run(card.id,2,'Private discussion');
 assert.equal((await request(2,'boards/1/duplicate','POST')).status,403);assert.equal((await request(3,prefix+'/duplicate','POST')).status,403);assert.equal((await request(4,prefix+'/duplicate','POST')).status,404);
 const copy=await(await request(2,prefix+'/duplicate','POST')).json();assert.notEqual(copy.id,card.id);assert.equal(copy.title,'Prepare report (copy)');assert.equal(copy.priority,'urgent');assert.equal(copy.due_date,'2027-01-02');
 for(const table of ['card_assignments','comments','notifications']) assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE card_id=?`).get(copy.id).n,0);
 assert.equal(db.prepare('SELECT title FROM checklist_items WHERE card_id=?').get(copy.id).title,'Review');
 await request(1,`boards/1/lists/1/cards/${copy.id}/archive`,'PATCH',{archived:true});
 const board=await(await request(1,'boards/1/duplicate','POST')).json();assert.notEqual(board.id,1);assert.equal(board.title,'Owner board (copy)');
 assert.equal((await request(2,`boards/${board.id}`)).status,404);
 const copiedCards=await(await request(1,`boards/${board.id}/cards`)).json();assert.equal(copiedCards.length,1);assert.equal(copiedCards[0].title,card.title);assert.equal(copiedCards[0].priority,'urgent');assert.deepEqual(copiedCards[0].assignees,[]);assert.deepEqual(copiedCards[0].labels,[{name:'Lab',color:'green'}]);assert.deepEqual(copiedCards[0].checklist,[{title:'Review',completed:true}]);
 assert.deepEqual(await(await request(1,`boards/${board.id}/members`)).json(),[]);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('archive freezes files and comments, restore preserves them and logs task changes',async t=>{
 const db=fixture(t);const card=await taskCard();const prefix=`boards/1/lists/1/cards/${card.id}`;const comments=`boards/1/cards/${card.id}/comments`;const attachments=`boards/1/cards/${card.id}/attachments`;
 const comment=await(await request(2,comments,'POST',{body:'Keep this conversation'})).json();
 const upload=()=>fetch(url+'/api/'+attachments,{method:'POST',headers:{cookie:'tack=2','Content-Type':'application/octet-stream','X-Tack-Filename':'sample.txt'},body:Buffer.from('file bytes')});
 const uploaded=await upload();assert.equal(uploaded.status,201);const file=await uploaded.json();
 assert.equal((await request(2,prefix+'/archive','PATCH',{archived:true})).status,204);
 assert.equal((await request(2,comments,'POST',{body:'Not until restored'})).status,409);
 assert.equal((await request(2,comments+'/'+comment.id,'DELETE')).status,409);
 assert.equal((await upload()).status,409);
 assert.equal((await request(2,attachments+'/'+file.id,'DELETE')).status,409);
 assert.equal(await(await request(3,attachments+'/'+file.id)).text(),'file bytes');
 assert.equal((await(await request(3,comments)).json())[0].body,'Keep this conversation');
 assert.equal((await(await request(2,attachments)).json())[0].can_delete,false);
 assert.equal((await request(1,prefix+'/archive','PATCH',{archived:false})).status,204);
 const duplicated=await(await request(2,prefix+'/duplicate','POST')).json();
 assert.equal(db.prepare('SELECT count(*) n FROM card_attachments WHERE card_id=?').get(duplicated.id).n,0);
 assert.equal((await(await request(2,attachments)).json())[0].can_delete,true);
 const boardCopy=await(await request(1,'boards/1/duplicate','POST')).json();
 assert.ok((await(await request(1,`boards/${boardCopy.id}/activity`)).json()).some(row=>row.action==='Created board from copy'));
 const actions=(await(await request(3,'boards/1/activity')).json()).map(row=>row.action);
 for(const action of ['Archived card','Restored card','Duplicated card','Duplicated board']) assert.ok(actions.includes(action),action);
});
test('due date changes keep other details and honor permissions, dates and archive state',async t=>{
 const db=fixture(t);const card=await taskCard();const prefix=`boards/1/lists/1/cards/${card.id}`;const route=prefix+'/due-date';
 const read=async()=>(await(await request(1,'boards/1/cards')).json())[0];const original=await read();
 assert.equal((await request(2,route,'PATCH',{due_date:'2028-02-29'})).status,200);
 assert.deepEqual(await read(),{...original,due_date:'2028-02-29'});
 assert.deepEqual({...db.prepare('SELECT action,subject FROM board_activity ORDER BY id DESC LIMIT 1').get()},{action:'Changed due date',subject:'Prepare report → 2028-02-29'});
 for(const due_date of ['2027-02-29','tomorrow',null,undefined,5]) assert.equal((await request(1,route,'PATCH',{due_date})).status,400);
 assert.equal((await request(3,route,'PATCH',{due_date:'2027-01-05'})).status,403);
 assert.equal((await request(4,route,'PATCH',{due_date:'2027-01-05'})).status,404);
 assert.equal((await request(1,`boards/1/lists/2/cards/${card.id}/due-date`,'PATCH',{due_date:'2027-01-05'})).status,404);
 assert.equal((await read()).due_date,'2028-02-29');
 assert.equal((await request(1,prefix+'/archive','PATCH',{archived:true})).status,204);
 assert.equal((await request(1,route,'PATCH',{due_date:'2027-01-05'})).status,404);
 assert.equal(db.prepare('SELECT due_date FROM cards WHERE id=?').get(card.id).due_date,'2028-02-29');
});
