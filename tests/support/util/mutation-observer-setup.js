// i18n.js creates its MutationObserver while the module loads, and the Node environment has none. Nearly every module of the page reaches
// i18n.js, so a test that imports one of them would fail before its first line.
import { installMutationObserver } from './i18n-globals.js';

installMutationObserver();
