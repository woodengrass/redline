import { domToCanvas } from 'modern-screenshot';

const SHIFT = 'data-redline-shift';

// These are the inline CSS properties modern-screenshot scans for image URLs.
const IMAGE_PROPERTIES = ['background-image', 'border-image-source', '-webkit-border-image', '-webkit-mask-image', 'list-style-image'];

function keepInlineSvgUrls(style: CSSStyleDeclaration) {
  for (const property of IMAGE_PROPERTIES) {
    const value = style.getPropertyValue(property);
    // The capture library's URL matcher stops at quotes inside the data URL
    // and can mistake an SVG's internal url(%23id) for a separate image.
    const encoded = value.replace(/url\("(data:image\/svg\+xml[;,](?:\\.|[^"\\])*)"\)/gi, (_, url: string) => {
      const quoted = url.replace(/\\.|'/g, char => char === "'" ? '%27' : char === '\\"' ? '%22' : char);
      return `url("${quoted}")`;
    });
    if (encoded !== value) style.setProperty(property, encoded, style.getPropertyPriority(property));
  }
}

/**
 * Wholly below the viewport, so never in the shot: left out of the clone, which on a long page saves
 * most of the cloning, style copying and image fetching. Only below (removing content above or beside
 * would move what is visible), and only boxes with a size: a zero-size portal root at the end of
 * <body> can still hold an open menu or dialog positioned on screen.
 */
const belowView = (n: Node) => {
  if (!(n instanceof Element)) return false;
  const r = n.getBoundingClientRect();
  return r.top >= innerHeight && r.width > 0 && r.height > 0;
};

export async function renderDom(host: HTMLElement): Promise<HTMLCanvasElement> {
  // Mark children of every scrolled container (and of <body> for the page scroll)
  // so their clones can be translated by the scroll offset.
  const marked: Element[] = [];
  const mark = (parent: Element, dx: number, dy: number) => {
    for (const c of Array.from(parent.children)) {
      if (c === host || getComputedStyle(c).position === 'fixed') continue;
      c.setAttribute(SHIFT, `${dx},${dy}`);
      marked.push(c);
    }
  };
  if (scrollX || scrollY) mark(document.body, scrollX, scrollY);
  const all = document.body.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if ((el.scrollTop || el.scrollLeft) && el !== document.body) mark(el, el.scrollLeft, el.scrollTop);
  }
  const bg = getComputedStyle(document.body).backgroundColor;
  const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
  try {
    return await domToCanvas(document.documentElement, {
      width: innerWidth,
      height: innerHeight,
      scale: Math.min(devicePixelRatio || 1, 2),
      backgroundColor: !/rgba\(0, 0, 0, 0\)|transparent/.test(htmlBg) ? htmlBg : !/rgba\(0, 0, 0, 0\)|transparent/.test(bg) ? bg : '#ffffff',
      filter: n => n !== host && !belowView(n),
      timeout: 4000,
      style: { overflow: 'hidden' },
      onCloneEachNode: (n: Node) => {
        if (!(n instanceof Element)) return;
        if (n instanceof HTMLElement) keepInlineSvgUrls(n.style);
        const s = n.getAttribute(SHIFT);
        if (!s) return;
        const [dx, dy] = s.split(',').map(Number);
        (n as HTMLElement).style.translate = `${-dx}px ${-dy}px`;
        n.removeAttribute(SHIFT);
      },
    });
  } finally {
    for (const el of marked) el.removeAttribute(SHIFT);
  }
}
