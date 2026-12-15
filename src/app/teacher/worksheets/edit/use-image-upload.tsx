'use client';

import {useEffect, useRef, useState, type HTMLAttributes} from 'react';
import {api} from '@/lib/api';
import {EditorIcon} from './editor-icons';

/** Share the same validation, upload lock and file-drop behavior for task and option images. */
/**
 * 选项/条目配图不需要原图那么大：上传前压到最长边 720、WebP 0.82。
 * ⚠️ 只给选项/条目配图用（`useImageUpload`）；主题底图、题干配图不走这里 ——
 *    那些需要保留分辨率。
 */
const OPTION_IMAGE_MAX_SIDE = 720;
const OPTION_IMAGE_QUALITY = 0.82;

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败，请换一张图片。')); };
    image.src = url;
  });
}

async function compressOptionImage(file: File): Promise<File> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return file;
  let image: HTMLImageElement;
  try { image = await loadImageElement(file); } catch { return file; }
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || !height) return file;
  const scale = Math.min(1, OPTION_IMAGE_MAX_SIDE / Math.max(width, height));
  if (scale === 1 && file.size <= 200 * 1024) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return file;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', OPTION_IMAGE_QUALITY));
  // 不支持 WebP 编码的浏览器会回退成 PNG（type 不是 image/webp）⇒ 保留原图。
  if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file;
  const base = file.name.replace(/\.[^.]+$/, '') || 'image';
  return new File([blob], `${base}.webp`, { type: 'image/webp' });
}

export function useImageUpload(scope: string, onComplete: (url: string) => void) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const busy = useRef(false);
  const depth = useRef(0);
  const mounted = useRef(true);
  const latest = useRef({scope, onComplete});
  latest.current = {scope, onComplete};
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const upload = async (file: File) => {
    if (busy.current) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('请选择 PNG、JPEG 或 WebP 图片。');
      return;
    }
    const target = scope;
    busy.current = true;
    setUploading(true);
    setError('');
    try {
      const prepared = await compressOptionImage(file);
      const result = await api.uploadWorksheetImage(prepared);
      // Switching task or deleting a row must not attach its pending upload elsewhere.
      if (mounted.current && latest.current.scope === target) latest.current.onComplete(result.url);
    } catch (cause) {
      if (mounted.current && latest.current.scope === target) setError(cause instanceof Error ? cause.message : '图片上传失败，请重试');
    } finally {
      busy.current = false;
      if (mounted.current) setUploading(false);
    }
  };

  const dropProps: HTMLAttributes<HTMLDivElement> = {
    onDragEnter(event) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); event.stopPropagation();
      depth.current++;
      if (!busy.current) setDragging(true);
    },
    onDragOver(event) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = busy.current ? 'none' : 'copy';
      if (!busy.current) setDragging(true);
    },
    onDragLeave(event) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.stopPropagation();
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    },
    onDrop(event) {
      if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.files.length) return;
      event.preventDefault(); event.stopPropagation();
      depth.current = 0;
      setDragging(false);
      if (busy.current) return;
      const files = Array.from(event.dataTransfer.files);
      if (files.length !== 1) { setError('每次请拖入一张图片。'); return; }
      void upload(files[0]);
    },
  };
  return {uploading, error, dragging, upload, dropProps};
}

export function ImageDropOverlay({label, replacing}: {label: string; replacing: boolean}) {
  return <div className="worksheet-image-drop-overlay" aria-hidden="true">
    <span className="worksheet-image-drop-icon"><EditorIcon kind="photo" size={24} /></span>
    <strong>松开鼠标，{replacing ? '替换' : '上传'}{label}</strong>
    <small>支持 PNG、JPEG、WebP · 每次一张</small>
  </div>;
}
