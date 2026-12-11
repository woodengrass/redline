// Screenshots for notes. Default: render the DOM to a canvas (modern-screenshot),
// recreating document and inner-container scroll positions. Optional "tab capture"
// uses getDisplayMedia on the current tab: pixel-perfect (WebGL, maps, video) but
// Chrome asks once per page load.

let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;

export function tabCaptureActive() { return !!stream?.active; }

export async function startTabCapture(): Promise<boolean> {
  if (stream?.active) return true;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser', frameRate: 5 },
      audio: false,
      // Chrome-only hints: offer this tab first, don't ask to pick a window.
      preferCurrentTab: true, selfBrowserSurface: 'include',
    } as DisplayMediaStreamOptions);
    video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    stream.getVideoTracks()[0].addEventListener('ended', () => { stream = null; video = null; });
    return true;
  } catch { stream = null; return false; }
}

export function stopTabCapture() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null; video = null;
}

const frames = (n: number) => new Promise<void>(r => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });

type FrameMeta = { captureTime?: number };
type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?(cb: (now: number, meta: FrameMeta) => void): number };

/**
 * Resolves on the first video frame captured after `since`, so the overlay (pins, popover) that was
 * just hidden is not in it. The stream runs at 5 fps and a slow page paints late, so a fixed wait could
 * still catch an old frame. Without captureTime, the second new frame; never more than `max` ms.
 */
function frameAfter(v: FrameVideo, since: number, max = 800): Promise<void> {
  return new Promise(resolve => {
    const t = setTimeout(resolve, max);
    if (!v.requestVideoFrameCallback) { clearTimeout(t); setTimeout(resolve, 250); return; }
    let seen = 0;
    const next = () => v.requestVideoFrameCallback!((_, meta) => {
      if (meta.captureTime !== undefined ? meta.captureTime >= since : ++seen >= 2) { clearTimeout(t); resolve(); }
      else next();
    });
    next();
  });
}

async function grabTab(host: HTMLElement): Promise<HTMLCanvasElement> {
  const prev = host.style.visibility;
  host.style.visibility = 'hidden';
  await frames(2);   // the hidden overlay is painted
  await frameAfter(video!, performance.now());
  const v = video!;
  const c = document.createElement('canvas');
  c.width = innerWidth; c.height = innerHeight;
  c.getContext('2d')!.drawImage(v, 0, 0, v.videoWidth, v.videoHeight, 0, 0, c.width, c.height);
  host.style.visibility = prev;
  return c;
}

export interface Mark { box?: [number, number, number, number]; sketch?: SVGSVGElement | null; crop?: boolean }

/**
 * Screenshot of the viewport with the target outlined in red (and a sketch drawn
 * on top), cropped around the target unless crop is false. Returns a PNG data URL.
 */
export async function screenshot(host: HTMLElement, mark: Mark): Promise<string | undefined> {
  let shot: HTMLCanvasElement;
  try { shot = tabCaptureActive() ? await grabTab(host) : await (await import('./dom-capture.ts')).renderDom(host); }
  catch (e) { console.warn('[redline] screenshot failed', e); return undefined; }

  const k = shot.width / innerWidth;
  const out = document.createElement('canvas');
  let [sx, sy, sw, sh] = [0, 0, innerWidth, innerHeight];
  if (mark.box && mark.crop !== false) {
    const [x, y, w, h] = mark.box;
    const pad = 160;
    sx = Math.max(0, x - pad); sy = Math.max(0, y - pad);
    sw = Math.min(innerWidth, x + w + pad) - sx; sh = Math.min(innerHeight, y + h + pad) - sy;
    // Keep some context for small targets.
    if (sw < 640) { const grow = Math.min(640, innerWidth) - sw; sx = Math.max(0, Math.min(sx - grow / 2, innerWidth - sw - grow)); sw += grow; }
    if (sh < 360) { const grow = Math.min(360, innerHeight) - sh; sy = Math.max(0, Math.min(sy - grow / 2, innerHeight - sh - grow)); sh += grow; }
  }
  out.width = Math.round(sw * k); out.height = Math.round(sh * k);
  const g = out.getContext('2d')!;
  g.drawImage(shot, sx * k, sy * k, sw * k, sh * k, 0, 0, out.width, out.height);
  g.scale(k, k);
  g.translate(-sx, -sy);

  if (mark.box) {
    const [x, y, w, h] = mark.box;
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(0,0,0,.35)';
    g.strokeRect(x - 4, y - 4, w + 8, h + 8);
    g.strokeStyle = '#ff2d55';
    g.lineWidth = 2;
    g.strokeRect(x - 3, y - 3, w + 6, h + 6);
  }
  if (mark.sketch) {
    const xml = new XMLSerializer().serializeToString(mark.sketch);
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    await img.decode().catch(() => undefined);
    g.drawImage(img, 0, 0, innerWidth, innerHeight);
  }
  return out.toDataURL('image/png');
}
