export const embeddedVideoStyles = `
.ppt-video { position:absolute; inset:0 auto auto 0; transform-origin:0 0; visibility:hidden; pointer-events:auto; }
.ppt-video video::-webkit-media-controls { display:none !important; }
.ppt-video video { cursor:pointer; }
.ppt-video button { cursor:pointer; color:white; background:#172337; border:0; font:inherit; }
.ppt-video button:focus-visible, .ppt-video input:focus-visible { outline:2px solid white; outline-offset:2px; }
.ppt-video__start { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%);
  display:grid; place-items:center; width:66px; height:66px; border-radius:50%; opacity:.94; }
.ppt-video__start::before { content:''; width:0; height:0; border-top:11px solid transparent;
  border-bottom:11px solid transparent; border-left:18px solid white; margin-left:4px; }
.ppt-video__start[hidden] { display:none; }
.ppt-video__bar { position:absolute; inset:auto 0 0; display:flex; align-items:center; gap:10px; padding:8px 12px;
  background:linear-gradient(transparent, #111b29dd); color:white; font:14px system-ui,sans-serif; }
.ppt-video__bar button { display:grid; place-items:center; flex:none; width:32px; height:30px; border-radius:5px; padding:0; }
.ppt-video__bar svg { width:18px; height:18px; }
.ppt-video__bar input { flex:1; min-width:0; accent-color:#a6c5f7; }
.ppt-video[data-playing]:not(:hover):not(:focus-within) .ppt-video__bar { opacity:0; }
`;

function setVideoButtonIcon(button: HTMLButtonElement, label: string, drawing: string) {
  if (button.getAttribute('aria-label') === label) return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = button.ownerDocument.createElementNS(ns, 'svg');
  const path = button.ownerDocument.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('d', drawing);
  svg.append(path);
  button.setAttribute('aria-label', label);
  button.title = label;
  button.replaceChildren(svg);
}

function createVideoPlayer(video: HTMLVideoElement, onError: () => void) {
  const doc = video.ownerDocument;
  const box = doc.createElement('div');
  box.className = 'ppt-video';
  box.dataset.mediaControls = '';
  video.controls = false;
  video.playsInline = true;
  const start = doc.createElement('button');
  start.type = 'button';
  start.className = 'ppt-video__start';
  start.setAttribute('aria-label', '播放视频');
  const bar = doc.createElement('div');
  bar.className = 'ppt-video__bar';
  const toggle = doc.createElement('button');
  toggle.type = 'button';
  const seek = doc.createElement('input');
  seek.type = 'range';
  seek.min = '0';
  seek.max = '0';
  seek.step = 'any';
  seek.setAttribute('aria-label', '视频进度');
  const mute = doc.createElement('button');
  mute.type = 'button';

  function sync() {
    const playing = !video.paused && !video.ended;
    start.hidden = playing;
    box.toggleAttribute('data-playing', playing);
    setVideoButtonIcon(toggle, playing ? '暂停视频' : '播放视频',
      playing ? 'M9 5v14M15 5v14' : 'M8 5v14l11-7z');
    const speaker = 'M4 9v6h4l5 4V5l-5 4z';
    setVideoButtonIcon(mute, video.muted ? '取消静音' : '静音',
      speaker + (video.muted ? ' M16 9l5 6m0-6-5 6' : ' M16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12'));
    seek.disabled = !Number.isFinite(video.duration);
    seek.max = seek.disabled ? '0' : String(video.duration);
    seek.value = String(video.currentTime);
  }
  function play() {
    if (video.ended) video.currentTime = 0;
    void video.play().catch(() => { if (video.isConnected) onError(); });
  }
  function togglePlayback() {
    if (video.paused || video.ended) play();
    else video.pause();
  }
  start.addEventListener('click', play);
  video.addEventListener('click', togglePlayback);
  toggle.addEventListener('click', togglePlayback);
  seek.addEventListener('input', () => { video.currentTime = Number(seek.value); });
  mute.addEventListener('click', () => { video.muted = !video.muted; });
  for (const event of ['play', 'pause', 'ended', 'durationchange', 'timeupdate', 'volumechange']) {
    video.addEventListener(event, sync);
  }
  bar.append(toggle, seek, mute);
  box.append(video, start, bar);
  sync();
  return box;
}

