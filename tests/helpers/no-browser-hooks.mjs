// Module resolve hook registered by no-browser.mjs: `open` resolves to the stub.
const STUB_URL = new URL('./open-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'open') {
    return { url: STUB_URL, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
