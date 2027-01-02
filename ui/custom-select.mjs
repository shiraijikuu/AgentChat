// 全软件统一的轻量下拉。
// 原生 <select> 继续作为值、表单、change 事件和禁用状态的唯一来源；
// 自定义层只负责显示与键鼠交互，因此既有业务监听器不需要重写。
import { nextOptionIndex, findTypeAheadIndex } from './custom-select-core.mjs';
import {t} from './i18n.mjs';

const ENHANCED = 'acSelectEnhanced';
let openController = null;

function menuIsOpen(menu) {
  if (!menu) return false;
  // Popover 关闭时不会设置 hidden 属性，不能回退成 !hidden，
  // 否则首次打开会被误判为已打开而跳过 showPopover()。
  if (menu.popover === 'manual' || menu.hasAttribute?.('popover')) {
    return typeof menu.matches === 'function' && menu.matches(':popover-open');
  }
  return !menu.hidden;
}

function setMenuOpen(menu, open) {
  if (!menu) return;
  if (menu.popover === 'manual') {
    if (open) {
      if (!menuIsOpen(menu)) {
        try { menu.showPopover(); } catch { /* 已打开或宿主暂时不可见时忽略 */ }
      }
    } else if (menuIsOpen(menu)) {
      try { menu.hidePopover(); } catch { /* 已关闭 */ }
    }
    return;
  }
  menu.hidden = !open;
}

function closeOpenMenu(restoreFocus = false) {
  if (!openController) return;
  const { select, trigger, menu } = openController;
  setMenuOpen(menu, false);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.classList.remove('is-open');
  select.classList.remove('ac-select-open');
  openController = null;
  if (restoreFocus && document.contains(trigger)) trigger.focus();
}

function isPrintableKey(e) {
  return e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
}

