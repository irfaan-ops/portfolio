(function () {
  'use strict';
  var root = document.documentElement;

  // ---- theme toggle (same behaviour as the home page) ----
  var media = window.matchMedia('(prefers-color-scheme: dark)');
  document.querySelector('.theme-toggle').addEventListener('click', function () {
    var cur = root.getAttribute('data-theme') || (media.matches ? 'dark' : 'light');
    var next = cur === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('theme', next); } catch (e) {}
  });
  var header = document.querySelector('.site-header');
  window.addEventListener('scroll', function () { header.classList.toggle('scrolled', window.scrollY > 8); }, { passive: true });

  var CATS = [
    ['opening', 'Openings'], ['pipeline', 'Signings & pipeline'], ['deal', 'Deals'],
    ['brand', 'Brands'], ['market', 'Markets'], ['people', 'People'],
  ];
  var CAT_LABEL = {}; CATS.forEach(function (c) { CAT_LABEL[c[0]] = c[1]; });
  var SINGULAR = { opening: 'Opening', pipeline: 'Signing', deal: 'Deal', brand: 'Brand', market: 'Market', people: 'People' };

  var $ = function (id) { return document.getElementById(id); };
  var state = { data: null, region: '', cats: {}, country: '', q: '' };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function parseDay(d) { var p = String(d || '').split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12)); }
  function fmtDay(d, opts) {
    try { return parseDay(d).toLocaleDateString(undefined, Object.assign({ timeZone: 'UTC' }, opts)); } catch (e) { return d; }
  }
  function fmtNum(n) { return Number(n).toLocaleString(); }
  function safeUrl(u) { return /^https:\/\//i.test(u || '') ? u : null; }

  // ---- load ----
  function load(day) {
    var url = '/tracker/data.json' + (day ? '?d=' + encodeURIComponent(day) : '');
    $('tk-dateline').textContent = 'Loading…';
    fetch(url, { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
      .then(function (res) {
        if (!res.ok) {
          renderEditions(res.body && res.body.editions || [], day);
          return showEmpty(res.status === 404
            ? 'No edition has been published yet. The first daily run will fill this page.'
            : 'The tracker could not load (' + res.status + '). Try again shortly.');
        }
        state.data = res.body;
        render();
      })
      .catch(function () { showEmpty('The tracker could not load. Check your connection and try again.'); });
  }

  function showEmpty(msg) {
    $('tk-dateline').textContent = '';
    var n = $('tk-notice'); n.textContent = msg; n.hidden = false;
    $('tk-tally').innerHTML = ''; $('tk-brief').hidden = true; $('tk-list').innerHTML = '';
    $('tk-count').textContent = '';
  }

  // ---- editions picker ----
  function renderEditions(list, current) {
    var sel = $('tk-edition');
    sel.innerHTML = '';
    if (current && list.indexOf(current) < 0) list = [current].concat(list);
    list.forEach(function (d) {
      var o = el('option', null, fmtDay(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }));
      o.value = d; if (d === current) o.selected = true; sel.appendChild(o);
    });
    var i = list.indexOf(current);
    $('tk-prev').disabled = i < 0 || i >= list.length - 1;
    $('tk-next').disabled = i <= 0;
    $('tk-prev').onclick = function () { go(list[i + 1]); };
    $('tk-next').onclick = function () { go(list[i - 1]); };
    sel.onchange = function () { go(sel.value); };
  }
  function go(day) {
    if (!day) return;
    var u = new URL(location.href);
    var latest = state.data && state.data.editions && state.data.editions[0];
    if (day === latest) u.searchParams.delete('d'); else u.searchParams.set('d', day);
    history.replaceState(null, '', u);
    load(day === latest ? null : day);
  }

  // ---- render ----
  function render() {
    var d = state.data;
    var items = (d.items || []).slice();
    $('tk-notice').hidden = true;
    renderEditions(d.editions || [], d.edition);

    // dateline and freshness
    var dl = $('tk-dateline'); dl.innerHTML = '';
    var strong = el('strong', null, fmtDay(d.edition, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
    dl.appendChild(strong);
    var stampISO = d.generated_at || d.received_at;
    if (stampISO) {
      var at = new Date(stampISO);
      dl.appendChild(el('span', null, 'Compiled ' + at.toLocaleString(undefined, { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })));
      var isLatest = !d.editions || !d.editions.length || d.editions[0] === d.edition;
      if (isLatest) {
        var hours = (Date.now() - at.getTime()) / 36e5;
        var f = el('span', 'tk-fresh' + (hours > 36 ? ' is-stale' : ''), hours > 36 ? 'Overdue · ' + Math.round(hours / 24) + ' days old' : 'Up to date');
        dl.appendChild(f);
      } else {
        dl.appendChild(el('span', 'tk-fresh is-stale', 'Archive edition'));
      }
      $('tk-footer-stamp').textContent = 'Edition ' + d.edition;
    }

    // tally
    var count = function (c) { return items.filter(function (i) { return i.category === c; }).length; };
    var keys = items.reduce(function (s, i) { return s + (i.category === 'opening' || i.category === 'pipeline' ? (+i.keys || 0) : 0); }, 0);
    var tally = $('tk-tally'); tally.innerHTML = '';
    [[items.length, 'Stories in this edition'], [count('opening'), 'Openings'], [count('pipeline'), 'Signings & pipeline'],
     [count('deal'), 'Deals & transactions'], [keys ? fmtNum(keys) : '—', 'Keys opened or signed']].forEach(function (t) {
      var div = el('div'); div.appendChild(el('strong', null, String(t[0]))); div.appendChild(el('span', null, t[1])); tally.appendChild(div);
    });

    // briefing
    var sum = $('tk-summary'); sum.innerHTML = '';
    (d.summary || []).forEach(function (s) { sum.appendChild(el('li', null, s)); });
    $('tk-brief').hidden = !(d.summary && d.summary.length);

    // category chips
    var cats = $('tk-cats'); cats.innerHTML = '';
    CATS.forEach(function (c) {
      var n = count(c[0]); if (!n) return;
      var b = el('button', 'tk-chip'); b.type = 'button'; b.dataset.cat = c[0];
      b.setAttribute('aria-pressed', state.cats[c[0]] ? 'true' : 'false');
      b.appendChild(document.createTextNode(c[1] + ' ')); b.appendChild(el('small', null, String(n)));
      b.onclick = function () { state.cats[c[0]] = !state.cats[c[0]]; b.setAttribute('aria-pressed', String(!!state.cats[c[0]])); renderList(); };
      cats.appendChild(b);
    });

    // markets select
    var countries = {};
    items.forEach(function (i) { if (i.country) countries[i.country] = (countries[i.country] || 0) + 1; });
    var names = Object.keys(countries).sort(function (a, b) { return countries[b] - countries[a] || a.localeCompare(b); });
    var sel = $('tk-country'); sel.innerHTML = '<option value="">All markets</option>';
    names.slice().sort().forEach(function (c) { var o = el('option', null, c + ' (' + countries[c] + ')'); o.value = c; sel.appendChild(o); });
    if (names.indexOf(state.country) < 0) state.country = '';
    sel.value = state.country;

    // market bars
    var bars = $('tk-markets'); bars.innerHTML = '';
    var max = names.length ? countries[names[0]] : 1;
    names.forEach(function (c) {
      var li = el('li'); if (c === state.country) li.className = 'is-on';
      var b = el('button'); b.type = 'button'; b.setAttribute('aria-label', 'Show ' + c + ' only');
      b.appendChild(el('span', 'tk-bar-name', c)); b.appendChild(el('span', 'tk-bar-n', String(countries[c])));
      var bar = el('span', 'tk-bar'); var fill = el('i'); fill.style.width = (countries[c] / max * 100) + '%'; bar.appendChild(fill);
      b.appendChild(bar);
      b.onclick = function () { state.country = state.country === c ? '' : c; sel.value = state.country; render(); };
      li.appendChild(b); bars.appendChild(li);
    });

    // coming up: items with an opening date that is not "Open"
    var up = $('tk-upcoming'); up.innerHTML = '';
    items.filter(function (i) { return i.opening && !/^open/i.test(i.opening); }).slice(0, 6).forEach(function (i) {
      var li = el('li');
      li.appendChild(el('time', null, i.opening));
      li.appendChild(document.createTextNode(i.title));
      li.appendChild(el('span', null, [i.city, i.country].filter(Boolean).join(', ') + (i.keys ? ' · ' + fmtNum(i.keys) + ' keys' : '')));
      up.appendChild(li);
    });
    if (!up.children.length) up.appendChild(el('li', null, 'No dated openings in this edition.'));

    var watch = $('tk-watch'); watch.innerHTML = '';
    (d.watch || []).forEach(function (w) { watch.appendChild(el('li', null, w)); });
    $('tk-watch-panel').hidden = !(d.watch && d.watch.length);

    renderList();
  }

  function matches(i) {
    if (state.region && i.region !== state.region) return false;
    var anyCat = Object.keys(state.cats).some(function (k) { return state.cats[k]; });
    if (anyCat && !state.cats[i.category]) return false;
    if (state.country && i.country !== state.country) return false;
    if (state.q) {
      var hay = [i.title, i.summary, i.brand, i.company, i.city, i.country, i.why].join(' ').toLowerCase();
      if (hay.indexOf(state.q) < 0) return false;
    }
    return true;
  }

  function renderList() {
    var items = (state.data.items || []).filter(matches).sort(function (a, b) {
      return (b.importance || 1) - (a.importance || 1) || String(b.date).localeCompare(String(a.date));
    });
    var list = $('tk-list'); list.innerHTML = '';
    items.forEach(function (i, n) {
      var li = el('li', 'tk-item' + ((i.importance || 1) >= 3 ? ' is-key' : ''));
      li.dataset.cat = i.category;
      li.style.animationDelay = Math.min(n * 40, 400) + 'ms';

      var side = el('div', 'tk-item-side');
      side.appendChild(el('span', 'tk-cat', SINGULAR[i.category] || i.category));
      if (i.date) side.appendChild(el('time', 'tk-date', fmtDay(i.date, { day: 'numeric', month: 'short' })));
      side.appendChild(el('span', 'tk-region', i.region));
      li.appendChild(side);

      var body = el('div', 'tk-item-body');
      body.appendChild(el('h3', null, i.title));
      var loc = [i.city, i.country].filter(Boolean).join(', ');
      if (loc) body.appendChild(el('p', 'tk-loc', loc));
      if (i.summary) body.appendChild(el('p', 'tk-sum', i.summary));
      if (i.why) { var w = el('p', 'tk-why'); w.appendChild(el('b', null, 'Why it matters')); w.appendChild(document.createTextNode(i.why)); body.appendChild(w); }

      var facts = [['Brand', i.brand], ['Parties', i.company], ['Keys', i.keys ? fmtNum(i.keys) : ''], ['Value', i.value], ['Opening', i.opening]]
        .filter(function (f) { return f[1]; });
      if (facts.length) {
        var dl = el('dl', 'tk-facts');
        facts.forEach(function (f) { var dv = el('div'); dv.appendChild(el('dt', null, f[0])); dv.appendChild(el('dd', null, String(f[1]))); dl.appendChild(dv); });
        body.appendChild(dl);
      }
      var href = safeUrl(i.source && i.source.url);
      if (href) {
        var a = el('a', 'tk-src'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.appendChild(document.createTextNode((i.source.name || 'Source'))); a.appendChild(el('span', 'exp-line'));
        body.appendChild(a);
      }
      li.appendChild(body);
      list.appendChild(li);
    });
    var total = (state.data.items || []).length;
    $('tk-count').textContent = items.length === total ? total + ' stories' : items.length + ' of ' + total + ' stories';
    $('tk-empty').hidden = items.length > 0;
  }

  // ---- filters ----
  Array.prototype.forEach.call(document.querySelectorAll('#tk-region button'), function (b) {
    b.addEventListener('click', function () {
      state.region = b.dataset.region;
      Array.prototype.forEach.call(document.querySelectorAll('#tk-region button'), function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      if (state.data) renderList();
    });
  });
  $('tk-country').addEventListener('change', function (e) { state.country = e.target.value; if (state.data) render(); });
  var t;
  $('tk-q').addEventListener('input', function (e) {
    clearTimeout(t); t = setTimeout(function () { state.q = e.target.value.trim().toLowerCase(); if (state.data) renderList(); }, 120);
  });

  load(new URL(location.href).searchParams.get('d'));
})();
