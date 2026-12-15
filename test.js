'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {controller,save}=require('./index');
const {normalize}=require('./devices');
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path'),os=require('node:os');
const make=()=>crypto.randomBytes(32).toString('hex');
const dir=t=>{const temp=fs.mkdtempSync(path.join(os.tmpdir(),'homeon-test-')); t.after(()=>fs.rmSync(temp,{recursive:true}));return temp};
test('allow only recognized services and bounded characteristics',()=>{
  const lamp={type:'Lightbulb',uniqueId:'1',serviceName:'Desk',serviceCharacteristics:[{type:'On',canWrite:true,perms:['pw'],value:true},{type:'Brightness',perms:['pr'],value:50}]};
  const parsed=normalize(lamp);
  assert.deepEqual(parsed.row.controls,['power']);
  assert.equal(parsed.actions.power(0).value,false);
  assert.equal(normalize({...lamp,type:'LockMechanism'}),undefined);
  assert.equal(normalize({...lamp,type:'CameraControl'}),undefined);
});
test('light color targets follow bulb bounds, step sizes and write permissions',()=>{
  const field=(type,value,extra={})=>({type,value,perms:['pr','pw'],canWrite:true,...extra});
  const lamp={type:'Lightbulb',uniqueId:'desk',serviceCharacteristics:[
    field('Hue',21),field('Saturation',55,{minStep:5}),
    field('ColorTemperature',300,{minValue:200,maxValue:400,minStep:10})
  ]};
  const {row,actions}=normalize(lamp);
  assert.deepEqual(row.controls,['hue','saturation','colorTemperature']);
  assert.deepEqual(actions.hue(320),{characteristicType:'Hue',value:320});
  assert.deepEqual(actions.colorTemperature(250),{characteristicType:'ColorTemperature',value:250});
  assert.throws(()=>actions.hue(361));
  assert.throws(()=>actions.saturation(53));
  assert.throws(()=>actions.colorTemperature(190));
  lamp.serviceCharacteristics[1].canWrite=false;
  delete lamp.serviceCharacteristics[2].maxValue;
  assert.deepEqual(normalize(lamp).row.controls,['hue']);
});

