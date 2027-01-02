import {bindText,bindAttr,bindStatic} from './i18n.mjs';
// AgentChat 统一本地图片组件：懒加载、缺失占位、原图查看、缩放拖动和保存。
// 不压缩、不转存原图；频道消息、声明式卡片和项目 Markdown 共用这一份实现。

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|avif)(?:[?#].*)?$/i;
const RELEASE_DELAY_MS = 45_000;
const releaseTimers = new WeakMap();

function cancelRelease(img) {
  const timer = releaseTimers.get(img);
  if (timer) {
    clearTimeout(timer);
    releaseTimers.delete(img);
  }
}

function scheduleRelease(img) {
  if (releaseTimers.has(img) || !img.complete || !img.naturalWidth) return;
  const timer = setTimeout(() => {
    releaseTimers.delete(img);
    if (!img.isConnected || img.dataset.acVisible === '1') return;
    if (!img.dataset.src && img.currentSrc) img.dataset.src = img.currentSrc;
    img.dataset.released = '1';
    img.removeAttribute('src');
  }, RELEASE_DELAY_MS);
  releaseTimers.set(img, timer);
}

// 提前少量预加载；长时间远离视口后释放解码结果，再次靠近时复用 HTTP 缓存重新解码。
// 不删除原图、不压缩、不另存文件；CSS 保留宽高比，避免消息流高度跳动。
const lazyObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        // 观察按钮容器而不是尚未加载的 img：无 src/hidden 的图片可能没有可观察盒，
        // 直接观察 img 会形成“不可见所以不加载、不加载所以没有尺寸”的死锁。
        const img = entry.target._acImage || entry.target;
        if (!img) continue;
        if (entry.isIntersecting) {
          cancelRelease(img);
          img.dataset.acVisible = '1';
          if (img.dataset.src && !img.getAttribute('src')) {
            img.dataset.released = '0';
            img.src = img.dataset.src;
          }
        } else {
          img.dataset.acVisible = '0';
          scheduleRelease(img);
        }
      }
    }, { rootMargin: '320px 0px', threshold: 0.01 })
  : null;

