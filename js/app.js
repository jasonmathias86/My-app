// Theme toggle
// The initial theme is set by the inline script in <head> (to avoid a flash).
// This file wires up the header switch and keeps everything in sync.

(function () {
  var STORAGE_KEY = 'theme';
  var root = document.documentElement;
  var toggle = document.querySelector('.theme-toggle');
  // null where matchMedia is missing (very old browsers, some webviews): the
  // page then stays on whatever the <head> script chose.
  var systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function getSavedTheme() {
    try {
      var value = localStorage.getItem(STORAGE_KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch (e) {
      return null; // storage blocked (private mode, etc.)
    }
  }

  function saveTheme(theme) {
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch (e) {
      /* ignore: the toggle still works for this page view */
    }
  }

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    if (toggle) {
      var isDark = theme === 'dark';
      toggle.setAttribute('aria-checked', String(isDark));
      toggle.title = isDark ? 'Switch to light mode' : 'Switch to dark mode';
    }
  }

  // Whether the user has picked a theme. Kept in memory as well as storage,
  // because saving fails silently when storage is blocked.
  var userPicked = !!getSavedTheme();

  // Sync the switch with whatever the <head> script chose.
  applyTheme(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

  if (toggle) {
    toggle.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      userPicked = true;
      applyTheme(next);
      saveTheme(next);
    });
  }

  // If the user hasn't picked a theme yet, follow OS changes live. (Storage
  // is checked too, so a pick made in another tab also stops this.)
  function onSystemChange(event) {
    if (!userPicked && !getSavedTheme()) {
      applyTheme(event.matches ? 'dark' : 'light');
    }
  }
  if (systemDark && systemDark.addEventListener) {
    systemDark.addEventListener('change', onSystemChange);
  } else if (systemDark && systemDark.addListener) {
    systemDark.addListener(onSystemChange); // older Safari
  }

  // Footer year
  var year = document.getElementById('year');
  if (year) year.textContent = new Date().getFullYear();
})();
