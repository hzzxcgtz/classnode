import {TRANSCRIPTION_CONFIG,TRANSCRIPTION_MAX_ACCOUNTS,recordingClassroomId,transcribeRecording,transcriptionConfig} from '../services/audio-transcription.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { speechConfig, speechToken, listSpeechVoices, synthesizeSpeech, SPEECH_KEY } from '../services/coze-speech.js';
import {voicePreview,previewText,bundledPreviewVoices} from '../services/voice-preview-store.js';
import { hasTeacherSession } from '../middleware/auth.js';
import { getStudentSession } from '../middleware/student-auth.js';
const router:Router=Router();
router.get('/',async(req,res)=>{try{res.json(await speechConfig(req.app.get('prisma')));}catch{res.status(500).json({error:'读取朗读设置失败'});}});
router.get('/voices',async(req,res)=>{try{const token=await speechToken(req.app.get('prisma'),String(req.query.credentialId??''));
 try{res.json(await listSpeechVoices(token));}catch{res.json((await bundledPreviewVoices()).map(v=>({id:v.id,name:v.name,language:v.language,custom:false,preview:''})));}
}catch(e){res.status(400).json({error:e instanceof Error?e.message:'读取音色失败'});}});
router.put('/',async(req,res)=>{try{const db=req.app.get('prisma');const {enabled,credentialId,voiceId}=req.body;
 if(typeof enabled!=='boolean'||typeof credentialId!=='string'||typeof voiceId!=='string')return res.status(400).json({error:'朗读设置格式不正确'});
 if(enabled){const token=await speechToken(db,credentialId);if(!(await listSpeechVoices(token)).some(v=>v.id===voiceId))return res.status(400).json({error:'请选择可用音色'});}
 await db.setting.upsert({where:{key:SPEECH_KEY},update:{value:JSON.stringify({enabled,credentialId,voiceId})},create:{key:SPEECH_KEY,value:JSON.stringify({enabled,credentialId,voiceId})}});res.json({success:true});
 }catch(e){res.status(400).json({error:e instanceof Error?e.message:'保存朗读设置失败'});}});
router.post('/preview',async(req,res)=>{try{const {credentialId,voiceId}=req.body;
 const clip=await voicePreview(String(credentialId??''),voiceId,async()=>{
  if(!(await speechConfig(req.app.get('prisma'))).enabled)throw new Error('这个音色需要在线生成试听。请先开启并保存语音朗读设置；在线试听会消耗扣子积分，也可以先试听内置音色。');
  const token=await speechToken(req.app.get('prisma'),String(credentialId??''));
  const voice=(await listSpeechVoices(token)).find(v=>v.id===voiceId);if(!voice)throw new Error('请选择可用音色');
  const text=previewText(voice.language);return {text,audio:Buffer.concat(await synthesizeSpeech(token,String(credentialId),voiceId,text))};
 });res.setHeader('Cache-Control','no-store');res.json({clips:[clip.toString('base64')]});
}catch(e){res.status(400).json({error:e instanceof Error?e.message:'试听失败'});}});
router.post('/read',async(req,res)=>{try{
 const config=await speechConfig(req.app.get('prisma'));
 if(!config.enabled||!config.voiceId)return res.status(409).json({error:'语音朗读尚未开启。需要时，可以到“设置 → 语音设置 → 语音朗读”开启并选择音色，朗读会消耗扣子积分。'});
 const text=req.body?.text;if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>24000)return res.status(400).json({error:'朗读内容为空或过长'});
 const token=await speechToken(req.app.get('prisma'),config.credentialId);
 const clips=await synthesizeSpeech(token,config.credentialId,config.voiceId,text);
 res.setHeader('Cache-Control','no-store');res.json({clips:clips.map(b=>b.toString('base64'))});
 }catch(e){res.status(502).json({error:e instanceof Error?e.message:'朗读暂不可用，请重试'});}});
router.get('/transcription-config',async(req,res)=>{try{res.setHeader('Cache-Control','no-store');res.json(await transcriptionConfig(req.app.get('prisma')));}catch{res.status(500).json({error:'读取转写配置失败，请重试'});}});
router.put('/transcription-config',async(req,res)=>{try{
 const {credentialId,credentialIds,enabled}=req.body??{};
 if(typeof enabled!=='boolean')return res.status(400).json({error:'转写开关格式不正确'});
 const raw=Array.isArray(credentialIds)?credentialIds:(typeof credentialId==='string'?[credentialId]:[]);
 if(raw.some((id:unknown)=>typeof id!=='string'))return res.status(400).json({error:'转写令牌格式不正确'});
 const ids=[...new Set((raw as string[]).filter(id=>id!==''))];
 if(ids.length>TRANSCRIPTION_MAX_ACCOUNTS)return res.status(400).json({error:`最多选择 ${TRANSCRIPTION_MAX_ACCOUNTS} 个转写令牌`});
 if(enabled&&ids.length===0)return res.status(400).json({error:'开启转写前请至少选择一个服务令牌'});
 for(const id of ids)await speechToken(req.app.get('prisma'),id);
 const value=JSON.stringify({credentialIds:ids,enabled});await req.app.get('prisma').setting.upsert({where:{key:TRANSCRIPTION_CONFIG},create:{key:TRANSCRIPTION_CONFIG,value},update:{value}});res.json({ok:true,credentialIds:ids});
}catch{return res.status(400).json({error:'保存失败，请检查令牌是否有效'});}});
const TRANSCRIPTION_RECORDING = /^\/uploads\/classrooms\/([A-Za-z0-9_-]{1,128})\/(?:chat|worksheet)\/chat-[0-9a-f-]+\.ogg$/i;
function requireTranscriptionAccess(req: Request, res: Response, next: NextFunction){
 if(hasTeacherSession(req))return next();
 const student=getStudentSession(req);
 if(!student)return res.status(401).json({error:'登录状态已失效，请重新进入课堂'});
 const url=req.body?.url;
 const matched=typeof url==='string'?TRANSCRIPTION_RECORDING.exec(url):null;
 if(!matched||!student.classroomId||matched[1]!==student.classroomId)return res.status(403).json({error:'只能转写本课堂的语音作答'});
 return next();
}
router.post('/transcription',requireTranscriptionAccess,async(req,res)=>{try{res.setHeader('Cache-Control','no-store');const result=await transcribeRecording(req.app.get('prisma'),req.body?.url,req.body?.create===true,undefined,(url)=>{const classroomId=recordingClassroomId(url);if(classroomId)req.app.get('io')?.to(`teacher:${classroomId}`).emit('audio-transcript-ready',{classroomId,url});});res.json({result});}catch(e){res.status(400).json({error:e instanceof Error&& !('code' in e)?e.message:'录音暂时无法读取，请确认附件仍存在后重试'});}});
export default router;