test('owner replacement, one use pairing, access, revocation and persistence',async t=>{
  let now=1000,changes=0;
  const root=dir(t);
  const source={read:async()=>({devices:[{id:'a',controls:['power','brightness']},{id:'b',controls:['power']}]}),write:async (id,field,value,check)=>{check();changes++}};
  const start=()=>controller(root,source,'Test',()=>now);
  let app=start();
  const owner=make(),guest=make(),ticket=make();
  const setup=()=>save(path.join(root,'pair.json'),{hash:crypto.createHash('sha256').update(ticket).digest('hex'),expires:now+5000});
  setup();
  await app({op:'claim',key:owner},ticket);
  await assert.rejects(app({op:'claim',key:make()},ticket));
  const rule={name:'Visitor',start:1001,end:3000,grants:{a:['power']}};
  const invite=await app({op:'invite',...rule},owner);
  const pending=await app({op:'claim',key:guest},invite.code);
  await assert.rejects(app({op:'claim',key:make()},invite.code));
  assert.equal((await app({op:'page'},guest)).devices,undefined);
  const [row]=(await app({op:'roster'},owner)).guests;
  assert.equal(row.key,undefined);
  const id=row.id;
  await assert.rejects(app({op:'approve',id,digits:'incorrect'},owner));
  await app({op:'approve',id,digits:pending.digits},owner);
  await assert.rejects(app({op:'page'},guest));
  now++;
  app=start();
  assert.deepEqual((await app({op:'page'},guest)).devices,[{id:'a',controls:['power']}]);
  assert.equal((await app({op:'page'},guest)).showActivity,true);
  await assert.rejects(app({op:'page',showActivity:false},guest));
  await assert.rejects(app({op:'page',showActivity:'false'},owner));
  await app({op:'page',showActivity:false},owner);
  app=start();
  assert.equal((await app({op:'page'},guest)).showActivity,false);
  await app({op:'page',showActivity:true},owner);
  assert.equal((await app({op:'page'},guest)).showActivity,true);
  const command={op:'write',id:'a',field:'power',value:1};
  for(const patch of [{id:'b'},{field:'brightness'},{value:2},{op:'roster'},{op:'invite'},{op:'revoke',id}]){
    await assert.rejects(app({...command,...patch},guest));
  }
  await app({...command,field:'hue',value:15},owner);
  await assert.rejects(app({...command,field:'hue',value:15},guest));
  await assert.rejects(app({...command,field:'saturation',value:101},owner));
  await assert.rejects(app({...command,field:'colorTemperature',value:0},owner));
  await assert.rejects(app({op:'invite',...rule,grants:{a:['hue']}},owner));
  await app(command,guest);
  await app({op:'pause',id,paused:true},owner);
  await assert.rejects(app(command,guest));
  await app({op:'pause',id,paused:false},owner);
  await app({op:'edit',id,...rule,grants:{a:[]}},owner);
  await assert.rejects(app(command,guest));
  assert.deepEqual((await app({op:'page'},guest)).devices[0].controls,[]);
  now=3000;
  await assert.rejects(app({op:'page'},guest));
  await app({op:'revoke',id},owner);
  assert.deepEqual((await start()({op:'roster'},owner)).guests,[]);
  assert.equal(changes,2);
  setup(); await app({op:'claim',key:make()},ticket);
  await assert.rejects(app({op:'roster'},owner));
  assert.ok(!fs.readFileSync(path.join(root,'grants.json'),'utf8').includes(guest));
});
test('TLS server uses the pinned certificate and refuses unauthenticated requests',async t=>{
  const root=path.join(dir(t),'homeon');
  const server=require('./index').serve(root,{address:'127.0.0.1',port:40000+crypto.randomInt(20000)});
  await require('node:events').once(server,'listening');
  t.after(()=>server.close());
  const endpoint=JSON.parse(fs.readFileSync(path.join(root,'endpoint.json')));
  const pair=require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'pair.js'),path.dirname(root)],{encoding:'utf8'});
  assert.ok(pair.includes(endpoint.pin));
  const request=auth=>new Promise((resolve,reject)=>{
    const req=require('node:https').request({host:'127.0.0.1',port:endpoint.port,path:'/v1',method:'POST',headers:{'x-homeon':auth},ca:fs.readFileSync(path.join(root,'tls.pem')),checkServerIdentity:(_,cert)=>{assert.equal(cert.fingerprint256.replaceAll(':','').toLowerCase(),endpoint.pin)}},res=>{res.resume();resolve(res.statusCode)});
    req.on('error',reject);req.end(JSON.stringify({op:'claim',key:make()}));
  });
  assert.equal(await request(make()),403);
  assert.equal(await request(pair.split('\n')[1].split('|')[4]),200);
});
test('loopback Homebridge adapter filters hazardous services and verifies writes',async t=>{
  const calls=[];
  const service={uniqueId:'L1',type:'Lightbulb',serviceName:'Studio',serviceCharacteristics:[{type:'On',perms:['pr','pw'],value:0,canWrite:true}]};
  const stub=require('node:http').createServer(async(req,res)=>{
    let body='';for await(const data of req)body+=data;
    if(req.url==='/api/auth/login')return res.end(JSON.stringify({access_token:'fixture'}));
    if(req.headers.authorization!=='Bearer fixture'){res.writeHead(403);return res.end()}
    if(req.method==='PUT'){calls.push([req.url,JSON.parse(body)]);return res.end('{}')}
    res.end(JSON.stringify([service,{...service,type:'LockMechanism',uniqueId:'deny'}]));
  }).listen(0,'127.0.0.1');
  await require('node:events').once(stub,'listening');
  t.after(()=>stub.close());
  process.env.HOMEON_UI_USER='test';
  process.env.HOMEON_UI_PASSWORD='test';
  const src=require('./devices').devices({useUI:true,uiPort:stub.address().port});
  const rows=await src.read();
  assert.equal(rows.devices.length,1);
  const id=rows.devices[0].id;
  await assert.rejects(src.write(id,'brightness',42,()=>{}));
  await assert.rejects(src.write(id,'power',1,()=>{throw Error()}));
  await src.write(id,'power',1,()=>{});
  assert.deepEqual(calls,[['/api/accessories/L1',{characteristicType:'On',value:true}]]);
  service.serviceCharacteristics[0].status=-70402;
  const [offline]=(await src.read()).devices;
  assert.equal(offline.id,id);
  assert.equal(offline.name,'Studio');
  assert.equal(offline.offline,true);
  assert.deepEqual(offline.values,{});
  assert.deepEqual(offline.controls,[]);
  await assert.rejects(src.write(id,'power',1,()=>{}));
  service.serviceCharacteristics.push({type:'Brightness',value:42});
  const [partial]=(await src.read()).devices;
  assert.equal(partial.id,id);
  assert.ok(!partial.offline);
  assert.deepEqual(partial.values,{brightness:42});
});

