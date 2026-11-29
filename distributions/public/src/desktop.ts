import { runDesktopHost } from '@hh/desktop/host';
import { pluginCatalog } from './index.js';
process.env['HH_PLUGIN_CATALOG'] = pluginCatalog;
runDesktopHost();
