# Frameworks and targets

Last updated: 2026-12-11

Run any local HTML-serving app normally. Give its URL to Redline. The proxy forwards normal requests and WebSocket upgrades, streams event feeds, decompresses HTML before injection, rewrites same-upstream redirects and forwards cookies. It does not transform source files or change the app's build.

Each element target has DOM evidence: selector, XPath, test id when present, tag, text, role/name, HTML excerpt and a bounding box. The client re-resolves the target when displaying pins.

| Runtime | Additional evidence when exposed by the app |
|---|---|
| React / Next | Fiber components, debug source, Next owner/server component names |
| Vue | `__vueParentComponent`, component names and `__file` |
| Svelte | `__svelte_meta` file, position and component chain |
| Angular | `ng` debug API and native template-location attributes when enabled |
| Astro | Native `data-astro-source-*` attributes when still present |
| Plain HTML and other renderers | DOM locators; no source location required |

Source metadata depends on framework version, mode and what the framework leaves on the DOM. Use the component names, test id and surrounding text to find the code when file or line is absent. Redline never needs a compiler plugin.

On Next.js, pending live edits to server-rendered targets replay after React commits those targets. Comments and text suggestions do not mutate server-rendered content.

Next.js 16 hot reload and its dev-overlay fonts work through the proxy when the dev URL uses either `localhost` or a loopback IP. Redline sends `localhost` as the upstream HTTP hostname and connects to the supplied address. No `allowedDevOrigins` entry is needed.
