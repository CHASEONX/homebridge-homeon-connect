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
  const command={op:'write',id:'a',field:'power',value:1};
  for(const patch of [{id:'b'},{field:'brightness'},{value:2},{op:'roster'},{op:'invite'},{op:'revoke',id}]){
    await assert.rejects(app({...command,...patch},guest));
  }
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
  assert.equal(changes,1);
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
  await app({op:'revoke',id},owner);
  await assert.rejects(app({op:'claim',key:make()},abandoned.code));
  assert.equal((await app({op:'claim',key:make()},second.code)).role,'guest');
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
