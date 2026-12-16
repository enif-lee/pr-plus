/**
 * MV3 sandboxed host for PR `embedded_html` artifacts.
 * Runs in an opaque null origin (no chrome.* APIs, no access to github.com).
 * Receives HTML payloads via postMessage and renders inside an inner
 * `sandbox="allow-scripts"` srcdoc iframe so interactive reports work safely
 * without inheriting github.com's restrictive script-src CSP.
 */
(function initArtifactSandbox() {
  var frame = document.getElementById('prp-artifact-inner');
  if (!frame) return;

  var currentToken = null;

  function applyPayload(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type !== 'prp-artifact-html') return;
    var html = typeof msg.html === 'string' ? msg.html : '';
    currentToken = msg.token || null;
    if (msg.colorMode === 'dark') {
      document.documentElement.style.colorScheme = 'dark';
    } else if (msg.colorMode === 'light') {
      document.documentElement.style.colorScheme = 'light';
    }
    try {
      frame.setAttribute('srcdoc', html);
    } catch {
      frame.srcdoc = html;
    }
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          { type: 'prp-artifact-rendered', token: currentToken },
          '*'
        );
      }
    } catch {
      /* ignore */
    }
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    applyPayload(ev.data);
  });

  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'prp-artifact-sandbox-ready' }, '*');
    }
  } catch {
    /* ignore */
  }
})();