function enhanceSelect(select) {
  if (!(select instanceof HTMLSelectElement) || select.multiple) return null;

  let wrap = select.closest('.ac-select');
  let trigger = wrap?.querySelector('.ac-select-trigger');
  let menu = wrap?._acMenu;

  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'ac-select';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
  } else {
    wrap.classList.remove('is-disabled');
  }

  if (!trigger) {
    trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ac-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    wrap.appendChild(trigger);
  }

  if (!menu) {
    menu = document.createElement('div');
    menu.className = 'ac-select-menu';
    menu.setAttribute('role', 'listbox');
    // 设置页是原生模态 <dialog>，普通 body 浮层会被 top layer 和遮罩盖住。
    // Popover 同样进入 top layer；旧内核回退到普通 fixed 层。
    if (typeof menu.showPopover === 'function') {
      menu.popover = 'manual';
    } else {
      menu.hidden = true;
    }
    // 模态 <dialog> 会把 dialog 外的节点标记为 inert。菜单虽然能通过 Popover
    // 浮到最上层，但挂到 body 时仍可能看得见、点不中，滚轮事件也会落到遮罩/弹窗。
    // 弹窗内的菜单必须留在该 dialog 子树中；普通页面继续挂 body，避免被局部裁剪。
    const portal = select.closest('dialog') || document.body;
    portal.appendChild(menu);
    wrap._acMenu = menu;
  }

  select.classList.add('ac-select-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  if (!select.id && !select.getAttribute('aria-label')) {
    const nearbyLabel = select.closest('label');
    if (nearbyLabel) select.setAttribute('aria-label', nearbyLabel.textContent.trim());
  }

  const api = { select, wrap, trigger, menu, items: [], activeIndex: -1, typeQuery: '', typeTimer: 0 };

  function accessibleName() {
    if (select.getAttribute('aria-label')) return select.getAttribute('aria-label');
    if (select.id) {
      const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
      if (label) return label.textContent.trim();
    }
    const wrappingLabel = select.closest('label');
    if (wrappingLabel) {
      const clone = wrappingLabel.cloneNode(true);
      clone.querySelectorAll('select,.ac-select').forEach((n) => n.remove());
      const text = clone.textContent.trim();
      if (text) return text;
    }
    return select.title || t('select.label');
  }

  function selectedOption() {
    return select.selectedOptions?.[0]
      || Array.from(select.options || []).find((o) => o.index === select.selectedIndex)
      || null;
  }

  function renderMenu() {
    menu.innerHTML = '';
    api.items = [];
    const appendOption = (option) => {
      const row = document.createElement('div');
      row.className = 'ac-select-option';
      row.setAttribute('role', 'option');
      row.dataset.value = option.value;
      row.textContent = option.textContent;
      if (option.disabled) {
        row.classList.add('is-disabled');
        row.setAttribute('aria-disabled', 'true');
      }
      row.addEventListener('mouseenter', () => {
        if (option.disabled) return;
        api.activeIndex = api.items.findIndex((it) => it.option === option);
        paintActive();
      });
      row.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        choose(option);
      });
      menu.appendChild(row);
      api.items.push({ option, row });
    };

    Array.from(select.children).forEach((child) => {
      if (child.tagName === 'OPTGROUP') {
        const group = document.createElement('div');
        group.className = 'ac-select-group';
        group.textContent = child.label || '';
        menu.appendChild(group);
        Array.from(child.children).forEach((o) => {
          if (o.tagName === 'OPTION') appendOption(o);
        });
      } else if (child.tagName === 'OPTION') {
        appendOption(child);
      }
    });
    paintSelection();
  }

  function paintSelection() {
    const selected = selectedOption();
    trigger.textContent = selected ? selected.textContent : '';
    trigger.setAttribute('aria-label', `${accessibleName()}：${trigger.textContent}`);
    trigger.classList.toggle('is-placeholder', !!selected && selected.value === '');
    wrap.classList.toggle('is-disabled', select.disabled);
    trigger.disabled = select.disabled;
    trigger.setAttribute('aria-disabled', select.disabled ? 'true' : 'false');
    for (const { option, row } of api.items) {
      const on = option === selected;
      row.classList.toggle('is-selected', on);
      row.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  function paintActive() {
    api.items.forEach(({ row }, i) => row.classList.toggle('is-active', i === api.activeIndex));
    const current = api.items[api.activeIndex];
    if (current && openController?.menu === menu) {
      const r = current.row.getBoundingClientRect();
      const mr = menu.getBoundingClientRect();
      if (r.top < mr.top + 4) menu.scrollTop -= mr.top - r.top + 4;
      else if (r.bottom > mr.bottom - 4) menu.scrollTop += r.bottom - mr.bottom + 4;
    }
  }

  function positionMenu() {
    const r = trigger.getBoundingClientRect();
    const gap = 6;
    menu.style.minWidth = `${Math.max(r.width, 120)}px`;
    menu.style.maxWidth = `${Math.min(420, Math.max(r.width, window.innerWidth - 24))}px`;
    menu.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - menu.offsetWidth - 12))}px`;
    const belowSpace = window.innerHeight - r.bottom - gap - 8;
    const aboveSpace = r.top - gap - 8;
    const wantHeight = Math.min(280, menu.scrollHeight + 2);
    if (belowSpace >= Math.min(180, wantHeight) || belowSpace >= aboveSpace) {
      menu.style.top = `${r.bottom + gap}px`;
      menu.style.maxHeight = `${Math.max(96, belowSpace)}px`;
      menu.classList.remove('opens-up');
    } else {
      menu.style.maxHeight = `${Math.max(96, aboveSpace)}px`;
      menu.style.top = `${Math.max(8, r.top - gap - menu.offsetHeight)}px`;
      menu.classList.add('opens-up');
    }
  }

  function open() {
    if (select.disabled || !api.items.length) return;
    if (openController && openController.menu !== menu) closeOpenMenu();
    openController = { select, trigger, menu, api };
    renderMenu();
    setMenuOpen(menu, true);
    positionMenu();
    trigger.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    select.classList.add('ac-select-open');
    const selected = selectedOption();
    api.activeIndex = Math.max(0, api.items.findIndex((it) => it.option === selected));
    paintActive();
    requestAnimationFrame(positionMenu);
  }

  function close() {
    if (openController?.menu === menu) closeOpenMenu();
  }

  function toggle() {
    if (openController?.menu !== menu || !menuIsOpen(menu)) open();
    else close();
  }

  function choose(option) {
    if (!option || option.disabled) return;
    if (select.value !== option.value) {
      select.value = option.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      paintSelection();
    }
    closeOpenMenu();
    trigger.focus();
  }

  function move(key) {
    api.activeIndex = nextOptionIndex(
      api.activeIndex,
      key,
      api.items.length,
      (i) => !api.items[i].option.disabled,
    );
    paintActive();
  }

  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    if (!select.disabled) toggle();
  });

  select.addEventListener('click', (e) => {
    // label[for] 会把点击转发给原生 select；阻止不可见原生控件弹出系统菜单。
    e.preventDefault();
    e.stopPropagation();
    if (!select.disabled) toggle();
  });
  select.addEventListener('focus', () => trigger.focus());

  trigger.addEventListener('keydown', (e) => {
    if (select.disabled) return;
    const openNow = menuIsOpen(menu);
    if (!openNow && ['Enter', ' ', 'ArrowDown', 'Down', 'ArrowUp', 'Up'].includes(e.key)) {
      e.preventDefault();
      open();
      if (e.key === 'ArrowUp' || e.key === 'Up') move('End');
      return;
    }
    if (!openNow) return;

    if (['ArrowDown', 'Down', 'ArrowUp', 'Up', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      move(e.key);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const item = api.items[api.activeIndex];
      if (item) choose(item.option);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeOpenMenu(true);
    } else if (e.key === 'Tab') {
      closeOpenMenu();
    } else if (isPrintableKey(e)) {
      e.preventDefault();
      const now = Date.now();
      if (now - api.typeTimer > 650) api.typeQuery = '';
      api.typeTimer = now;
      api.typeQuery += e.key.toLocaleLowerCase();
      const idx = findTypeAheadIndex(
        api.items.map((it) => ({ label: it.option.textContent, disabled: it.option.disabled })),
        api.typeQuery,
        api.activeIndex,
      );
      if (idx >= 0) {
        api.activeIndex = idx;
        paintActive();
      }
    }
  });

  select.addEventListener('change', paintSelection);

  // 业务代码大量使用 select.value = ... / select.innerHTML = ...，
  // 属性变更不会触发 MutationObserver，因此补 value/selectedIndex 两个 IDL setter。
  if (!select.dataset.acValuePatched) {
    const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    const indexDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
    if (valueDesc?.set && valueDesc?.get) {
      Object.defineProperty(select, 'value', {
        configurable: true,
        enumerable: valueDesc.enumerable,
        get() { return valueDesc.get.call(this); },
        set(v) {
          valueDesc.set.call(this, v);
          queueMicrotask(paintSelection);
        },
      });
    }
    if (indexDesc?.set && indexDesc?.get) {
      Object.defineProperty(select, 'selectedIndex', {
        configurable: true,
        enumerable: indexDesc.enumerable,
        get() { return indexDesc.get.call(this); },
        set(v) {
          indexDesc.set.call(this, v);
          queueMicrotask(paintSelection);
        },
      });
    }
    select.dataset.acValuePatched = '1';
  }

  const observer = new MutationObserver(() => {
    if (!document.contains(select)) {
      if (openController?.menu === menu) closeOpenMenu();
      observer.disconnect();
      menu.remove();
      return;
    }
    renderMenu();
    if (openController?.menu === menu) positionMenu();
  });
  observer.observe(select, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'label', 'selected'],
  });

  const form = select.form;
  if (form && !form.dataset.acSelectResetBound) {
    form.dataset.acSelectResetBound = '1';
    form.addEventListener('reset', () => setTimeout(() => {
      form.querySelectorAll('select.ac-select-native').forEach((s) => s._acApi?.paintSelection());
    }, 0));
  }

  select._acApi = { refresh: renderMenu, close, open, paintSelection };
  renderMenu();
  return api;
}

function enhanceAll(root = document) {
  const scope = root instanceof Element ? root : document;
  scope.querySelectorAll?.('select:not([data-ac-enhanced])').forEach((s) => {
    s.dataset.acEnhanced = '1';
    enhanceSelect(s);
  });
}

function boot() {
  enhanceAll(document);
  document.addEventListener('pointerdown', (e) => {
    if (!openController) return;
    if (e.target.closest?.('.ac-select-menu') || e.target.closest?.('.ac-select')) return;
    closeOpenMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openController) {
      e.preventDefault();
      closeOpenMenu(true);
    }
  });
  window.addEventListener('resize', () => closeOpenMenu());
  document.addEventListener('close', (e) => {
    if (e.target instanceof HTMLDialogElement
      && openController?.menu
      && e.target.contains(openController.menu)) {
      closeOpenMenu();
    }
  }, true);
  window.addEventListener('scroll', (e) => {
    if (!openController) return;
    if (e.target instanceof Node && openController.menu.contains(e.target)) return;
    closeOpenMenu();
  }, true);

  const mo = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (!(node instanceof Element)) return;
        if (node.matches?.('select')) enhanceAll(node.parentNode || document);
        enhanceAll(node);
      });
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
else boot();

globalThis.ACSelects = { enhanceAll, enhanceSelect, closeOpenMenu, menuIsOpen };
