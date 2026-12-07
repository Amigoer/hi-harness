import { configureBrowserPlugin, localBrowser } from './browser-connection.js';
import { runRuntimeService } from '@hh/runtime-service/main';
import { pluginCatalog } from './index.js';
process.env['HH_PLUGIN_CATALOG'] = pluginCatalog;
runRuntimeService({
  configurePlugin: configureBrowserPlugin,
  localBrowser,
});
