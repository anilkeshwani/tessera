/**
 * The diagram frame's Content-Security-Policy. The build, the dev server and the Electron
 * protocol handler all serve `diagrams/frame.html` with `FRAME_HEADER_CSP` as a response header;
 * the page repeats `FRAME_CSP` in a meta tag for hosts that cannot set headers.
 *
 * Scripts and styles come only from the app's own files, images from the app, data and blob URLs,
 * and nothing may connect, frame, submit or navigate anywhere. `sandbox` gives the page an opaque
 * origin even when it is opened directly, and `frame-ancestors` lets only the app embed it;
 * neither works from a meta tag.
 */
export const FRAME_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const FRAME_HEADER_CSP = `sandbox allow-scripts; frame-ancestors 'self'; ${FRAME_CSP}`;

/** Path of the frame page inside a build. */
export const FRAME_PAGE = 'diagrams/frame.html';