test('a configured climate device retains its name when no reading is available',async t=>{
  const key=process.env.HOMEON_SENSIBO_KEY;
  delete process.env.HOMEON_SENSIBO_KEY;
  t.after(()=>{if(key!==undefined)process.env.HOMEON_SENSIBO_KEY=key});
  const src=require('./devices').devices({sensibo:[{pod:'test-unit',room:'Den',name:'Den AC'}]});
  const {devices:[unit],errors}=await src.read();
  assert.equal(unit.offline,true);
  assert.equal(unit.name,'Den AC');
  assert.deepEqual(unit.controls,[]);
  assert.deepEqual(errors,['Den AC is unavailable.']);
});

test('manager can revoke a single invitation before a phone has claimed it',async t=>{
  const root=dir(t);
  const app=controller(root,{},'House');
  const ticket=make(),owner=make();
  save(path.join(root,'pair.json'),{hash:crypto.createHash('sha256').update(ticket).digest('hex'),expires:Date.now()+50000});
  await app({op:'claim',key:owner},ticket);
  const rule={op:'invite',name:'Visitor',grants:{light:['power']}};
  const abandoned=await app(rule,owner);
  const second=await app(rule,owner);
  const roster=await app({op:'roster'},owner);
  assert.equal(roster.guests.length,2);
  assert.ok(roster.guests[0].pendingInvite);
  assert.ok(!JSON.stringify(roster).includes(abandoned.code));
  const id=roster.guests[0].id;
  assert.equal(id,abandoned.id);
  await app({op:'revoke',id},owner);
  await assert.rejects(app({op:'claim',key:make()},abandoned.code));
  assert.equal((await app({op:'claim',key:make()},second.code)).role,'guest');
});

test('each QR is bound to one visitor, one policy and one phone, even after regeneration',async t=>{
  const root=dir(t),owner=make(),ticket=make(),maya=make(),sam=make();
  let now=2000;
  const source={read:async()=>({devices:['desk','ac','new'].map(id=>({id,controls:['power','target']}))})};
  const app=controller(root,source,'Test',()=>now);
  save(path.join(root,'pair.json'),{hash:crypto.createHash('sha256').update(ticket).digest('hex'),expires:now+1000});
  await app({op:'claim',role:'owner',key:owner},ticket);
  const first=await app({op:'invite',name:'Maya',grants:{desk:['power']}},owner);
  const other=await app({op:'invite',name:'Sam',grants:{ac:[]},end:100000},owner);
  const claim=key=>({op:'claim',role:'guest',key});
  const renew={op:'renewInvite',id:first.id,name:'Changed',grants:{new:['power']}};
  now+=1000;
  const next=await app(renew,owner);
  assert.equal(next.id,first.id);
  assert.notEqual(next.code,first.code);
  assert.equal(next.until,now+900000);
  const pending=(await app({op:'roster'},owner)).guests;
  assert.equal(pending.find(row=>row.id===next.id).until,next.until);
  assert.ok(!JSON.stringify(pending).includes(next.code));
  await assert.rejects(app(claim(maya),first.code));
  await assert.rejects(app({...claim(maya),role:'device'},next.code));
  const a=await app(claim(maya),next.code);
  assert.equal(a.guestName,'Maya');
  await assert.rejects(app(claim(sam),next.code));
  await assert.rejects(app(renew,owner));
  await assert.rejects(app({op:'renewInvite',id:other.id},maya));
  const b=await app(claim(sam),other.code);
  assert.equal(b.guestName,'Sam');
  assert.equal(b.until,100000);
  for(const [id,digits] of [[next.id,a.digits],[other.id,b.digits]])await app({op:'approve',id,digits},owner);
  assert.deepEqual((await app({op:'page'},maya)).devices,[{id:'desk',controls:['power']}]);
  assert.deepEqual((await app({op:'page'},sam)).devices,[{id:'ac',controls:[]}]);
  await assert.rejects(app({op:'write',id:'ac',field:'power',value:1},sam));
  await assert.rejects(app({op:'write',id:'desk',field:'power',value:1},sam));
  const expiring=await app({op:'invite',name:'Short visit',grants:{desk:[]},end:now+500},owner);
  now+=500;
  await assert.rejects(app(claim(make()),expiring.code));
  await assert.rejects(app({op:'renewInvite',id:expiring.id},owner));
  await app({op:'revoke',id:first.id},owner);
  await assert.rejects(app({op:'page'},maya));
  assert.equal((await app({op:'page'},sam)).devices.length,1);
});

