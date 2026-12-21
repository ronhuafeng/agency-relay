// The body-owned classic script runs after preceding stylesheets have settled.
// Keep the large enhancement runtime off the critical stylesheet's connection
// until then, without making it a prerequisite for native parsing or fragments.
declare const CONSOLE_RUNTIME_PATH: string;
const bootstrap = document.currentScript as HTMLScriptElement;
declare const CONSOLE_INITIAL_CHUNKS: string[];
for (const href of CONSOLE_INITIAL_CHUNKS) {
  const link = document.createElement("link");
  link.rel = "modulepreload";
  link.href = href;
  link.nonce = bootstrap.nonce;
  document.head.append(link);
}
const runtime = document.createElement("script");
runtime.type = "module";
runtime.async = true;
runtime.src = CONSOLE_RUNTIME_PATH;
runtime.nonce = bootstrap.nonce;
// Native confirmations stay hidden while the runtime that replaces them is on its way; if it
// cannot load, the page falls back to them.
runtime.onerror = () => { document.documentElement.dataset.runtime = "failed"; };
document.head.append(runtime);
