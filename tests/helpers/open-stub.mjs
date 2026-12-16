// Stand-in for the `open` package in test children: records the call, launches nothing.
export const isTestStub = true;

export default async function open(target) {
  process.stderr.write(`[cashclaw test] browser launch blocked for ${target}\n`);
  return { pid: undefined, unref() {}, on() {} };
}