export function isImagePath(value) {
  return IMAGE_RE.test(String(value || '').split(/[?#]/)[0]);
}

export function localImageUrl(filePath) {
  return `/api/local-image?path=${encodeURIComponent(String(filePath || ''))}`;
}

export function imageSource(ref = {}) {
  if (ref.url && /^https?:\/\//i.test(ref.url)) return ref.url;
  if (ref.path) return localImageUrl(ref.path);
  return '';
}

function fileNameOf(ref) {
  const p = ref.path || '';
  try { return decodeURIComponent(p.split(/[\\/]/).pop() || 'image'); } catch { return p.split(/[\\/]/).pop() || 'image'; }
}

let viewerEl = null;
let viewerImg = null;
let viewerScale = 1;
let viewerX = 0;
let viewerY = 0;
let drag = null;
let removeTimer = null;

function applyTransform() {
  if (viewerImg) viewerImg.style.transform = `translate(${viewerX}px, ${viewerY}px) scale(${viewerScale})`;
}

function releaseDrag(img = viewerImg) {
  const pointerId = drag?.pointerId;
  drag = null;
  if (!img) return;
  img.classList.remove('dragging');
  if (pointerId != null && typeof img.hasPointerCapture === 'function' && img.hasPointerCapture(pointerId)) {
    img.releasePointerCapture(pointerId);
  }
}

function closeViewer() {
  const el = viewerEl;
  const img = viewerImg;
  if (!el) return;
  if (removeTimer) clearTimeout(removeTimer);
  removeTimer = null;
  releaseDrag(img);
  el.classList.remove('open');
  el.inert = true;
  el.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('ac-viewer-open');
  viewerEl = null;
  viewerImg = null;
  // 必须捕获本次 el：模块变量会在动画结束前置空，不能在回调里再读 viewerEl。
  removeTimer = setTimeout(() => {
    el.remove();
    removeTimer = null;
  }, 160);
}

function openViewer(ref) {
  closeViewer();
  if (removeTimer) {
    clearTimeout(removeTimer);
    removeTimer = null;
  }
  // 连续打开另一张时，上一层可能还在淡出；立即移除，避免透明节点叠加。
  document.querySelectorAll('.ac-image-viewer').forEach((node) => node.remove());
  const src = imageSource(ref);
  if (!src) return;
  viewerScale = 1; viewerX = 0; viewerY = 0;
  viewerEl = document.createElement('div');
  viewerEl.className = 'ac-image-viewer';
  viewerEl.innerHTML = `
    <div class="ac-iv-backdrop"></div>
    <div class="ac-iv-bar">
      <span class="ac-iv-name"></span>
      <a class="ac-iv-save" download data-ui-text="image.savedOriginal">保存原图</a>
      <button type="button" class="ac-iv-btn" data-act="zoom-out" data-ui-aria="native.menu.zoomOut" aria-label="缩小">−</button>
      <span class="ac-iv-zoom">100%</span>
      <button type="button" class="ac-iv-btn" data-act="zoom-in" data-ui-aria="native.menu.zoomIn" aria-label="放大">＋</button>
      <button type="button" class="ac-iv-btn" data-act="reset" data-ui-aria="image.reset" data-ui-text="image.reset" aria-label="复位">复位</button>
      <button type="button" class="ac-iv-btn ac-iv-close" data-act="close" data-ui-aria="common.close" aria-label="关闭">×</button>
    </div>
    <div class="ac-iv-stage">
      <img alt="" draggable="false">
      <div class="ac-iv-error" hidden data-ui-text="image.loadFailed">图片无法加载，文件可能已移动、删除或不在授权目录。</div>
    </div>`;
  document.body.appendChild(viewerEl);bindStatic(viewerEl);
  document.body.classList.add('ac-viewer-open');
  viewerImg = viewerEl.querySelector('img');
  const name = fileNameOf(ref);
  viewerEl.querySelector('.ac-iv-name').textContent = ref.alt || name;
  const save = viewerEl.querySelector('.ac-iv-save');
  save.href = src;
  save.setAttribute('download', name);
  viewerImg.src = src;
  viewerImg.alt = ref.alt || name;
  viewerImg.addEventListener('load', applyTransform);
  viewerImg.addEventListener('error', () => {
    viewerEl.querySelector('.ac-iv-error').hidden = false;
  });
  viewerEl.querySelector('.ac-iv-backdrop').addEventListener('click', closeViewer);
  viewerEl.querySelector('.ac-iv-close').addEventListener('click', closeViewer);
  viewerEl.querySelector('[data-act="zoom-in"]').addEventListener('click', () => setZoom(viewerScale + 0.18));
  viewerEl.querySelector('[data-act="zoom-out"]').addEventListener('click', () => setZoom(viewerScale - 0.18));
  viewerEl.querySelector('[data-act="reset"]').addEventListener('click', () => {
    viewerScale = 1; viewerX = 0; viewerY = 0; applyTransform();
  });
  viewerEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    setZoom(viewerScale + (e.deltaY < 0 ? 0.12 : -0.12));
  }, { passive: false });
  viewerImg.addEventListener('pointerdown', (e) => {
    if (viewerScale <= 1 || e.button !== 0) return;
    e.preventDefault();
    drag = { pointerId: e.pointerId, x: e.clientX - viewerX, y: e.clientY - viewerY };
    viewerImg.setPointerCapture(e.pointerId);
    viewerImg.classList.add('dragging');
  });
  viewerImg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    viewerX = e.clientX - drag.x;
    viewerY = e.clientY - drag.y;
    applyTransform();
  });
  const endDrag = (e) => releaseDrag(e?.currentTarget || viewerImg);
  viewerImg.addEventListener('pointerup', endDrag);
  viewerImg.addEventListener('pointercancel', endDrag);
  requestAnimationFrame(() => viewerEl?.classList.add('open'));
}

function setZoom(next) {
  viewerScale = Math.min(6, Math.max(0.35, next));
  if (viewerScale <= 1) { viewerX = 0; viewerY = 0; }
  if (viewerEl) viewerEl.querySelector('.ac-iv-zoom').textContent = `${Math.round(viewerScale * 100)}%`;
  applyTransform();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && viewerEl) {
    e.preventDefault();
    e.stopPropagation();
    closeViewer();
  }
}, true);

// 拖图过程中窗口失焦或被托盘隐藏时，浏览器可能不再补发 pointerup；
// 主动释放指针捕获和拖拽态，避免恢复窗口后图片仍粘住指针。
window.addEventListener('blur', () => releaseDrag());

