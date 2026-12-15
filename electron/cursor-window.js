// Only the application's renderer documents import this module. No native
// cursor settings, cursor tracking or additional windows are involved.
import { applyCursor, readCursor, watchCursor } from './ui-cursor.js';

const sync = () => applyCursor(readCursor());
const stop = watchCursor(sync);
sync();
if (import.meta.hot) import.meta.hot.dispose(stop);
