// The renderer and both native allowlists must agree on one trusted build-time URL.
export function desktopAnalytics({ hhDesktopAnalytics: config }) {
  if (config === undefined) return undefined;
  if (!config || typeof config.entry !== 'string' || !/^\.\/src\/[\w/-]+\.ts$/.test(config.entry))
    throw new Error('Invalid desktop analytics entry');
  const { endpoint } = config;
  // A distribution may forward events through its existing local bridge.
  if (endpoint === undefined) return { entry: config.entry };
  if (
    typeof endpoint !== 'string' ||
    !/^https:\/\/[a-z0-9.-]+\/[\w/-]+$/.test(endpoint) ||
    !URL.canParse(endpoint) ||
    new URL(endpoint).href !== endpoint
  )
    throw new Error('Invalid desktop analytics endpoint');
  return { entry: config.entry, endpoint };
}
