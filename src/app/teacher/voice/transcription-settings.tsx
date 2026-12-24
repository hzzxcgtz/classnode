'use client';
import {useEffect,useState} from 'react';
import {IconTextCaption,IconKey,IconInfoCircle,IconCheck,IconAlertCircle} from '@tabler/icons-react';
import {api} from '@/lib/api';
import type {PlatformTokenSummary} from '@/lib/types';
import styles from '../agents/speech/speech.module.css';
import local from './transcription-settings.module.css';
export function TranscriptionSettings(){
 const [tokens,setTokens]=useState<PlatformTokenSummary[]>([]),[credentials,setCredentials]=useState<string[]>([]),[saved,setSaved]=useState<string[]>([]),[busy,setBusy]=useState(false),[ready,setReady]=useState(false);
 const [enabled,setEnabled]=useState(false),[savedEnabled,setSavedEnabled]=useState(false);
 const [message,setMessage]=useState<{error:boolean;text:string}|null>(null);
 useEffect(()=>{let alive=true;Promise.all([api.getPlatformTokens(),api.getTranscriptionConfig()]).then(([items,config])=>{if(alive){const ids=config.credentialIds?.length?config.credentialIds:(config.credentialId?[config.credentialId]:[]);setTokens(items.filter(t=>t.platform==='coze'));setCredentials(ids);setSaved(ids);setEnabled(config.enabled);setSavedEnabled(config.enabled);setReady(true);}}).catch(()=>{if(alive)setMessage({error:true,text:'无法读取转写配置，请刷新重试'});});return()=>{alive=false;};},[]);
 const sameSelection=(a:string[],b:string[])=>a.length===b.length&&a.every(id=>b.includes(id));
 const toggleCredential=(id:string,checked:boolean)=>{setCredentials(prev=>checked?[...prev,id]:prev.filter(item=>item!==id));setMessage(null);};
 const save=async()=>{setBusy(true);setMessage(null);try{await api.saveTranscriptionConfig(credentials,enabled);setSaved(credentials);setSavedEnabled(enabled);setMessage({error:false,text:'转写设置已保存'});}catch(e){setMessage({error:true,text:e instanceof Error?e.message:'保存失败，请重试'});}finally{setBusy(false);}};
 return <div className={styles.page}><section className={styles.panel} aria-labelledby="transcription-title" aria-busy={!ready}>
  <header className={styles.enableRow}>
   <span className={styles.sectionIcon}><IconTextCaption size={24} stroke={1.7} aria-hidden="true"/></span>
   <div className={styles.enableCopy}><h2 id="transcription-title">学生录音转文字</h2><p>学生提交语音后自动转写为文字；语音作答的分析优先使用文字，教师也可直接查看核对。</p></div>
   <span className={`${styles.status} ${enabled?styles.enabled:''}`}>{!ready?'读取中…':enabled!==savedEnabled?'待保存':enabled?'已开启':'已关闭'}</span>
   <label className={styles.switch} title="开启录音转文字"><input type="checkbox" aria-label="开启录音转文字" checked={enabled} disabled={!ready||busy} onChange={e=>{setEnabled(e.target.checked);setMessage(null);}}/><span aria-hidden="true"/></label>
  </header>
  <div className={local.form}>
   <div className={styles.field}><span className={local.fieldLabel}><IconKey size={18} aria-hidden="true"/>扣子识别服务令牌</span>
    <div role="group" aria-label="扣子识别服务令牌" aria-describedby="transcription-help" className={local.tokenGrid}>
     {tokens.map(token=><label key={token.id} className={local.tokenOption} data-checked={credentials.includes(token.id)}>
      <input type="checkbox" checked={credentials.includes(token.id)} disabled={!ready||busy||!enabled} onChange={event=>toggleCredential(token.id,event.target.checked)}/>
      <span>{token.label}</span>
     </label>)}
    </div>
    {!credentials.length&&<div className={local.empty}>尚未选择令牌</div>}
    <p id="transcription-help" className={styles.fieldHint}><IconInfoCircle size={16} aria-hidden="true"/><span>可多选多个独立扣子主账号的令牌，系统会按账号负载分配转写；每个账号最多同时 8 路。请选择具备 createTranscription 权限的令牌。开启后，学生每次提交新录音都会自动转写并消耗对应账号的扣子积分；转写失败时才退回使用原音分析。</span></p>
    {ready&&!tokens.length&&<p className={styles.fieldHint}>暂无扣子令牌，请先在 AI 智能体管理中添加访问令牌。</p>}
   </div>
  </div>
  {message&&<div className={message.error?styles.error:styles.success} role="status">{message.error?<IconAlertCircle size={18} aria-hidden="true"/>:<IconCheck size={18} aria-hidden="true"/>}{message.text}</div>}
  <footer className={styles.footer}><span>{ready&&(!sameSelection(credentials,saved)||enabled!==savedEnabled)?'配置已修改，保存后生效。':'转写结果仅供参考，可播放原音核对。'}</span><button type="button" className="btn btn-primary" disabled={!ready||busy} onClick={()=>void save()}><IconCheck size={18} aria-hidden="true"/>{busy?'保存中…':'保存转写设置'}</button></footer>
 </section></div>;
}
