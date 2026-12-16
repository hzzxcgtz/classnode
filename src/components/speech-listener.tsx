'use client';
import { useEffect, useRef, useState } from 'react';
import { IconLoader2, IconPlayerPause } from '@tabler/icons-react';
import styles from './speech-listener.module.css';
function SpeakerIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 9.5v5a1 1 0 0 0 1 1h2.7l4.1 3.2a.8.8 0 0 0 1.3-.6V5.9a.8.8 0 0 0-1.3-.6L7.7 8.5H5a1 1 0 0 0-1 1Z" fill="currentColor" />
      <path d="M15.5 9a4.2 4.2 0 0 1 0 6" />
      <path d="M18 6.5a8 8 0 0 1 0 11" />
    </svg>
  );
}

/** Reuses one audio element for sequential chunks and stops on unmount. */
export function SpeechListener({load,label='听一听'}:{load:()=>Promise<{clips:string[]}>;label?:string}){
 const audio=useRef<HTMLAudioElement>(null);const urls=useRef<string[]>([]);const index=useRef(0);const alive=useRef(true);const busy=useRef(false);
 const [loading,setLoading]=useState(false),[playing,setPlaying]=useState(false),[error,setError]=useState('');
 useEffect(()=>{alive.current=true;const element=audio.current;return()=>{alive.current=false;element?.pause();urls.current.forEach(URL.revokeObjectURL);};},[]);
 const play=async()=>{try{await audio.current?.play();if(alive.current)setError('');}catch{if(alive.current){setPlaying(false);setError('已准备好，请再点一次播放');}}};
 const toggle=async()=>{if(busy.current)return;if(playing){audio.current?.pause();return;}
  if(urls.current.length){void play();return;}busy.current=true;setLoading(true);setError('');
  try{const result=await load();if(!alive.current)return;if(!result.clips.length)throw new Error('语音尚未准备好');
   urls.current=result.clips.map(base64=>{const raw=atob(base64);return URL.createObjectURL(new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:'audio/mpeg'}));});index.current=0;if(audio.current)audio.current.src=urls.current[0];await play();
  }catch(e){if(alive.current)setError(e instanceof Error?e.message:'朗读暂不可用');}finally{busy.current=false;if(alive.current)setLoading(false);}
 };
 return (
  <span className={styles.root}>
   <button type="button" className={styles.button} data-playing={playing?'true':undefined} aria-pressed={playing}
     aria-label={loading?'正在准备语音':playing?'暂停朗读':label} onClick={()=>void toggle()} disabled={loading}>
    <span className={styles.icon}>{loading?<IconLoader2 size={16} className={styles.spin}/>:playing?<IconPlayerPause size={16}/>:<SpeakerIcon/>}</span>
    <span className={styles.label}>{loading?'正在准备':playing?'暂停':label}</span>
    {playing&&<span className={styles.wave} data-playing="true" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
   </button>
   <audio ref={audio} preload="none" onPlay={()=>{setPlaying(true);document.querySelectorAll('audio').forEach(other=>{if(other!==audio.current)other.pause();});}} onPause={()=>setPlaying(false)} onError={()=>{setPlaying(false);setError('播放失败，请重试');}} onEnded={()=>{index.current++;if(index.current<urls.current.length){if(audio.current)audio.current.src=urls.current[index.current];void play();}else{index.current=0;if(audio.current)audio.current.src=urls.current[0];setPlaying(false);}}}/>
   {error&&<small role="status" className={styles.error}>{error}</small>}
  </span>
 );
}
