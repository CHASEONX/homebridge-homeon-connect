'use strict';

// The app only sees these normalized values. Never forward raw UI responses,
// credentials, or administrator-supplied URLs to the phone.
const {createHash} = require('node:crypto');
const colorLimits = {hue:[0,360], saturation:[0,100], colorTemperature:[1,1000]};
const mappings = {
  Lightbulb: {kind:'light', fields:{power:'On', brightness:'Brightness', hue:'Hue', saturation:'Saturation', colorTemperature:'ColorTemperature'}},
  Thermostat: {kind:'climate', fields:{target:'TargetTemperature',temperature:'CurrentTemperature',mode:'TargetHeatingCoolingState'}},
  HeaterCooler: {kind:'climate', fields:{power:'Active',temperature:'CurrentTemperature',cool:'CoolingThresholdTemperature',heat:'HeatingThresholdTemperature',acMode:'TargetHeaterCoolerState'}},
  TemperatureSensor: {kind:'sensor',fields:{temperature:'CurrentTemperature'}},
  HumiditySensor: {kind:'sensor',fields:{humidity:'CurrentRelativeHumidity'}}
};

async function json(url, options = {}) {
  const res = await fetch(url, {...options, redirect:'error',signal:AbortSignal.timeout(5000)});
  if (!res.ok) throw Error('Upstream unavailable');
  return res.status === 204 ? {} : res.json();
}
const post = (value,method='POST') => ({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
function normalize(service,room) {
  const match=mappings[service.type];
  if (!match || !Object.hasOwn(mappings,service.type) || !service.uniqueId || !Array.isArray(service.serviceCharacteristics)) return;
  const values={}, controls=[], actions={}, options={};
  let failed=false;
  for(const [field,characteristic] of Object.entries(match.fields)) {
    const c=service.serviceCharacteristics.find(c=>c.type===characteristic);
    if(!c) continue;
    if(c.status && c.status!==0){failed=true;continue}
    if(!['boolean','number'].includes(typeof c.value)) continue;
    const val=Number(c.value);
    if(!Number.isFinite(val)) continue;
    values[field]=val;
    if(!['temperature','humidity'].includes(field) && c.canWrite && c.perms?.includes('pw')){
      // Don't guess a white range when the bridge doesn't supply one.
      if(field==='colorTemperature' && !c.validValues?.length &&
          !(Number.isFinite(c.minValue) && Number.isFinite(c.maxValue) && c.minValue>0)) continue;
      const bounds = colorLimits[field] || {power:[0,1],brightness:[0,100],mode:[0,3],acMode:[0,2]}[field] || [16,30];
      const allowed = [];
      for(let value=bounds[0]; value<=bounds[1]; value++) {
        if(c.minValue!=null && value<c.minValue || c.maxValue!=null && value>c.maxValue) continue;
        if(c.minStep>0 && Math.abs((value-(c.minValue??0))/c.minStep-Math.round((value-(c.minValue??0))/c.minStep))>1e-6) continue;
        if(c.validValues?.length && !c.validValues.includes(value)) continue;
        allowed.push(value);
      }
      if(!allowed.length) continue;
      options[field]=allowed;
      controls.push(field);
      actions[field]=value=>{
        if (!allowed.includes(value)) throw Error('Invalid value');
        return {characteristicType:characteristic, value:characteristic==='On'?Boolean(value):value};
      };
    }
  }
  // Keep the same service identity on a failed read, without forwarding stale values or actions.
  const offline=!Object.keys(values).length;
  if(offline && !failed) return;
  const id='hb-'+createHash('sha256').update(JSON.stringify([service.uniqueId,service.type,service.accessoryInformation?.['Serial Number']])).digest('hex');
  const row={id,name:service.serviceName||service.name||service.type,room:room||'Homebridge',kind:match.kind,values,controls,options};
  if(offline) row.offline=true;
  return {row,actions};
}

function devices(config) {
  const port=config.uiPort || 8581;
  if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid UI port');
  const root='http://127.0.0.1:'+port+'/api/';
  let token, expires=0;
  async function ui(path,options={},authorize) {
    if(!token || expires<Date.now()){
      if(!process.env.HOMEON_UI_USER || !process.env.HOMEON_UI_PASSWORD) throw Error('UI login unavailable');
      const auth=await json(root+'auth/login', post({username:process.env.HOMEON_UI_USER,password:process.env.HOMEON_UI_PASSWORD}));
      if(!auth.access_token) throw Error('UI login unavailable');
      token=auth.access_token;
      expires=Date.now()+300000;
    }
    authorize?.();
    try{return await json(root+path,{...options,headers:{...options.headers,Authorization:'Bearer '+token}})}
    catch(error){token=null;throw error}
  }
  const pods=(config.sensibo||[]).map(p=>{
    if(!/^[\w-]{1,80}$/.test(p.pod)) throw Error('Invalid pod');
    return {...p,id:'ac-'+createHash('sha256').update(p.pod).digest('hex')};
  });
  if (new Set(pods.map(p=>p.id)).size !== pods.length) throw Error('Duplicate pod ID');
  function api(p,path){
    const key=process.env.HOMEON_SENSIBO_KEY;
    if(!key) throw Error('No Sensibo key');
    return 'https://home.sensibo.com/api/v2/pods/'+p.pod+path+'?apiKey='+encodeURIComponent(key);
  }
  async function list(){
    let results=[];
    const errs=[];
    if(config.useUI) {
      try {
        const rows=await ui('accessories');
        for (const raw of rows) {
          const device=normalize(raw,config.rooms?.[raw.uniqueId]);
          if(device && !results.some(d=>d.row.id===device.row.id)) results.push({...device,uid:raw.uniqueId});
        }
      } catch {errs.push('Check the local Homebridge UI connection.')}
    }
    for(const p of pods){
      const device={id:p.id,room:p.room||'Climate',name:p.name||'Air conditioner',kind:'climate'};
      try{
        const s=(await json(api(p,'/acStates')+'&limit=1')).result[0].acState;
        if(typeof s.on!=='boolean') throw Error();
        const values={power:Number(s.on)}, controls=['power'];
        if(s.temperatureUnit==='C' && Number.isFinite(s.targetTemperature)){values.target=s.targetTemperature; controls.push('target')}
        results.push({pod:p,row:{...device,values,controls}});
      }catch{
        results.push({pod:p,row:{...device,offline:true,values:{},controls:[]}});
        errs.push(device.name+' is unavailable.');
      }
    }
    return {results,errs};
  }
  return {
    async read(){const {results,errs}=await list(); return {devices:results.map(d=>d.row),errors:errs}},
    async write(id,field,value,authorize){
      const d=(await list()).results.find(x=>x.row.id===id);
      if(!d?.row.controls.includes(field)) throw Error('Unavailable');
      authorize();
      if(d.pod) {
        const property=field==='power'?'on':'targetTemperature';
        const res=await json(api(d.pod,'/acStates/'+property),post({newValue:field==='power'?!!value:value},'PATCH'));
        if(res.status!=='success') throw Error('Not confirmed');
      } else {
        await ui('accessories/'+encodeURIComponent(d.uid),post(d.actions[field](value),'PUT'),authorize);
      }
    }
  };
}
module.exports={devices,normalize,colorLimits};
