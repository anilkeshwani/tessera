/**
 * Runs in the diagram frame before the draw.io engine loads. The engine reads these globals at
 * load time, so every network endpoint, cloud service, plugin path and update check is switched
 * off here, and every path points at the vendored copy beside the frame. The frame's
 * Content-Security-Policy blocks any request that slips through.
 */
import vendor from '../../../../scripts/drawio_vendor.json';

// The engine runs only as the app's sandboxed child. Opened directly, or embedded without the
// sandbox, the page would run with the app's origin, so it stops the parser (the engine scripts
// after this one never load) and configures nothing.
const allowed = self.origin === 'null' && window.parent !== window;
if (!allowed) {
  window.stop();
  document.documentElement.textContent = '';
} else configure();

function configure(): void {
  const w = window as unknown as Record<string, unknown>;
  const base = `../drawio/${vendor.version}`;

  // The frame has an opaque origin, where reading `localStorage` throws. The engine keeps settings
  // and recent colors there; an in-memory store keeps them for the life of the frame instead.
  class MemoryStorage {
    private m = new Map<string, string>();
    get length() { return this.m.size; }
    key(i: number) { return [...this.m.keys()][i] ?? null; }
    getItem(k: string) { return this.m.get(k) ?? null; }
    setItem(k: string, v: string) { this.m.set(k, String(v)); }
    removeItem(k: string) { this.m.delete(k); }
    clear() { this.m.clear(); }
  }
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { value: new MemoryStorage(), configurable: true });
  }

  w.urlParams = {
    offline: '1',
    stealth: '1',
    local: '1',
    lang: 'en',
    sync: 'none',
    pages: '1',
    ui: 'kennedy',
    spin: '0',
    math: '0',
    libraries: '0',
    plugins: '0',
    gapi: '0',
    db: '0',
    od: '0',
    gh: '0',
    gl: '0',
    tr: '0',
    nowarn: '1',
  };
  w.mxIsElectron = false;
  w.isLocalStorage = false;
  w.mxLoadResources = false;
  w.mxLoadStylesheets = false;
  w.mxForceIncludes = false;
  w.mxBasePath = `${base}/mxgraph`;
  w.mxImageBasePath = `${base}/mxgraph/images`;
  w.mxLanguage = 'en';
  w.mxLanguages = [];
  w.DRAWIO_PUBLIC_BUILD = true;
  // Each URL the engine knows is replaced: null where the engine checks for it, and an unroutable
  // address where it only concatenates (CSP blocks those requests either way).
  const NOWHERE = 'https://blocked.invalid';
  Object.assign(w, {
    EXPORT_URL: null,
    DRAWIO_BASE_URL: NOWHERE,
    DRAWIO_SERVER_URL: `${NOWHERE}/`,
    DRAWIO_VIEWER_URL: null,
    DRAWIO_LIGHTBOX_URL: NOWHERE,
    DRAWIO_GITLAB_URL: NOWHERE,
    DRAWIO_GITHUB_URL: NOWHERE,
    DRAWIO_GITHUB_API_URL: NOWHERE,
    DRAWIO_APP_ICON_URL: null,
    NOTIFICATIONS_URL: null,
    RT_WEBSOCKET_URL: null,
    GENERATE_URL: null,
    ICONSEARCH_PATH: null,
    ICON_SERVICE_PATH: null,
    PROXY_URL: null,
    SAVE_URL: null,
    OPEN_URL: null,
    REALTIME_URL: null,
    PLUGINS_BASE_PATH: null,
    ALLOW_CUSTOM_PLUGINS: false,
    DRAWIO_CONFIG: null,
    DRAW_MATH_URL: `${base}/math4/es5`,
    SHAPES_PATH: `${base}/shapes`,
    STENCIL_PATH: `${base}/stencils`,
    GRAPH_IMAGE_PATH: `${base}/img`,
    IMAGE_PATH: `${base}/images`,
    STYLE_PATH: `${base}/styles`,
    CSS_PATH: `${base}/styles`,
    RESOURCES_PATH: `${base}/resources`,
    RESOURCE_BASE: `${base}/resources/dia`,
    TEMPLATE_PATH: `${base}/templates`,
    NEW_DIAGRAM_CATS_PATH: null,
  });

  // The engine opens windows and navigates for links; the bridge routes links to the app instead.
  window.open = () => null;
}
