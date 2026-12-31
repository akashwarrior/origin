const easeOut = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const easeSpring =
  'linear(0, 0.015 2%, 0.0532 4%, 0.1065 6%, 0.1686 8%, 0.2351 10%, 0.3363 13%, 0.4332 16%, 0.5495 20%, 0.648 24%, 0.7287 28%, 0.807 33%, 0.8646 38%, 0.9128 44%, 0.9447 50%, 0.968 57%, 0.9834 65%, 0.9924 74%, 0.9975 85%, 1)';

function height(element: HTMLElement) {
  const measured = parseFloat(getComputedStyle(element).height);
  return Number.isFinite(measured)
    ? measured
    : element.getBoundingClientRect().height;
}

export function morphHeight(element: HTMLElement) {
  if (typeof element.animate !== 'function') {
    return;
  }
  let settled = height(element);
  let animation: Animation | null = null;

  const morph = () => {
    const from = animation ? height(element) : settled;
    animation?.cancel();
    animation = null;
    const to = height(element);
    settled = to;

    if (
      Math.abs(from - to) < 0.5 ||
      document.documentElement.hasAttribute('data-reduce-motion') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !element.isConnected ||
      element.getClientRects().length === 0
    ) {
      element.removeAttribute('data-morphing');
      return;
    }

    element.setAttribute('data-morphing', '');
    const running = element.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      {
        duration: 240,
        easing: easeOut,
      },
    );
    animation = running;
    running.onfinish = () => {
      if (animation === running) {
        animation = null;
        element.removeAttribute('data-morphing');
        settled = height(element);
      }
    };
  };

  const mutations = new MutationObserver(morph);
  mutations.observe(element, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  const resize =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          if (!animation) {
            settled = height(element);
          }
        });
  resize?.observe(element);

  return () => {
    mutations.disconnect();
    resize?.disconnect();
    animation?.cancel();
    element.removeAttribute('data-morphing');
  };
}
