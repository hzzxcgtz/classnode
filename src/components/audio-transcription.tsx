'use client';
import {useContext,useEffect,useRef,useState} from 'react';
import {IconTextCaption,IconMaximize} from '@tabler/icons-react';
import {AnnotationTranscriptContext} from './annotation-content-state';
import {api} from '@/lib/api';
import {FullscreenPreview} from '@/app/teacher/classroom/fullscreen-preview';
import styles from './audio-transcription.module.css';
export function AudioTranscription({src,title,showActions=true,fontSize,inline=false,tone='blue',autoOpen=false}:{src:string;title:string;showActions?:boolean;fontSize?:number;inline?:boolean;tone?:'green'|'blue';autoOpen?:boolean}){
 const [text,setText]=useState(''),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[full,setFull]=useState(false),[size,setSize]=useState(24);
 const autoOpened=useRef(false);
 const url=(()=>{try{return new URL(src,window.location.href).pathname;}catch{return src;}})();
 useEffect(()=>{
  let alive=true,hasText=false;
  const load=async()=>{
   if(!alive||hasText)return;
   try{
    const {result}=await api.transcribeRecording(url);
    if(!alive||!result?.text)return;
    hasText=true;setText(result.text);
    if(autoOpen&&!autoOpened.current){autoOpened.current=true;setOpen(true);}
   }catch{/* 尚未转写或暂时不可用，稍后再试。 */}
  };
  void load();
  const onReady=(event:Event)=>{
   if((event as CustomEvent).detail?.url===url)void load();
  };
  window.addEventListener('audio-transcript-ready',onReady);
  let attempts=0;
  const timer=autoOpen?window.setInterval(()=>{
   if(!alive||hasText)return;
   if(attempts>=30){if(timer!==null)window.clearInterval(timer);return;}
   attempts+=1;void load();
  },2000):null;
  return()=>{alive=false;if(timer!==null)window.clearInterval(timer);window.removeEventListener('audio-transcript-ready',onReady);};
 },[url,autoOpen]);
 const expanded=useContext(AnnotationTranscriptContext);const displayed=expanded?expanded.includes(url):open;
 const toggle=async()=>{if(text){setOpen(v=>!v);return;}setBusy(true);setError('');try{const {result}=await api.transcribeRecording(url,true);if(result){setText(result.text);setOpen(true);}}catch(e){setError(e instanceof Error?e.message:'转写失败，请重试');}finally{setBusy(false);}};
 const actionLabel=busy?'正在转写…':text?(displayed?'收起文字':'查看文字'):error&&!error.includes('尚未开启')?'重试转写':'转文字';
 return <div data-transcription="" data-expanded={displayed} data-audio-url={url} data-tone={tone} className={`${styles.root} ${inline?styles.inline:''}`}>
  <button type="button" className={styles.action} onClick={()=>void toggle()} disabled={busy} aria-expanded={displayed} aria-label={actionLabel} title={actionLabel}><IconTextCaption size={17}/><span data-transcription-label>{actionLabel}</span></button>
  {error&&<p role="status" className={error.includes('尚未开启')?styles.hint:styles.error}>{error}</p>}
  {displayed&&text&&<div className={styles.transcript} data-transcription-text><div className={styles.tools} data-transcription-tools><span className={styles.heading} data-transcription-heading>语音转写<small>仅供参考</small></span>{showActions&&<button type="button" data-transcription-fullscreen aria-label="放大讲评" title="放大讲评" onClick={()=>setFull(true)}><IconMaximize size={16}/><span data-transcription-fullscreen-label>放大讲评</span></button>}</div><p style={fontSize?{fontSize:`var(--preview-text-size, ${fontSize}px)`}:undefined}>{text}</p></div>}
  {full&&<FullscreenPreview title={`${title} · 语音转写`} allowAnnotations floatingControls textSize={size} annotationKey={JSON.stringify(['audio-transcript',url,text])} onClose={()=>setFull(false)} controls={<><button aria-label="缩小转写文字" onClick={()=>setSize(n=>Math.max(18,n-2))}>A−</button><output>{size}px</output><button aria-label="放大转写文字" onClick={()=>setSize(n=>Math.min(48,n+2))}>A＋</button></>}><div className={styles.full} role="region" aria-label="语音转写全文"><article style={{fontSize:'var(--preview-text-size,24px)'}}><p>{text}</p><small>转写仅供参考，可播放原音核对。</small></article></div></FullscreenPreview>}
 </div>;
}