export function createImage(ref = {}, options = {}) {
  const src = imageSource(ref);
  const frame = document.createElement('button');
  frame.type = 'button';
  frame.className = `ac-media${options.compact ? ' compact' : ''}`;
  bindAttr(frame,'aria-label','image.view',{name:ref.alt||fileNameOf(ref)});
  const placeholder = document.createElement('span');
  placeholder.className = 'ac-media-ph';
  bindText(placeholder,'image.loading');
  const img = document.createElement('img');
  img.alt = ref.alt || fileNameOf(ref);
  img.loading = 'lazy';
  img.decoding = 'async';
  img.dataset.src = src;
  img.addEventListener('load', () => {
    if (img.naturalWidth && img.naturalHeight) {
      frame.style.setProperty('--image-ratio', `${img.naturalWidth} / ${img.naturalHeight}`);
    }
    img.dataset.loaded = '1';
    placeholder.hidden = true;
  });
  img.addEventListener('error', () => {
    img.dataset.error = '1';
    placeholder.hidden = false;
    placeholder.classList.add('error');
    bindText(placeholder,ref.path?'image.missingReveal':'image.unavailable');
    if(ref.path)bindAttr(frame,'title','image.failureHint',{path:ref.path});
  });
  frame.append(placeholder, img);
  frame._acImage = img;
  frame.addEventListener('click', () => {
    if (img.dataset.error && ref.path) {
      fetch('/api/project-space/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: ref.path, action: 'reveal' }),
      }).catch(() => {});
      return;
    }
    openViewer(ref);
  });
  if (lazyObserver) lazyObserver.observe(frame);
  else img.src = src;
  return frame;
}

export function mountImage(container, ref, options = {}) {
  const node = createImage(ref, options);
  container.appendChild(node);
  return node;
}

function barePath(value) {
  return String(value || '').replace(/:(\d+)(?:-(\d+))?$/, '');
}

// 频道正文里的本地路径引用已经由服务端解析为 a.fref。这里只增强图片类型，
// 不改变原链接“复制路径 + 系统打开”的既有行为。
export function scanMessageImages(root = document) {
  const messages = root.querySelectorAll('.msg:not([data-ac-images])');
  messages.forEach((msg) => {
    const links = [...msg.querySelectorAll('a.fref[data-path]')]
      .filter((a) => isImagePath(barePath(a.dataset.path)));
    if (!links.length) {
      msg.dataset.acImages = '1';
      return;
    }
    const bubble = msg.querySelector('.bubble') || msg;
    let gallery = bubble.querySelector(':scope > .ac-image-gallery');
    if (!gallery) {
      gallery = document.createElement('div');
      gallery.className = 'ac-image-gallery';
      bubble.appendChild(gallery);
    }
    const seen = new Set();
    for (const a of links) {
      const path = barePath(a.dataset.path);
      const key = path.toLowerCase();
      if (seen.has(key) || [...gallery.children].some((n) => n.dataset?.pathKey === key)) continue;
      seen.add(key);
      const item = createImage({ path, alt: path.split(/[\\/]/).pop() });
      item.dataset.pathKey = key;
      gallery.appendChild(item);
    }
    msg.dataset.acImages = '1';
  });
}

export function watchMessageImages() {
  const stream = document.querySelector('#stream') || document.body;
  scanMessageImages(stream);
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      m.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        if (node.matches?.('.msg')) scanMessageImages(node.parentElement || document);
        else if (node.querySelector?.('.msg')) scanMessageImages(node);
      });
    }
  });
  observer.observe(stream, { childList: true, subtree: true });
  return observer;
}

// 完整可见 + 窗口活动 + 未最小化时才运行持续动态效果。
// 普通图片/静态内容不要套用；没有持续计算时也不应创建空轮询。
export function createVisibilityGate(element, onChange) {
  if (!element || typeof onChange !== 'function') return { destroy() {} };
  let intersecting = false;
  let visible = document.visibilityState === 'visible';
  let focused = document.hasFocus();
  let active = false;
  const update = () => {
    const next = intersecting && visible && focused;
    if (next !== active) {
      active = next;
      element.dataset.dynamicActive = active ? '1' : '0';
      onChange(active);
    }
  };
  const io = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
        intersecting = entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.98);
        update();
      }, { threshold: [0, 0.98, 1] })
    : null;
  io?.observe(element);
  const onVis = () => { visible = document.visibilityState === 'visible'; update(); };
  const onFocus = () => { focused = true; update(); };
  const onBlur = () => { focused = false; update(); };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  update();
  return {
    destroy() {
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    },
  };
}

window.AgentChatImages = {
  isImagePath,
  localImageUrl,
  createImage,
  mountImage,
  scanMessageImages,
  watchMessageImages,
  createVisibilityGate,
};
