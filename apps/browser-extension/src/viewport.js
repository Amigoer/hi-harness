import { readPublicSelection } from './page-context.js';
import { readViewport } from './rendered-page.js';

globalThis.hiHarnessViewport = () => ({
  quote: readPublicSelection()?.quote ?? '',
  viewport: readViewport(),
});
