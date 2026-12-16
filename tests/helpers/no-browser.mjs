// Loaded with `node --import` into every dashboard child the tests start.
// It swaps the `open` package for a stub, so no browser can be launched even if
// the dashboard ignored --no-open. `open` reads no environment variable such as
// BROWSER that could switch it off, so the module itself is replaced.
import { register } from 'node:module';

register(new URL('./no-browser-hooks.mjs', import.meta.url));