test('a waiting guest may withdraw only their own request and only before approval',async t=>{
  const root=dir(t);
  const app=controller(root,{},'House');
  const owner=make(),ticket=make(),phone=make(),other=make();
  save(path.join(root,'pair.json'),{hash:crypto.createHash('sha256').update(ticket).digest('hex'),expires:Date.now()+50000});
  await app({op:'claim',key:owner},ticket);
  const invite=async key=>{
    const {code,id}=await app({op:'invite',name:'Visitor',grants:{lamp:['power']}},owner);
    const {digits}=await app({op:'claim',key},code);
    return {id,digits};
  };
  const first=await invite(phone),second=await invite(other);
  await assert.rejects(app({op:'withdraw',id:second.id},phone));
  await assert.rejects(app({op:'withdraw'},owner));
  await app({op:'withdraw'},phone);
  await assert.rejects(app({op:'approve',...first},owner));
  await assert.rejects(app({op:'page'},phone));
  await app({op:'approve',...second},owner);
  await assert.rejects(app({op:'withdraw'},other));
  assert.deepEqual((await app({op:'roster'},owner)).guests.map(g=>g.id),[second.id]);
});

test('separate heater and cooler controls constrain writes to device limits',()=>{
  const unit=normalize({type:'HeaterCooler',uniqueId:'heater',serviceCharacteristics:[
    {type:'CoolingThresholdTemperature',value:23,perms:['pw'],canWrite:true,minValue:18,maxValue:28,minStep:2},
    {type:'HeatingThresholdTemperature',value:22,perms:['pr']},
    {type:'TargetHeaterCoolerState',value:2,perms:['pw'],canWrite:true,validValues:[1,2]}
  ]});
  assert.deepEqual(unit.row.controls,['cool','acMode']);
  assert.deepEqual(unit.row.options.cool,[18,20,22,24,26,28]);
  assert.throws(()=>unit.actions.cool(23));
  assert.throws(()=>unit.actions.acMode(0));
  assert.equal(unit.actions.cool(24).characteristicType,'CoolingThresholdTemperature');
});

