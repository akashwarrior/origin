// Runs inside authenticated preview documents, never in the Origin window.
(() => {
  const origin = document.currentScript.dataset.parent;
  document.currentScript.remove();
  const send = (type, data) => parent.postMessage({ type, ...data }, origin);

  function bounds({ left, top, width, height }) {
    return {
      x: Math.round(left),
      y: Math.round(top),
      width: Math.round(width),
      height: Math.round(height),
    };
  }

  function selectorFor(el) {
    let selector = '';
    for (let cur = el; cur; cur = cur.parentElement) {
      const suffix = selector ? ' > ' + selector : '';
      if (cur.id) {
        const byId = '#' + CSS.escape(cur.id);
        if (document.querySelectorAll(byId).length === 1) {
          selector = byId + suffix;
          break;
        }
      }
      let part = CSS.escape(cur.localName);
      if (cur.parentElement) {
        const tag = cur.localName;
        const siblings = Array.from(cur.parentElement.children).filter(
          child => child.localName === tag,
        );
        if (siblings.length > 1) {
          part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
        }
      }
      selector = part + suffix;
      if (cur === document.body || selector.length > 500) {
        break;
      }
    }
    if (selector.length > 500) {
      return null;
    }
    const matches = document.querySelectorAll(selector);
    if (matches.length !== 1 || matches[0] !== el) {
      return null;
    }
    return selector;
  }

  function componentHint(el) {
    const key = Object.keys(el).find(name => name.startsWith('__reactFiber$'));
    if (!key) {
      return;
    }
    let fiber = el[key];
    for (let depth = 0; fiber && depth < 12; depth++) {
      const { type, _debugSource: source } = fiber;
      const name =
        typeof type === 'function' && (type.displayName || type.name);
      if (name && /^[A-Z]/.test(name)) {
        return source?.fileName
          ? `${name} (${source.fileName}:${source.lineNumber ?? 1})`
          : name;
      }
      fiber = fiber._debugOwner ?? fiber.return;
    }
  }

  function inspect(px, py) {
    const el = document.elementFromPoint(px, py);
    if (!(el instanceof Element) || el === document.documentElement) {
      return null;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    const selector = selectorFor(el);
    if (!selector) {
      return null;
    }
    const styles = getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    const text = (el.textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    return {
      rect: bounds(rect),
      tagName: tag,
      selector,
      text,
      isMedia: ['img', 'svg', 'video', 'canvas', 'picture'].includes(tag),
      componentHint: componentHint(el),
      styles: {
        'font-family':
          styles.fontFamily.split(',')[0]?.replace(/["']/g, '').trim() ||
          'sans-serif',
        'font-size': styles.fontSize,
        color: styles.color,
        opacity: `${Math.round(Number.parseFloat(styles.opacity || '1') * 100)}%`,
        'background-color': styles.backgroundColor,
        'object-fit': styles.objectFit || 'fill',
        width: `${Math.round(rect.width)}px`,
        height: `${Math.round(rect.height)}px`,
        'min-width': styles.minWidth === '0px' ? 'auto' : styles.minWidth,
      },
    };
  }

  const originals = new WeakMap();
  function updateStyle(selector, styles) {
    const matches = document.querySelectorAll(selector);
    const el = matches[0];
    if (
      matches.length !== 1 ||
      !(el instanceof HTMLElement || el instanceof SVGElement)
    ) {
      return null;
    }
    const saved = originals.get(el) ?? Object.create(null);
    if (styles) {
      for (const [prop, value] of Object.entries(styles)) {
        if (!Object.hasOwn(saved, prop)) {
          saved[prop] = [
            el.style.getPropertyValue(prop),
            el.style.getPropertyPriority(prop),
          ];
        }
        el.style.setProperty(prop, value);
      }
      originals.set(el, saved);
    } else {
      for (const [prop, [value, priority]] of Object.entries(saved)) {
        el.style.setProperty(prop, value, priority);
      }
      originals.delete(el);
    }
    return bounds(el.getBoundingClientRect());
  }

  addEventListener('message', ({ origin: sourceOrigin, source, data }) => {
    if (source !== parent || sourceOrigin !== origin || !data) {
      return;
    }
    const { type, selector, id } = data;
    switch (type) {
      case 'inspect':
        send('inspection', {
          element: inspect(data.x, data.y),
          select: data.select,
          id,
        });
        break;
      case 'style':
      case 'reset-style':
        send('styled', { rect: updateStyle(selector, data.styles), id });
        break;
      case 'scroll': {
        let el = document.elementFromPoint(data.x, data.y);
        while (
          el &&
          (el.scrollHeight <= el.clientHeight ||
            !/auto|scroll/.test(getComputedStyle(el).overflowY))
        ) {
          el = el.parentElement;
        }
        (el ?? window).scrollBy(data.dx, data.dy);
        break;
      }
    }
  });

  function stringify(value) {
    try {
      return typeof value === 'object' && !(value instanceof Error)
        ? JSON.stringify(value)
        : String(value);
    } catch {
      return '[object]';
    }
  }
  const log = (level, text) =>
    send('console', { level, text: text.slice(0, 600) });
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level];
    console[level] = (...args) => {
      original.apply(console, args);
      log(level, args.map(stringify).join(' '));
    };
  }
  addEventListener(
    'error',
    event => {
      if (event.message) {
        log('pageerror', event.message);
      } else if (event.target?.src || event.target?.href) {
        log(
          'network',
          'Failed to load ' + (event.target.src || event.target.href),
        );
      }
    },
    true,
  );
  addEventListener('unhandledrejection', event =>
    log('pageerror', String(event.reason)),
  );

  function page() {
    send('page', {
      path: location.pathname + location.search + location.hash,
      title: document.title.slice(0, 120),
    });
  }
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function (...args) {
      original.apply(this, args);
      page();
    };
  }
  addEventListener('popstate', page);
  addEventListener('hashchange', page);
  addEventListener('DOMContentLoaded', page);
  page();
})();
