#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const path=require('node:path');
const {save}=require('./index');
if(!process.argv[2])throw Error('Use homeon-pair /path/to/homebridge/storage');
const dir=path.join(process.argv[2],'homeon');
const {address,port,pin}=JSON.parse(fs.readFileSync(path.join(dir,'endpoint.json')));
const code=crypto.randomBytes(32).toString('hex');
save(path.join(dir,'pair.json'),{hash:crypto.createHash('sha256').update(code).digest('hex'),expires:Date.now()+900000});
const invite=['HO1',address,port,pin,code,'owner'].join('|');
console.log('Owner access. Keep private. Expires in 15 minutes. Claiming replaces the previous manager and disconnects all linked dashboards.');
console.log(invite);
try{require('qrcode-terminal').generate(invite,{small:true})}catch{}
