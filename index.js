'use strict';
const fs=require('node:fs');
const path=require('node:path');
const https=require('node:https');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {isIPv4}=require('node:net');
const {devices}=require('./devices');
const token=()=>crypto.randomBytes(32).toString('hex');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const local=ip=>isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);
const keyOK=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function demand(condition,error='Access denied'){if(!condition)throw Error(error)}
function save(file,data){
  const tmp=file+'.'+token();
  fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,file);
}
const limits={power:[0,1],brightness:[0,100],target:[16,30],mode:[0,3],acMode:[0,2],heat:[16,30],cool:[16,30]};
function controller(dir,source,house,now=Date.now){
  const file=path.join(dir,'grants.json');
  let state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{guests:[]};
  const invites=new Map();
  const commit=next=>{save(file,next);state=next};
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
    if(op==='claim') {
      demand(keyOK(body.key) && hash(body.key)!==who);
      const key=hash(body.key);
      demand(key!==state.owner && !state.guests.some(g=>g.key===key));
      const setup=path.join(dir,'pair.json');
      if(fs.existsSync(setup)){
        const ticket=JSON.parse(fs.readFileSync(setup,'utf8'));
        if(ticket.hash===who && ticket.expires>now()){
          fs.unlinkSync(setup);
          commit({owner:key,guests:state.guests.filter(g=>g.approved)});
          invites.clear();
          return {role:'owner',house};
        }
      }
      const invite=invites.get(who);
      demand(invite && invite.until>now());
      invites.delete(who);
      const digits=String(crypto.randomInt(100000,1000000));
      const guest={...invite.rule,id:invite.id,key,digits,until:invite.until,approved:false,paused:false};
      commit({...state,guests:[...state.guests.filter(g=>g.approved || g.until>now()),guest]});
      return {role:'guest',digits,house};
    }
    const owner=state.owner===who;
    const guest=()=>state.guests.find(g=>g.key===who);
    const verify=()=>demand(owner?state.owner===who:active(guest()));
    if(op==='page'){
      const g=guest();
      if(!owner && g && !g.approved && g.until>now())return {role:'guest',digits:g.digits,house};
      verify();
      const {devices,errors}=await source.read();
      verify();
      const visible=owner?devices:devices.filter(d=>Object.hasOwn(guest().grants,d.id)).map(d=>({
        ...d, controls:d.controls.filter(c=>guest().grants[d.id].includes(c))
      }));
      return {role:owner?'owner':'guest',house,devices:visible,errors:owner?errors:[]};
    }
    if(op==='write'){
      const {field,value}=body;
      demand(Object.hasOwn(limits,field)&&Number.isInteger(value)&&value>=limits[field][0]&&value<=limits[field][1]);
      const check=()=>{verify(); demand(owner || (Object.hasOwn(guest().grants,id)&&guest().grants[id].includes(field)))};
      check();
      await source.write(id,field,value,check);
      return {ok:true};
    }
    demand(owner);
    if(op==='roster'){
      const guests=state.guests.filter(g=>g.approved||g.until>now()).map(({key,...rest})=>rest);
      for(const invite of invites.values()){
        if(invite.until>now())guests.push({...invite.rule,id:invite.id,pendingInvite:true,approved:false,paused:false});
      }
      return {guests};
    }
    if(op==='invite'){
      const rule=policy(body);
      for(const [k,v] of invites)if(v.until<=now())invites.delete(k);
      demand(invites.size<100);
      const code=token();
      invites.set(hash(code),{rule,id:crypto.randomUUID(),until:now()+900000});
      return {code};
    }
    if(op==='revoke'){
      for(const [key,invite] of invites){
        if(invite.id===id){invites.delete(key);return {ok:true}}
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
  const server=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert),minVersion:'TLSv1.2',requestTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    try{
      const ip=req.socket.remoteAddress;
      demand(local(ip)&&req.method==='POST'&&req.url==='/v1'&&!req.headers.origin);
      const now=Date.now();
      if(rates.size>512)for(const [k,v] of rates)if(v.until<now)rates.delete(k);
      if(!rates.has(ip)||rates.get(ip).until<now)rates.set(ip,{until:now+60000,count:0});
      demand(++rates.get(ip).count<=150);
      const chunks=[];let length=0;
      for await(const c of req){length+=c.length; demand(length<=65536);chunks.push(c)}
      const result=await request(JSON.parse(Buffer.concat(chunks).toString()),req.headers['x-homeon']);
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
