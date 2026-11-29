import { useEffect } from 'react';

export function useLaunchContent(ready: boolean) {
  useEffect(() => {
    const bridge = window.webkit?.messageHandlers?.hh;
    if (!ready || !bridge) return;
    // React has committed the content. A transparent WebKit window can throttle frame callbacks.
    void bridge.postMessage({ method: 'launchContentReady' }).catch(() => {});
  }, [ready]);
}
