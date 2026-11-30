(function () {
  'use strict';

  // Generic tab sets: elements sharing data-tabset form one set; data-tab buttons/links switch data-panel blocks.
  // The "groups" set (Group 1 / Group 2 in the header) also tracks the URL hash and remembers the last choice.
  // Without JS every panel is simply shown.
  document.documentElement.classList.add('js');

  var MAIN = 'groups';
  var STORE_KEY = 'tab:' + location.pathname;
  var sets = {};
  var get = function (name) { return sets[name] || (sets[name] = { tabs: [], panels: [] }); };
  document.querySelectorAll('[data-tabset][data-tab]').forEach(function (t) { get(t.dataset.tabset).tabs.push(t); });
  document.querySelectorAll('[data-tabset][data-panel]').forEach(function (p) { get(p.dataset.tabset).panels.push(p); });

  var remembered = function () {
    try { return sessionStorage.getItem(STORE_KEY) || ''; } catch (e) { return ''; }
  };
  var remember = function (key) {
    try { sessionStorage.setItem(STORE_KEY, key); } catch (e) { /* storage unavailable */ }
  };

  Object.keys(sets).forEach(function (name) {
    var set = sets[name];
    if (!set.tabs.length || !set.panels.length) return;

    // The tab rendered with class "active" is the default (set server-side from config.defaultGroup).
    var fallback = (set.tabs.filter(function (t) { return t.classList.contains('active'); })[0] || set.tabs[0]).dataset.tab;

    var show = function (key) {
      var valid = set.tabs.some(function (t) { return t.dataset.tab === key; });
      if (!valid) key = fallback;
      set.panels.forEach(function (p) { p.hidden = p.dataset.panel !== key; });
      set.tabs.forEach(function (t) {
        var active = t.dataset.tab === key;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
        // With many groups the tab strip scrolls sideways: keep the chosen tab in view.
        if (active && name === MAIN && t.scrollIntoView) t.scrollIntoView({ inline: 'center', block: 'nearest' });
      });
      return key;
    };

    set.tabs.forEach(function (t) {
      t.addEventListener('click', function (e) {
        e.preventDefault();
        var key = show(t.dataset.tab);
        if (name === MAIN) {
          history.replaceState(null, '', '#' + key);
          remember(key);
          window.scrollTo(0, 0);
        }
      });
    });

    if (name === MAIN) {
      show(location.hash.slice(1) || remembered());
      // Links such as /#ko followed while already on the page only change the hash.
      window.addEventListener('hashchange', function () {
        if (location.hash.length > 1) remember(show(location.hash.slice(1)));
      });
    } else {
      show(fallback);
    }
  });

  // Tournament menu: close on a click elsewhere or on Escape.
  var picker = document.querySelector('.tpicker');
  if (picker) {
    document.addEventListener('click', function (e) {
      if (picker.open && !picker.contains(e.target)) picker.open = false;
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && picker.open) {
        picker.open = false;
        picker.querySelector('summary').focus();
      }
    });
  }

  // Confirm destructive admin actions.
  document.querySelectorAll('[data-confirm]').forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      if (!window.confirm(btn.dataset.confirm)) e.preventDefault();
    });
  });
})();