// The isolated SVG keeps the original media geometry. Create a fresh native
// video in the parent document so playback and user gestures stay in one frame.
export function alignEmbeddedVideos(host: HTMLElement, overlay: HTMLElement, onError: () => void) {
  const frameWindow = host.ownerDocument.defaultView;
  const playbackWindow = overlay.ownerDocument.defaultView;
  if (!frameWindow || !playbackWindow) return { sync: () => {}, dispose: () => {} };
  const view = frameWindow;
  const playbackView = playbackWindow;
  const videos = new Map<SVGForeignObjectElement, { video: HTMLVideoElement; box: HTMLDivElement }>();
  let frame = 0;
  let stopped = false;

  function align() {
    frame = 0;
    const bounds = host.getBoundingClientRect();
    for (const [slot, { box }] of videos) {
      const transform = slot.getScreenCTM();
      if (!transform) {
        box.style.visibility = 'hidden';
        continue;
      }
      const x = slot.x.baseVal.value;
      const y = slot.y.baseVal.value;
      const { a, b, c, d, e, f } = transform;
      const xOffset = a * x + c * y + e - bounds.left;
      const yOffset = b * x + d * y + f - bounds.top;
      const slotStyle = view.getComputedStyle(slot);
      box.style.width = `${slot.width.baseVal.value}px`;
      box.style.height = `${slot.height.baseVal.value}px`;
      box.style.transform = `matrix(${a},${b},${c},${d},${xOffset},${yOffset})`;
      let opacity = Number(slotStyle.opacity);
      let displayed = slotStyle.display !== 'none';
      for (let node = slot.parentElement; node && node !== host; node = node.parentElement) {
        const style = view.getComputedStyle(node);
        opacity *= Number(style.opacity);
        displayed &&= style.display !== 'none';
      }
      box.style.opacity = String(opacity);
      box.style.visibility = displayed ? slotStyle.visibility : 'hidden';
    }
    if (!stopped && videos.size) frame = playbackView.requestAnimationFrame(align);
  }

  function localBlob(value: string | null) {
    try {
      const url = new URL(value ?? '');
      return url.protocol === 'blob:' && url.origin === overlay.ownerDocument.location.origin ? url.href : undefined;
    } catch {
      return undefined;
    }
  }

  function removePlayer(slot: SVGForeignObjectElement, { video, box }: { video: HTMLVideoElement; box: HTMLDivElement }) {
    video.pause();
    box.remove();
    video.removeAttribute('src');
    video.load();
    videos.delete(slot);
  }

  function sync() {
    // Web-PPT appends the incoming layer last and may keep outgoing layers
    // mounted for a transition. Only the incoming slide can own a player.
    const activeLayer = host.lastElementChild;
    for (const [slot, player] of videos) {
      if (!activeLayer?.contains(slot)) removePlayer(slot, player);
    }
    if (!activeLayer) return;
    for (const embedded of activeLayer.querySelectorAll<HTMLVideoElement>('foreignObject video')) {
      const slot = embedded.closest<SVGForeignObjectElement>('foreignObject');
      const source = localBlob(embedded.getAttribute('src'));
      if (!slot || !source || videos.has(slot)) continue;
      const video = overlay.ownerDocument.createElement('video');
      const poster = localBlob(embedded.getAttribute('poster'));
      if (poster) video.poster = poster;
      video.preload = 'metadata';
      video.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;background:#000';
      const box = createVideoPlayer(video, onError);
      videos.set(slot, { video, box });
      embedded.remove();
      overlay.append(box);
      video.src = source;
    }
    if (!frame && videos.size) align();
  }

  const observer = new MutationObserver(sync);
  observer.observe(host, { childList: true, subtree: true });
  sync();
  return {
    sync,
    dispose() {
      stopped = true;
      observer.disconnect();
      playbackView.cancelAnimationFrame(frame);
      for (const [slot, player] of videos) removePlayer(slot, player);
    },
  };
}
