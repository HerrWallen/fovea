(function () {
  try {
    var root = document.documentElement;
    var isDesktop = Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
    var mode = 'system';
    try {
      var storedMode = window.localStorage.getItem('simp-md:theme-mode');
      if (storedMode === 'light' || storedMode === 'dark' || storedMode === 'system') {
        mode = storedMode;
      }
    } catch (_e) {
      // Ignore restricted localStorage
    }

    var resolved = mode;
    if (mode === 'system') {
      var prefersDark = false;
      try {
        prefersDark = Boolean(
          window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches,
        );
      } catch (_e) {
        // Ignore matchMedia errors
      }
      resolved = prefersDark ? 'dark' : 'light';
    }

    root.setAttribute('data-theme', resolved);
    root.style.colorScheme = resolved;

    if (isDesktop) {
      root.setAttribute('data-desktop', 'true');
      try {
        var palette = window.localStorage.getItem('simp-md:palette');
        if (palette && /^[a-z0-9-]{1,32}$/.test(palette)) {
          root.setAttribute('data-palette', palette);
        }
      } catch (_e) {
        // Ignore restricted localStorage
      }
    } else {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute('content', resolved === 'dark' ? '#1A1A1D' : '#FCFCFB');
      }
    }
  } catch (_e) {
    // Never block app boot
  }
})();
