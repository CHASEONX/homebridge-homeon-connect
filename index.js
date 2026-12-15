'use strict';
const fs=require('node:fs');
const path=require('node:path');
const https=require('node:https');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {isIPv4}=require('node:net');
const {devices,colorLimits}=require('./devices');
const token=()=>crypto.randomBytes(32).toString('hex');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const local=ip=>isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);
const keyOK=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const profileLimit=48*1024*1024+28; // SettingsBackup plus AES-GCM nonce and tag
function demand(condition,error='Access denied'){if(!condition)throw Error(error)}
function save(file,data){
  const tmp=file+'.'+token();
  fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,file);
}
const limits={power:[0,1],brightness:[0,100],target:[16,30],mode:[0,3],acMode:[0,2],heat:[16,30],cool:[16,30]};
function controller(dir,source,house,now=Date.now){
  const file=path.join(dir,'grants.json');
  const profile=path.join(dir,'profile.bin');
  let state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{guests:[]};
  state.members??=[];
  const invites=new Map();
  const lastSeen=new Map();
  const commit=next=>{save(file,next);state=next};
  const validMember=m=>m.approved||m.until>now();
  const sharing=()=>state.members.some(validMember)||[...invites.values()].some(i=>i.device&&i.until>now());
  function prune(){
    for(const [key,invite] of invites)if(invite.until<=now())invites.delete(key);
    const current=state.members.filter(validMember);
    if(current.length!==state.members.length){
      for(const m of state.members)if(!validMember(m))lastSeen.delete(m.id);
      commit({...state,members:current});
    }
    if(state.profileID&&!sharing()){
      commit({...state,profileID:undefined,theme:undefined});
      fs.rmSync(profile,{force:true});
    }
  }
  function deviceName(value){
    demand(typeof value==='string'&&value.trim()&&value.length<=60&&!/[\x00-\x1f]/.test(value));
    return value.trim();
  }
  function deviceKind(value){
    demand(['iPad','iPhone','Mac'].includes(value));
    return value;
  }
  function invitation(details,id=crypto.randomUUID()){
    demand(invites.size<100);
    const code=token(),until=Math.min(now()+900000,details.rule?.end||Infinity);
    invites.set(hash(code),{...details,id,until});
    return {code,id,until};
  }
  const active=g=>g && g.approved && !g.paused && g.start<=now() && (!g.end || g.end>now());
  function policy(body){
    const {name,start=0,end=0,grants}=body;
    demand(typeof name==='string'&&name.trim().length>0&&name.length<=60);
    demand(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&(end===0||end>Math.max(now(),start)));
    demand(grants && typeof grants==='object' && !Array.isArray(grants) && Object.keys(grants).length);
    for(const [id,grant] of Object.entries(grants)){
      demand(/^[a-z0-9-]{1,90}$/.test(id)&&Array.isArray(grant)&&grant.every(v=>Object.hasOwn(limits,v)));
    }
    return {name:name.trim(),start,end,grants};
  }
  return async function request(body,auth) {
    demand(keyOK(auth));
    const who=hash(auth);
    const {op,id}=body;
    prune();
    if(op==='claim') {
      demand(keyOK(body.key) && hash(body.key)!==who);
      const key=hash(body.key);
      demand(key!==state.owner && !state.guests.some(g=>g.key===key)&&!state.members.some(m=>m.key===key));
      const setup=path.join(dir,'pair.json');
      if(fs.existsSync(setup)){
        const ticket=JSON.parse(fs.readFileSync(setup,'utf8'));
        if(ticket.hash===who && ticket.expires>now()){
          demand(body.role===undefined||body.role==='owner');
          fs.unlinkSync(setup);
          commit({owner:key,members:[],guests:state.guests.filter(g=>g.approved),showActivity:state.showActivity});
          invites.clear();
          lastSeen.clear();
          fs.rmSync(profile,{force:true});
          return {role:'owner',house};
        }
      }
      const invite=invites.get(who);
      demand(invite && invite.until>now());
      const digits=String(crypto.randomInt(100000,1000000));
      if(invite.device){
        demand(body.role==='device'&&state.profileID);
        const member={id:invite.id,key,digits,until:invite.until,approved:false,envelope:invite.envelope,
          name:deviceName(body.name),kind:deviceKind(body.kind)};
        commit({...state,members:[...state.members,member]});
        invites.delete(who);
        return {role:'device',digits,house,id:member.id,until:member.until};
      }
      demand(body.role===undefined||body.role==='guest');
      invites.delete(who);
      const guest={...invite.rule,id:invite.id,key,digits,until:invite.until,approved:false,paused:false};
      commit({...state,guests:[...state.guests.filter(g=>g.approved || g.until>now()),guest]});
      return {role:'guest',digits,house,guestName:guest.name,until:guest.until};
    }
    const owner=state.owner===who;
    const guest=()=>state.guests.find(g=>g.key===who);
    const member=()=>state.members.find(m=>m.key===who);
    const selfID=owner?'owner':member()?.id;
    const trusted=()=>state.owner===who||member()?.approved===true;
    if(selfID)lastSeen.set(selfID,now());
    const shared=()=>trusted() ? {profileID:state.profileID,theme:state.theme} : {};
    if(op==='members'){
      if(member()&&!member().approved)return {role:'device',digits:member().digits};
      demand(trusted());
      if(owner&&body.kind&&state.kind!==deviceKind(body.kind))commit({...state,kind:body.kind});
      const members=[{id:'owner',kind:state.kind,name:state.manager??state.kind??'Manager',approved:true},
        ...state.members.filter(m=>owner||m.approved).map(({key,envelope,...m})=>m)];
      if(owner)for(const i of invites.values()){
        if(i.device)members.push({id:i.id,name:'New device',approved:false,until:i.until});
      }
      for(const m of members)m.lastSeen=lastSeen.get(m.id);
      return {members,selfID,role:owner?'owner':'device',envelope:member()?.envelope,...shared()};
    }
    if(op==='leaveDevice'){
      demand(member()&&id===undefined);
      commit({...state,members:state.members.filter(m=>m.key!==who)});
      lastSeen.delete(selfID);
      prune();
      return {ok:true};
    }
    if(op==='removeDevice'||op==='approveDevice'||op==='renameDevice'){
      demand(owner);
      if(op==='renameDevice'&&id==='owner'){
        commit({...state,manager:deviceName(body.name)});
        return {ok:true};
      }
      if(op==='removeDevice')for(const [key,i] of invites){
        if(i.device&&i.id===id){invites.delete(key);prune();return {ok:true}}
      }
      const target=state.members.find(m=>m.id===id);
      demand(target);
      if(op==='removeDevice'){
        commit({...state,members:state.members.filter(m=>m!==target)});
        lastSeen.delete(id);
        prune();
      }else{
        const replacement={...target};
        if(op==='approveDevice'){
          demand(!target.approved&&target.digits===body.digits&&target.until>now());
          Object.assign(replacement,{approved:true,digits:undefined,until:undefined});
        }else replacement.name=deviceName(body.name);
        commit({...state,members:state.members.map(m=>m===target?replacement:m)});
      }
      return {ok:true};
    }
    if(op==='theme'){
      demand(trusted()&&state.profileID&&typeof body.theme==='string'&&
        /^[A-Za-z0-9+/]{38,24000}={0,2}$/.test(body.theme));
      commit({...state,theme:body.theme});
      return {ok:true};
    }
    // Only the manager can upload, even if the request arrived before an owner change.
    if(op==='canPublish'){demand(owner);return {ok:true}}
    if(op==='publish'){
      demand(owner&&Buffer.isBuffer(body.bytes)&&body.bytes.length>28&&body.bytes.length<=profileLimit);
      if(body.invite){
        demand(invites.size<100&&typeof body.envelope==='string'&&/^[A-Za-z0-9+/]{80}$/.test(body.envelope));
      }else demand(sharing());
      const tmp=profile+'.'+token();
      fs.writeFileSync(tmp,body.bytes,{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,profile);
      commit({...state,profileID:hash(body.bytes)});
      return {...shared(),...(body.invite?invitation({device:true,envelope:body.envelope}):{})};
    }
    if(op==='download'){
      demand(trusted()&&state.profileID&&id===state.profileID);
      return fs.readFileSync(profile);
    }
    if(op==='withdraw'){
      // A waiting phone may withdraw only its own unapproved request.
      const pending=guest();
      demand(!owner && pending && !pending.approved && id===undefined);
      commit({...state,guests:state.guests.filter(g=>g!==pending)});
      return {ok:true};
    }
    const verify=()=>demand(trusted()||active(guest()));
    if(op==='page'){
      const g=guest();
      if(body.showActivity!==undefined){
        demand(owner && typeof body.showActivity==='boolean');
        if(state.showActivity!==body.showActivity)commit({...state,showActivity:body.showActivity});
      }
      if(!owner && g && !g.approved && g.until>now())return {role:'guest',digits:g.digits,house};
      verify();
      // First dashboard refresh proves the receiver finished saving the link.
      if(member()?.envelope){
        commit({...state,members:state.members.map(m=>m.key===who?{...m,envelope:undefined}:m)});
      }
      const {devices,errors}=await source.read();
      verify();
      const visible=trusted()?devices:devices.filter(d=>Object.hasOwn(guest().grants,d.id)).map(d=>({
        ...d, controls:d.controls.filter(c=>guest().grants[d.id].includes(c))
      }));
      return {role:owner?'owner':member()?'device':'guest',house,devices:visible,errors:trusted()?errors:[],
        showActivity:state.showActivity!==false,...shared()};
    }
    if(op==='write'){
      const {field,value}=body;
      // Keep color writes scoped to owners and approved full-device copies.
      const bounds=trusted() && Object.hasOwn(colorLimits,field) ? colorLimits[field] :
        Object.hasOwn(limits,field) ? limits[field] : null;
      demand(bounds && Number.isInteger(value) && value>=bounds[0] && value<=bounds[1]);
      const check=()=>{verify(); demand(trusted() || (Object.hasOwn(guest().grants,id)&&guest().grants[id].includes(field)))};
      check();
      await source.write(id,field,value,check);
      return {ok:true};
    }
    demand(owner);
    if(op==='roster'){
      const guests=state.guests.filter(g=>g.approved||g.until>now()).map(({key,...rest})=>rest);
      for(const invite of invites.values()){
        if(!invite.device)guests.push({...invite.rule,id:invite.id,until:invite.until,pendingInvite:true,approved:false,paused:false});
      }
      return {guests};
    }
    if(op==='invite'){
      const rule=policy(body);
      return invitation({rule});
    }
    // Only rotate an unclaimed guest ticket. Preserve the original policy and
    // ID, and never replace a request that is already comparing digits.
    if(op==='renewInvite'){
      for(const [key,invite] of invites){
        if(!invite.device&&invite.id===id){
          invites.delete(key);
          return invitation({rule:invite.rule},id);
        }
      }
      throw Error('Invitation no longer pending');
    }
    if(op==='revoke'){
      for(const [key,invite] of invites){
        if(!invite.device&&invite.id===id){invites.delete(key);return {ok:true}}
      }
    }
    const g=state.guests.find(g=>g.id===id);
    demand(g);
    if(op==='revoke')commit({...state,guests:state.guests.filter(x=>x!==g)});
    else{
      let change;
      if(op==='approve'){demand(!g.approved && g.until>now() && body.digits===g.digits);change={approved:true,digits:undefined}}
      else if(op==='pause'){demand(typeof body.paused==='boolean');change={paused:body.paused}}
      else if(op==='edit')change=policy(body);
      else throw Error();
      commit({...state,guests:state.guests.map(x=>x===g?{...g,...change}:x)});
    }
    return {ok:true};
  };
}

function serve(dir,config,source=devices(config)) {
  const {address,port=48931,name='My home'}=config;
  demand(local(address)&&Number.isInteger(port)&&port>=1024&&port<=65535,'Set a private IPv4 address and port');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const key=path.join(dir,'tls.key'),cert=path.join(dir,'tls.pem');
  if(!fs.existsSync(cert)){
    execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:3072','-keyout',key,'-out',cert,'-days','730','-sha256','-subj','/CN=HomeOn Connect'],{stdio:'ignore'});
    fs.chmodSync(key,0o600);
  }
  const pin=hash(new crypto.X509Certificate(fs.readFileSync(cert)).raw);
  const request=controller(dir,source,name);
  const rates=new Map();
  const server=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert),minVersion:'TLSv1.2',requestTimeout:60000,headersTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    try{
      const ip=req.socket.remoteAddress;
      const binary=req.url==='/v1/profile';
      demand(local(ip)&&req.method==='POST'&&(req.url==='/v1'||binary)&&!req.headers.origin);
      const now=Date.now();
      if(rates.size>512)for(const [k,v] of rates)if(v.until<now)rates.delete(k);
      if(!rates.has(ip)||rates.get(ip).until<now)rates.set(ip,{until:now+60000,count:0});
      demand(++rates.get(ip).count<=150);
      const auth=req.headers['x-homeon'];
      if(binary)await request({op:'canPublish'},auth);
      const chunks=[];let length=0;
      for await(const c of req){length+=c.length; demand(length<=(binary?profileLimit:65536));chunks.push(c)}
      const bytes=Buffer.concat(chunks);
      const body=binary?{op:'publish',bytes,invite:req.headers['x-homeon-invite']==='1',envelope:req.headers['x-homeon-envelope']}:JSON.parse(bytes.toString());
      const result=await request(body,auth);
      if(Buffer.isBuffer(result)){
        res.setHeader('Content-Type','application/octet-stream');
        return res.end(result);
      }
      res.end(JSON.stringify(result));
    }catch{res.writeHead(403);res.end('{"error":"Request refused or device unavailable"}')}
  });
  server.on('listening',()=>save(path.join(dir,'endpoint.json'),{address,port,pin}));
  return server.listen(port,address);
}
class Platform {
  constructor(log,config,api){
    if(!config?.address){log.warn('Set the LAN address for HomeOn Connect.');return}
    api.on('didFinishLaunching',()=>{
      try{
        const dir=path.join(api.user.storagePath(),'homeon');
        this.server=serve(dir,config);
        this.server.on('error',()=>log.error('HomeOn Connect cannot listen. Check the LAN address and port.'));
        this.server.on('listening',()=>log.info('HomeOn Connect ready. Run homeon-pair with your Homebridge storage path on this host.'));
      }catch{log.error('Check HomeOn settings, OpenSSL and storage permissions.')}
    });
    api.on('shutdown',()=>this.server?.close());
  }
  configureAccessory(){}
}
module.exports=api=>api.registerPlatform('HomeOnConnect',Platform);
module.exports.controller=controller;
module.exports.serve=serve;
module.exports.save=save;
