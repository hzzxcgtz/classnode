import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {PrismaClient} from '@prisma/client';
import {resolveLocalPath} from './ai-proxy.js';
import {speechToken} from './coze-speech.js';
import {COZE_API_BASE_URL} from './coze-api.js';
export const TRANSCRIPTION_CONFIG='audio-transcription-config';
export const TRANSCRIPTION_MAX_ACCOUNTS = 10;
export async function transcriptionConfig(db:PrismaClient){
 const row=await db.setting.findUnique({where:{key:TRANSCRIPTION_CONFIG}});
 let raw:{credentialId?:unknown;credentialIds?:unknown;enabled?:unknown}={};try{raw=JSON.parse(row?.value??'{}')??{};}catch{}
 const list=Array.isArray(raw.credentialIds)?raw.credentialIds.filter((id):id is string=>typeof id==='string'&&id!==''):[];
 const legacy=typeof raw.credentialId==='string'&&raw.credentialId?[raw.credentialId]:[];
 const credentialIds=[...new Set([...list,...legacy])].slice(0,TRANSCRIPTION_MAX_ACCOUNTS);
 return {credentialId:credentialIds[0]??'',credentialIds,enabled:raw.enabled===true};
}
const pending=new Map<string,Promise<{text:string;createdAt:string}>>();
/** 每个扣子主账号最多 8 路（平台默认 10，留 2 个余量给其他扣子语音调用）。 */
export const TRANSCRIPTION_PER_ACCOUNT_CONCURRENCY = 8;
export const TRANSCRIPTION_CONCURRENCY = TRANSCRIPTION_PER_ACCOUNT_CONCURRENCY;
const activeTranscriptions = new Map<string, number>();
const waitingTranscriptionSlots: Array<{ credentialIds: string[]; grant: (credentialId: string) => void }> = [];

function takeTranscriptionSlot(credentialIds: string[]): string | null {
  const available = credentialIds.filter(id => (activeTranscriptions.get(id) ?? 0) < TRANSCRIPTION_PER_ACCOUNT_CONCURRENCY);
  if (!available.length) return null;
  const chosen = available.reduce((best, id) =>
    (activeTranscriptions.get(id) ?? 0) < (activeTranscriptions.get(best) ?? 0) ? id : best);
  activeTranscriptions.set(chosen, (activeTranscriptions.get(chosen) ?? 0) + 1);
  return chosen;
}

function drainTranscriptionSlots() {
  for (let index = 0; index < waitingTranscriptionSlots.length;) {
    const waiting = waitingTranscriptionSlots[index];
    const chosen = takeTranscriptionSlot(waiting.credentialIds);
    if (!chosen) { index++; continue; }
    waitingTranscriptionSlots.splice(index, 1);
    waiting.grant(chosen);
  }
}

async function acquireTranscriptionSlot(credentialIds: string[]): Promise<string> {
  const immediate = takeTranscriptionSlot(credentialIds);
  if (immediate !== null) return immediate;
  return new Promise<string>(resolve => waitingTranscriptionSlots.push({ credentialIds, grant: resolve }));
}

function releaseTranscriptionSlot(credentialId: string) {
  const remaining = (activeTranscriptions.get(credentialId) ?? 1) - 1;
  if (remaining > 0) activeTranscriptions.set(credentialId, remaining);
  else activeTranscriptions.delete(credentialId);
  drainTranscriptionSlots();
}
export async function recognizeAudio(bytes:Buffer,token:string,fetcher:typeof fetch=fetch){
 const form=new FormData();form.append('file',new Blob([new Uint8Array(bytes)],{type:'audio/ogg'}),'recording.ogg');
 const response=await fetcher(`${COZE_API_BASE_URL}/v1/audio/transcriptions`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:form,redirect:'error',signal:AbortSignal.timeout(90000)});
 if(!response.ok){await response.body?.cancel();throw Error('语音识别失败，请检查令牌的 createTranscription 权限与可用额度后重试');}
 const data=await response.json();if(data.code!==0||typeof data.data?.text!=='string')throw Error('语音识别未返回有效结果，请重试');
 const text=data.data.text.trim();if(!text)throw Error('未识别到有效语音，请播放原音核对后重试');if(text.length>60000)throw Error('转写结果过长');return text;
}
export function recordingClassroomId(url: unknown): string {
 if (typeof url !== 'string') return '';
 return /^\/uploads\/classrooms\/([A-Za-z0-9_-]{1,128})\/(?:chat|worksheet)\//i.exec(url)?.[1] ?? '';
}

export async function transcribeRecording(db:PrismaClient,url:unknown,create:boolean,fetcher:typeof fetch=fetch,onSaved?:(url:string)=>void){
 if(typeof url!=='string'||!/^\/uploads\/(?:chat|classrooms\/[A-Za-z0-9_-]{1,128}\/(?:chat|worksheet))\/chat-[0-9a-f-]+\.ogg$/.test(url))throw Error('仅支持课堂中的学生录音');
 const file=resolveLocalPath(url);const real=await fs.realpath(file);const root=await fs.realpath(resolveLocalPath('/uploads/'));
 if(!real.startsWith(root+path.sep))throw Error('录音路径无效');
 const stat=await fs.stat(real);if(!stat.isFile()||stat.size>10*1024*1024||stat.size<4)throw Error('录音为空或超过10MB');
 const bytes=await fs.readFile(real);if(bytes.subarray(0,4).toString()!=='OggS')throw Error('录音格式无效');
 const key='audio-transcript:'+createHash('sha256').update(url).update(bytes).digest('hex');
 const saved=await db.setting.findUnique({where:{key}});if(saved)return JSON.parse(saved.value) as {text:string;createdAt:string};
 if(!create)return null;
 const config=await transcriptionConfig(db);if(!config.enabled)throw Error('录音转文字尚未开启。需要时，可以到“设置 → 语音设置 → 录音转文字”开启，开启后使用会消耗扣子积分。');
 const active=pending.get(key);if(active)return active;
 if(!config.credentialIds.length)throw Error('请先在设置 → 语音设置 → 录音转文字中选择服务令牌');
 const accounts: Array<{ id: string; token: string }> = [];
 let lastTokenError: unknown;
 for (const id of config.credentialIds) {
  try { accounts.push({ id, token: await speechToken(db, id) }); }
  catch (error) { lastTokenError = error; }
 }
 if (!accounts.length) throw lastTokenError instanceof Error ? lastTokenError : Error('请先在设置 → 语音设置 → 录音转文字中选择服务令牌');
 const job=(async()=>{
  const credentialId=await acquireTranscriptionSlot(accounts.map(account=>account.id));
  try {
   const token=accounts.find(account=>account.id===credentialId)!.token;
   const text=await recognizeAudio(bytes,token,fetcher);const result={text,createdAt:new Date().toISOString()};
   await db.setting.upsert({where:{key},create:{key,value:JSON.stringify(result)},update:{value:JSON.stringify(result)}});try{onSaved?.(url as string);}catch{}return result;
  } finally {releaseTranscriptionSlot(credentialId);}
 })();
 pending.set(key,job);try{return await job;}finally{pending.delete(key);}
}
