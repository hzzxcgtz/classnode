import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {bundledPreviewVoices} from '../services/voice-preview-store.js';
import speechRoutes from '../routes/speech.js';
import {requireTeacher,createTeacherSession} from '../middleware/auth.js';
import {createStudentToken} from '../middleware/student-auth.js';

test('speech management and reading are teacher-only; disabled and empty requests do not synthesize',async t=>{
 const app=express();app.use(express.json());let enabled=false;
 app.set('prisma',{setting:{findUnique:async()=>({value:JSON.stringify({enabled,credentialId:'saved',voiceId:'123'})})}});
 app.use('/api/speech',requireTeacher,speechRoutes);
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/speech`;
 const student=createStudentToken('room','student');
 for(const [path,method] of [['/read','POST'],['/preview','POST'],['/voices','GET'],['/','PUT']]){
  const response=await fetch(base+path,{method,headers:{Authorization:`Bearer ${student}`,'Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify({text:'test'})})});assert.equal(response.status,401);
 }
 let cookie='';createTeacherSession({setHeader:(_key:string,value:string)=>{cookie=value.split(';')[0];}} as never);

test('transcription allows a student only for recordings in their own classroom; teacher still allowed', async t => {
 const app=express();app.use(express.json());app.set('prisma',{});
 app.use('/api/speech',(req,res,next)=>{ if(req.method==='POST'&&req.path==='/transcription')return next(); return requireTeacher(req,res,next); },speechRoutes);
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/speech/transcription`;
 const student=createStudentToken('room','student');
 const own='/uploads/classrooms/room/worksheet/chat-00000000-0000-0000-0000-000000000000.ogg';
 const other='/uploads/classrooms/other/worksheet/chat-00000000-0000-0000-0000-000000000000.ogg';
 const chat='/uploads/chat/chat-00000000-0000-0000-0000-000000000000.ogg';
 const post=(url:string, headers:Record<string,string>={})=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({url,create:false})});
 assert.equal((await post(own)).status,401,'no session');
 assert.equal((await post(own,{Authorization:`Bearer ${student}`})).status,400,'own classroom reaches the file reader (missing file here)');
 assert.equal((await post(other,{Authorization:`Bearer ${student}`})).status,403,'another classroom');
 assert.equal((await post(chat,{Authorization:`Bearer ${student}`})).status,403,'global chat audio is not a worksheet recording');
 let cookie='';createTeacherSession({setHeader:(_key:string,value:string)=>{cookie=value.split(';')[0];}} as never);
 assert.equal((await post(other,{Cookie:cookie})).status,400,'teacher can still read any recording');
});
 const builtin=(await bundledPreviewVoices())[0];
 const preview=await fetch(base+'/preview',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({credentialId:'saved',voiceId:builtin.id})});
 assert.equal(preview.status,200);assert.equal(Buffer.from((await preview.json()).clips[0],'base64').length,builtin.bytes);
 const call=(text:unknown)=>fetch(base+'/read',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({text})});
 assert.equal((await call('评价内容')).status,409);
 enabled=true;assert.equal((await call(' ')).status,400);assert.equal((await call(123)).status,400);
 assert.equal((await call('中'.repeat(9000))).status,400);
});