test('approved dashboards have independent credentials, private profiles and no manager privileges',async t=>{
  const root=dir(t),owner=make(),tablet=make(),guest=make();
  let now=1000,finish;
  const source={read:async()=>({devices:[{id:'lamp',controls:['power']}],errors:[]}),
    write:async(id,field,value,check)=>{await new Promise(resolve=>{finish=resolve});check()}};
  const start=()=>controller(root,source,'House',()=>now);
  let app=start();
  async function setup(key){
    const ticket=make();
    save(path.join(root,'pair.json'),{hash:crypto.createHash('sha256').update(ticket).digest('hex'),expires:now+1000});
    await assert.rejects(app({op:'claim',role:'device',key},ticket));
    await app({op:'claim',role:'owner',key},ticket);
  }
  await setup(owner);
  const publish={op:'publish',bytes:crypto.randomBytes(90000),invite:true,envelope:crypto.randomBytes(60).toString('base64')};
  await assert.rejects(app({...publish,envelope:'wrong'},owner));
  const claim={op:'claim',key:tablet,role:'device',name:'Kitchen iPad',kind:'iPad'};
  const members={op:'members',kind:'iPhone'};
  const expired=await app(publish,owner);
  now+=900001;
  await assert.rejects(app(claim,expired.code));
  const cancel=await app(publish,owner);
  await app({op:'removeDevice',id:cancel.id},owner);
  await assert.rejects(app(claim,cancel.code));
  const {code,id,profileID}=await app(publish,owner);
  const download={op:'download',id:profileID};
  await assert.rejects(app({...claim,role:'guest'},code));
  await assert.rejects(app({op:'revoke',id},owner));
  const {digits}=await app(claim,code);
  await assert.rejects(app({...claim,key:make()},code));
  assert.equal((await app(members,tablet)).digits,digits);
  assert.ok(!JSON.stringify(await app(members,tablet)).includes(publish.envelope));
  assert.equal((await app(members,tablet)).profileID,undefined);
  assert.deepEqual((await app({op:'roster'},owner)).guests,[]);
  const pending=await app(members,owner);
  assert.equal(pending.members[1].digits,digits);
  assert.equal(pending.members[1].name,'Kitchen iPad');
  assert.ok(!JSON.stringify(pending).includes(tablet));
  assert.ok(!JSON.stringify(pending).includes(publish.envelope));
  const write={op:'write',field:'power',id:'lamp',value:1};
  const approval={op:'approveDevice',id,digits};
  const theme={op:'theme',theme:make()};
  for(const op of [download,write,theme,approval,{op:'page'},publish])await assert.rejects(app(op,tablet));
  await assert.rejects(app({...approval,digits:'wrong'},owner));
  await app(approval,owner);
  await assert.rejects(app(approval,owner));
  await app({op:'renameDevice',id,name:'Wall'},owner);
  await app(theme,tablet);
  app=start();
  assert.equal((await app(members,tablet)).members[1].name,'Wall');
  assert.equal((await app(members,tablet)).selfID,id);
  assert.equal((await app(members,tablet)).envelope,publish.envelope);
  assert.equal((await app({op:'page'},tablet)).devices.length,1);
  assert.equal((await app(members,tablet)).envelope,undefined);
  assert.equal((await app({op:'page'},owner)).theme,theme.theme);
  assert.deepEqual(await app(download,tablet),publish.bytes);
  const rule={op:'invite',name:'Visitor',grants:{lamp:[]}};
  for(const op of [rule,{op:'page',showActivity:false},{op:'roster'},publish,{op:'removeDevice',id}]){
    await assert.rejects(app(op,tablet));
  }
  const visit=await app(rule,owner);
  const request=await app({op:'claim',key:guest},visit.code);
  await app({op:'approve',id:visit.id,digits:request.digits},owner);
  for(const op of [download,members,theme,publish,approval])await assert.rejects(app(op,guest));
  const page=await app({op:'page'},guest);
  assert.equal(page.profileID,undefined);
  assert.equal(page.theme,undefined);
  const inflight=app(write,tablet);
  await app({op:'removeDevice',id},owner);
  finish();
  await assert.rejects(inflight);
  await assert.rejects(app(download,tablet));
  assert.ok(!fs.existsSync(path.join(root,'profile.bin')));
  const another=await app(publish,owner);
  const next=await app(claim,another.code);
  await app({...approval,id:another.id,digits:next.digits},owner);
  await app({op:'leaveDevice'},tablet);
  await assert.rejects(app(members,tablet));
  const third=await app(publish,owner);
  const last=await app(claim,third.code);
  await app({...approval,id:third.id,digits:last.digits},owner);
  await setup(make());
  await assert.rejects(app(members,tablet));
  assert.equal((await app({op:'page'},guest)).role,'guest');
  assert.ok(!fs.existsSync(path.join(root,'profile.bin')));
});
