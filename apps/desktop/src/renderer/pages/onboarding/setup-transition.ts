import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createElement } from 'react';
import { SetupGreetingPet } from '../pets/pet-avatar.js';
import { t } from '../../i18n/locale.js';

let finishPrevious: (() => void) | undefined;

type WelcomeTransition = { complete(update: () => void): void; cancel(): void };
let pendingWelcome: WelcomeTransition | undefined;

export function beginSetupWelcome(): WelcomeTransition {
  if (pendingWelcome) return pendingWelcome;
  finishPrevious?.();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const welcome = document.createElement('div');
  welcome.className = 'setup-complete-welcome';
  welcome.style.pointerEvents = 'auto';
  welcome.setAttribute('role', 'status');
  const content = document.createElement('div');
  const pet = document.createElement('div');
  pet.className = 'setup-complete-pet';
  const heading = document.createElement('h1');
  heading.textContent = t('setup.welcomeAboard');
  content.append(pet, heading);
  welcome.append(content);
  document.body.append(welcome);
  const root = createRoot(pet);
  flushSync(() => root.render(createElement(SetupGreetingPet)));
  const shell = document.querySelector<HTMLElement>('main.setup-fixed-shell');
  const shellWasInert = shell?.inert ?? false;
  if (shell) shell.inert = true;
  const animations: Animation[] = [];
  const entering = welcome.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: reduced ? 0 : 1000,
    fill: 'both',
    easing: 'ease-in-out',
  });
  animations.push(entering);
  let cancelled = false;
  let completing = false;
  // The half-second hold follows the fade-in, and overlaps background preparation.
  const ready = entering.finished
    .catch(() => {})
    .then(() => new Promise<void>((resolve) => setTimeout(resolve, reduced ? 0 : 500)));
  const transition: WelcomeTransition = {
    cancel() {
      cancelled = true;
      root.unmount();
      welcome.remove();
      animations.forEach((animation) => animation.cancel());
      if (shell) shell.inert = shellWasInert;
      if (pendingWelcome === transition) pendingWelcome = undefined;
    },
    complete(update) {
      if (completing) return;
      completing = true;
      void ready.then(async () => {
        if (cancelled) return;
        flushSync(update);
        const after = document.querySelector<HTMLElement>('.desktop-app');
        const wasInert = after?.inert ?? false;
        if (after) after.inert = true;
        const outgoing = welcome.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: reduced ? 0 : 2000,
          fill: 'forwards',
          easing: 'ease-in-out',
        });
        animations.push(outgoing);
        entering.cancel();
        const incoming = after?.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: reduced ? 0 : 2000,
          fill: 'both',
          easing: 'ease-in-out',
        });
        if (incoming) animations.push(incoming);
        await Promise.all([outgoing.finished, ...(incoming ? [incoming.finished] : [])]).catch(
          () => {},
        );
        if (after) after.inert = wasInert;
        transition.cancel();
      });
    },
  };
  pendingWelcome = transition;
  return transition;
}

