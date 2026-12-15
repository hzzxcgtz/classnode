'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';

/** 编辑页的图片放大查看层：点缩略图打开，点背景 / × / Esc 关闭。 */
export function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return createPortal(
    <div className="worksheet-image-lightbox" role="dialog" aria-modal="true" aria-label={alt} onClick={onClose}>
      <button type="button" className="worksheet-image-lightbox-close" aria-label="关闭大图" onClick={onClose}>×</button>
      <img src={src} alt={alt} onClick={event => event.stopPropagation()} />
    </div>,
    document.body,
  );
}