// Keep the panel surface and navigation in place while the step content changes.
export function transitionSetup(
  update: () => void,
  wholePage = false,
  includeFormControls = false,
) {
  if (wholePage) {
    beginSetupWelcome().complete(update);
    return;
  }
  finishPrevious?.();
  const before = document.querySelector<HTMLElement>('main .onboarding-panel');
  if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    flushSync(update);
    return;
  }
  const persistent = includeFormControls
    ? '.login-language-settings, .setup-progress'
    : '.login-language-settings, .setup-progress, footer, .login-form > .auth-submit, .login-form > .account-link';
  const bounds = before.getBoundingClientRect();
  const snapshot = before.cloneNode(true) as HTMLElement;
  snapshot.querySelectorAll<HTMLElement>(persistent).forEach((node) => {
    node.style.visibility = 'hidden';
  });
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.inert = true;
  Object.assign(snapshot.style, {
    position: 'fixed',
    left: `${bounds.left}px`,
    top: `${bounds.top}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
    margin: '0',
    pointerEvents: 'none',
    overflow: 'hidden',
    background: 'transparent',
    borderColor: 'transparent',
    boxShadow: 'none',
    backdropFilter: 'none',
    webkitBackdropFilter: 'none',
  });
  const layer = document.createElement('div');
  layer.className = before.closest('main')?.className ?? 'onboarding';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  Object.assign(layer.style, {
    position: 'fixed',
    inset: '0',
    display: 'block',
    pointerEvents: 'none',
    background: 'transparent',
    zIndex: '10',
  });
  snapshot.querySelectorAll<HTMLElement>('[class*="setup-enter-"]').forEach((node) => {
    node.style.animation = 'none';
  });
  layer.append(snapshot);
  document.body.append(layer);
  snapshot.scrollTop = before.scrollTop;
  const scrollContainers = '.login-form, .harness-pick-list, .setup-followup-scroll';
  const originalScroll = before.querySelectorAll<HTMLElement>(scrollContainers);
  snapshot.querySelectorAll<HTMLElement>(scrollContainers).forEach((node, index) => {
    node.scrollTop = originalScroll[index]!.scrollTop;
  });
  const originalCanvases = before.querySelectorAll('canvas');
  snapshot.querySelectorAll('canvas').forEach((canvas, index) => {
    const original = originalCanvases[index]!;
    if (original.width && original.height) canvas.getContext('2d')?.drawImage(original, 0, 0);
  });

  flushSync(update);
  const after = document.querySelector<HTMLElement>('main .onboarding-panel');
  const outgoing = snapshot.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 160,
    easing: 'ease-in-out',
    fill: 'forwards',
  });
  const container = after?.querySelector(':scope > .setup-step-body') ?? after;
  const targets = Array.from(container?.children ?? [])
    .flatMap((child) => (child.matches('.login-form') ? Array.from(child.children) : [child]))
    .filter((child) => !child.matches(persistent));
  const incoming = targets.map((node) =>
    node.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 220,
      delay: 120,
      fill: 'backwards',
      easing: 'ease-in-out',
    }),
  );
  const cleanup = () => {
    layer.remove();
    outgoing.cancel();
    incoming.forEach((animation) => animation.cancel());
    if (finishPrevious === cleanup) finishPrevious = undefined;
  };
  finishPrevious = cleanup;
  void Promise.all([outgoing.finished, ...incoming.map((animation) => animation.finished)]).then(
    cleanup,
    cleanup,
  );
}

// Fade the actual text out before changing language: never stack two language copies.
export async function transitionLanguage(update: () => void) {
  finishPrevious?.();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    flushSync(update);
    return;
  }
  const select = () => {
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.onboarding-panel > :not(.setup-progress), .onboarding-panel .setup-progress-track, .welcome-story h1, .welcome-story p, .login-language-settings .ui-select-value, .settings-form-row.language-settings',
      ),
    );
    return nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
  };
  let cancelled = false;
  const animations: Animation[] = [];
  const cleanup = () => {
    cancelled = true;
    animations.forEach((animation) => animation.cancel());
    if (finishPrevious === cleanup) finishPrevious = undefined;
  };
  finishPrevious = cleanup;
  const outgoing = select().map((node) =>
    node.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 150,
      easing: 'ease-in-out',
      fill: 'forwards',
    }),
  );
  animations.push(...outgoing);
  await Promise.all(outgoing.map((animation) => animation.finished.catch(() => {})));
  // Saving the selected language must still complete if navigation interrupts its animation.
  flushSync(update);
  if (cancelled) return;
  const incoming = select().map((node) =>
    node.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 220,
      easing: 'ease-in-out',
      fill: 'both',
    }),
  );
  animations.push(...incoming);
  outgoing.forEach((animation) => animation.cancel());
  await Promise.all(incoming.map((animation) => animation.finished.catch(() => {})));
  cleanup();
}
