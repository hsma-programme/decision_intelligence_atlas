<script>
// Lets readers filter a listing page on several things at once
// (section, status, who made it, category, date last updated and free text
// over titles, short and long descriptions and tags),
// entirely in the browser.
//
// It needs:
//   - an empty <div id="atlas-facets"> in the page body. The panel sits in the
//     right-hand sidebar on wide screens, and here when Quarto hides the sidebar.
//   - cards (.custom-grid-card) carrying data-facet-status, data-facet-origin
//     and data-facet-categories, written by packages_projects_tools/listing.ejs,
//     and data-listing-date-sort, which Quarto writes from each entry's `date`
//
// Within a group, any selected value matches; across groups, all must match.
// Categories can be switched to "match all". The selection is kept in the URL
// query string, so a filtered view can be shared as a link.
(function () {
  const ORIGIN_LABELS = {
    nhs: 'NHS / public sector',
    academic: 'Academic',
    general: 'General-purpose'
  };
  const STATUS_ORDER = ['Gold', 'Silver', 'Bronze'];
  const DAY_MS = 24 * 60 * 60 * 1000;
  // Quarto hides its right-hand sidebar below this width (see its bootstrap CSS)
  const SIDEBAR_MEDIA = '(min-width: 768px)';

  function init() {
    const host = document.getElementById('atlas-facets');
    if (!host) { return; }

    // When a reader arrives from an entry page via #category=..., Quarto's own
    // single-category filter has already taken non-matching cards off the page.
    // Put them back: this panel takes over category filtering.
    const arrivingCategory = readQuartoCategoryHash();
    for (const list of Object.values(window['quarto-listings'] || {})) {
      if (list && typeof list.filter === 'function') { list.filter(); }
    }

    const cards = Array.from(document.querySelectorAll('.quarto-listing .custom-grid-card'))
      .map(readCard);
    if (cards.length === 0) { return; }

    const sections = Array.from(document.querySelectorAll('section.level2'))
      .filter(s => s.querySelector('.quarto-listing'))
      // Use the heading's first part as the label ("'Meta' Tools - Things to..." -> "'Meta' Tools")
      .map(s => ({ id: s.id, el: s, label: s.querySelector('h2').textContent.split(' - ')[0].trim() }));

    const groups = [
      {
        key: 'section', title: 'Section',
        options: sections.map(s => ({ value: s.id, label: s.label })),
        values: card => card.section ? [card.section] : []
      },
      {
        key: 'status', title: 'Status',
        options: sortedValues(cards, c => c.status ? [c.status] : [], STATUS_ORDER)
          .map(v => ({ value: v, label: v })),
        values: card => card.status ? [card.status] : []
      },
      {
        key: 'origin', title: 'Made by',
        options: Object.keys(ORIGIN_LABELS).map(v => ({ value: v, label: ORIGIN_LABELS[v] })),
        values: card => card.origin
      },
      {
        key: 'category', title: 'Category', canMatchAll: true,
        options: sortedValues(cards, c => c.categories).map(v => ({ value: v, label: v })),
        values: card => card.categories
      }
    ];

    // The full span of dates, in whole days, for the date range
    const days = cards.map(c => c.day).filter(d => d !== null);
    const dateBounds = days.length > 0 && Math.min(...days) < Math.max(...days)
      ? { min: Math.min(...days), max: Math.max(...days) }
      : null;

    const state = readStateFromUrl(groups, dateBounds);
    if (arrivingCategory && groups[3].options.some(o => o.value === arrivingCategory)) {
      state.selected.category = [arrivingCategory];
    }

    const ui = buildPanel(groups, dateBounds, state, update);
    placePanel(ui.panel, host);

    // Long descriptions are fetched the first time someone searches
    // (or straight away, if they arrived from a link that has a search in it)
    let longTextRequested = false;
    const requestLongText = () => {
      if (longTextRequested) { return; }
      longTextRequested = true;
      loadLongDescriptions(cards, update);
    };
    ui.search.addEventListener('focus', requestLongText);
    ui.search.addEventListener('input', requestLongText);
    if (state.query.trim()) { requestLongText(); }

    function update() {
      // Show or hide each card
      for (const card of cards) {
        card.el.classList.toggle('facet-hidden', !matches(card, state, groups));
      }

      // With any filter on, hide sections left with nothing in them
      const filtering = isFiltering(state);
      for (const section of sections) {
        const shown = cards.some(c => c.section === section.id && !c.el.classList.contains('facet-hidden'));
        section.el.classList.toggle('facet-hidden', filtering && !shown);
        // ...and their entries in the page's Contents
        for (const tocLink of document.querySelectorAll(`#TOC a[data-scroll-target="#${CSS.escape(section.id)}"]`)) {
          const item = tocLink.closest('li') || tocLink;
          item.classList.toggle('facet-hidden', filtering && !shown);
        }
      }

      // Counts are of distinct entries: an entry in two sections counts once
      const total = countEntries(cards);
      const showing = countEntries(cards.filter(c => !c.el.classList.contains('facet-hidden')));
      ui.summary.textContent = filtering
        ? `Showing ${showing} of ${total} entries`
        : `Showing all ${total} entries`;
      ui.clear.hidden = !filtering;
      ui.noMatches.hidden = !(filtering && showing === 0);

      // How many entries each option would give, alongside the other choices
      for (const group of groups) {
        for (const option of group.options) {
          const trial = trialState(state, group, option.value);
          const n = countEntries(cards.filter(c => matches(c, trial, groups)));
          const button = ui.buttons[group.key][option.value];
          const pressed = state.selected[group.key].includes(option.value);
          button.setAttribute('aria-pressed', String(pressed));
          button.querySelector('.facet-count').textContent = n;
          button.disabled = !pressed && n === 0;
        }
        const chosen = state.selected[group.key].length;
        ui.chosenCounts[group.key].textContent = chosen > 0 ? `${chosen} chosen` : '';
      }
      if (ui.dateRange) { ui.dateRange.sync(); }

      writeStateToUrl(state);
    }

    update();
  }

  // ---- reading the page ----------------------------------------------------

  function readCard(el) {
    const section = el.closest('section.level2');
    const link = el.querySelector('a.title-link');
    const split = (value, sep) => (value || '').split(sep).map(v => v.trim()).filter(Boolean);
    const dateMs = Number(el.dataset.listingDateSort);
    const categories = split(el.dataset.facetCategories, '|');
    const textOf = selector => Array.from(el.querySelectorAll(selector)).map(e => e.textContent).join(' ');
    return {
      el: el,
      key: link ? link.getAttribute('href') : el.textContent,
      // The entry's own page, to find its long description in Quarto's search index
      page: link ? pagePath(link.href) : null,
      section: section ? section.id : null,
      status: (el.dataset.facetStatus || '').trim(),
      origin: split(el.dataset.facetOrigin, ' '),
      categories: categories,
      day: Number.isFinite(dateMs) ? Math.floor(dateMs / DAY_MS) : null,
      // What free-text search looks in: title, short description and tags,
      // plus the long description once it has loaded
      text: normalise([
        link ? link.textContent : '',
        textOf('.listing-abstract'),
        categories.join(' '),
        textOf('.area-button, .category-button')
      ].join(' ')),
      longText: ''
    };
  }

  // Lower case, without accents or curly quotes, so "Hölscher" matches "holscher"
  // and "it's" matches "it’s"
  function normalise(text) {
    return String(text)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
      .toLowerCase();
  }

  // A page's path, the same whether a link ends in index.html or / (Quarto
  // rewrites links on the page to the second; search.json uses the first)
  function pagePath(url) {
    return new URL(url).pathname.replace(/index\.html$/, '');
  }

  // An entry's long description is the body of its own page, which isn't on
  // this page. Quarto's site search index (search.json) holds the text of every
  // page, so use that. If it can't be loaded, search still covers the rest.
  function loadLongDescriptions(cards, onLoaded) {
    const offsetMeta = document.querySelector('meta[name="quarto:offset"]');
    const root = new URL(offsetMeta ? offsetMeta.content : './', window.location.href);
    fetch(new URL('search.json', root))
      .then(response => (response.ok ? response.json() : []))
      .then(records => {
        const textByPage = new Map();
        for (const record of Array.isArray(records) ? records : []) {
          const page = pagePath(new URL(String(record.href || '').split('#')[0], root));
          textByPage.set(page, (textByPage.get(page) || '') + ' ' + (record.text || ''));
        }
        for (const card of cards) {
          card.longText = normalise(textByPage.get(card.page) || '');
        }
        onLoaded();
      })
      .catch(() => {});
  }

  function sortedValues(cards, getValues, preferredOrder) {
    const seen = new Set();
    for (const card of cards) { getValues(card).forEach(v => seen.add(v)); }
    const values = Array.from(seen);
    if (preferredOrder) {
      const rank = v => (preferredOrder.indexOf(v) === -1 ? preferredOrder.length : preferredOrder.indexOf(v));
      return values.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    }
    return values.sort((a, b) => a.localeCompare(b));
  }

  // Quarto's entry pages link back with #category=<URI-encoded category>
  function readQuartoCategoryHash() {
    const hash = window.location.hash.slice(1);
    for (const part of hash.split('&')) {
      const [name, value] = part.split('=');
      if (name === 'category' && value) {
        try { return decodeURIComponent(decodeURIComponent(value)); } catch (e) { return null; }
      }
    }
    return null;
  }

  // ---- matching ------------------------------------------------------------

  function matches(card, state, groups) {
    for (const group of groups) {
      const chosen = state.selected[group.key];
      if (chosen.length === 0) { continue; }
      const has = group.values(card);
      const ok = (group.canMatchAll && state.matchAll)
        ? chosen.every(v => has.includes(v))
        : chosen.some(v => has.includes(v));
      if (!ok) { return false; }
    }
    if (state.dateFrom !== null || state.dateTo !== null) {
      if (card.day === null) { return false; }
      if (state.dateFrom !== null && card.day < state.dateFrom) { return false; }
      if (state.dateTo !== null && card.day > state.dateTo) { return false; }
    }
    // Every word typed must appear somewhere in the entry's searchable text
    const words = normalise(state.query).split(/\s+/).filter(Boolean);
    return words.every(w => card.text.includes(w) || card.longText.includes(w));
  }

  // The selection as it would be if this option were picked on its own
  // (or added to the others, when the group is matching all)
  function trialState(state, group, value) {
    const selected = Object.assign({}, state.selected);
    const addToOthers = group.canMatchAll && state.matchAll;
    selected[group.key] = addToOthers
      ? Array.from(new Set(state.selected[group.key].concat([value])))
      : [value];
    return Object.assign({}, state, { selected: selected });
  }

  function isFiltering(state) {
    return state.query.trim() !== ''
      || state.dateFrom !== null || state.dateTo !== null
      || Object.values(state.selected).some(v => v.length > 0);
  }

  function countEntries(cards) {
    return new Set(cards.map(c => c.key)).size;
  }

  // ---- dates ---------------------------------------------------------------

  // Whole days since 1970, in UTC, to and from the yyyy-mm-dd of date inputs
  function dayToIso(day) {
    return new Date(day * DAY_MS).toISOString().slice(0, 10);
  }

  function isoToDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS) : null;
  }

  function formatDay(day) {
    return new Date(day * DAY_MS).toLocaleDateString('en-GB',
      { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }

  // ---- the panel -----------------------------------------------------------

  // In the right-hand sidebar when Quarto shows it, otherwise above the sections
  function placePanel(panel, host) {
    const sidebar = document.getElementById('quarto-margin-sidebar');
    const wide = window.matchMedia(SIDEBAR_MEDIA);
    const place = () => {
      if (sidebar && wide.matches) {
        sidebar.prepend(panel);
        panel.classList.add('facet-panel-sidebar');
      } else {
        host.appendChild(panel);
        panel.classList.remove('facet-panel-sidebar');
      }
    };
    place();
    wide.addEventListener('change', place);
  }

  function buildPanel(groups, dateBounds, state, onChange) {
    const panel = document.createElement('div');
    panel.className = 'facet-panel';
    const buttons = {};
    const chosenCounts = {};

    const heading = document.createElement('h2');
    heading.className = 'facet-heading';
    heading.textContent = 'Filter this page';
    panel.appendChild(heading);

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'facet-search form-control';
    search.placeholder = 'Search titles, descriptions, tags';
    search.setAttribute('aria-label', 'Search titles, short and long descriptions, and tags');
    search.value = state.query;
    search.addEventListener('input', () => { state.query = search.value; onChange(); });
    panel.appendChild(search);

    let dateRange = null;
    for (const group of groups) {
      // The date range goes before the long list of categories, so it stays in view
      if (group.key === 'category' && dateBounds) {
        const { body } = addGroup(panel, 'Atlas entry last updated');
        dateRange = buildDateRange(body, dateBounds, state, onChange);
      }
      if (group.options.length === 0) { continue; }
      buttons[group.key] = {};
      const { body, chosen } = addGroup(panel, group.title);
      chosenCounts[group.key] = chosen;

      if (group.canMatchAll) {
        const label = document.createElement('label');
        label.className = 'facet-match-all';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = state.matchAll;
        box.addEventListener('change', () => { state.matchAll = box.checked; onChange(); });
        label.appendChild(box);
        label.appendChild(document.createTextNode(' Entries must have every chosen category'));
        body.appendChild(label);
      }

      const row = document.createElement('div');
      row.className = 'facet-options';
      for (const option of group.options) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'facet-option';
        button.innerHTML = '<span class="facet-label"></span> <span class="facet-count"></span>';
        button.querySelector('.facet-label').textContent = option.label;
        button.addEventListener('click', () => {
          const chosenValues = state.selected[group.key];
          const at = chosenValues.indexOf(option.value);
          if (at === -1) { chosenValues.push(option.value); } else { chosenValues.splice(at, 1); }
          onChange();
        });
        buttons[group.key][option.value] = button;
        row.appendChild(button);
      }
      body.appendChild(row);
    }

    const footer = document.createElement('div');
    footer.className = 'facet-footer';
    const summary = document.createElement('span');
    summary.className = 'facet-summary';
    summary.setAttribute('aria-live', 'polite');
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'facet-clear';
    clear.textContent = 'Clear all filters';
    clear.addEventListener('click', () => {
      for (const key of Object.keys(state.selected)) { state.selected[key] = []; }
      state.query = '';
      state.matchAll = false;
      state.dateFrom = null;
      state.dateTo = null;
      search.value = '';
      const box = panel.querySelector('.facet-match-all input');
      if (box) { box.checked = false; }
      onChange();
    });
    footer.appendChild(summary);
    footer.appendChild(clear);
    panel.appendChild(footer);

    const noMatches = document.createElement('p');
    noMatches.className = 'facet-no-matches';
    noMatches.textContent = 'No entries match all of these filters. Try removing one.';
    panel.appendChild(noMatches);

    return { panel, search, buttons, chosenCounts, dateRange, summary, clear, noMatches };
  }

  // A group that can be folded away, so the sidebar doesn't get too long
  function addGroup(panel, title) {
    const details = document.createElement('details');
    details.className = 'facet-group';
    details.open = true;
    const summary = document.createElement('summary');
    const name = document.createElement('span');
    name.className = 'facet-group-title';
    name.textContent = title;
    const chosen = document.createElement('span');
    chosen.className = 'facet-chosen';
    summary.appendChild(name);
    summary.appendChild(chosen);
    details.appendChild(summary);
    const body = document.createElement('div');
    body.className = 'facet-group-body';
    details.appendChild(body);
    panel.appendChild(details);
    return { body, chosen };
  }

  // Two sliders sharing one track, plus date boxes for typing exact dates.
  // A missing end (null in state) means "no limit at that end".
  function buildDateRange(body, bounds, state, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'facet-date';

    const slider = document.createElement('div');
    slider.className = 'facet-range';
    const track = document.createElement('div');
    track.className = 'facet-range-track';
    const fill = document.createElement('div');
    fill.className = 'facet-range-fill';
    track.appendChild(fill);
    slider.appendChild(track);

    const makeThumb = (label) => {
      const input = document.createElement('input');
      input.type = 'range';
      input.min = bounds.min;
      input.max = bounds.max;
      input.step = 1;
      input.setAttribute('aria-label', label);
      slider.appendChild(input);
      return input;
    };
    const fromThumb = makeThumb('Updated on or after');
    const toThumb = makeThumb('Updated on or before');
    wrap.appendChild(slider);

    const ends = document.createElement('div');
    ends.className = 'facet-range-ends';
    ends.innerHTML = '<span></span><span></span>';
    ends.children[0].textContent = formatDay(bounds.min);
    ends.children[1].textContent = formatDay(bounds.max);
    wrap.appendChild(ends);

    const boxes = document.createElement('div');
    boxes.className = 'facet-date-boxes';
    const makeBox = (labelText) => {
      const label = document.createElement('label');
      const span = document.createElement('span');
      span.textContent = labelText;
      const input = document.createElement('input');
      input.type = 'date';
      input.className = 'form-control form-control-sm';
      input.min = dayToIso(bounds.min);
      input.max = dayToIso(bounds.max);
      label.appendChild(span);
      label.appendChild(input);
      boxes.appendChild(label);
      return input;
    };
    const fromBox = makeBox('From');
    const toBox = makeBox('To');
    wrap.appendChild(boxes);
    body.appendChild(wrap);

    const from = () => (state.dateFrom === null ? bounds.min : state.dateFrom);
    const to = () => (state.dateTo === null ? bounds.max : state.dateTo);
    // Store an end at the edge of the data as "no limit", so entries
    // added later aren't cut off by an old shared link
    const setFrom = (day) => {
      const d = Math.min(Math.max(day, bounds.min), to());
      state.dateFrom = d <= bounds.min ? null : d;
    };
    const setTo = (day) => {
      const d = Math.max(Math.min(day, bounds.max), from());
      state.dateTo = d >= bounds.max ? null : d;
    };

    fromThumb.addEventListener('input', () => { setFrom(Number(fromThumb.value)); onChange(); });
    toThumb.addEventListener('input', () => { setTo(Number(toThumb.value)); onChange(); });
    fromBox.addEventListener('change', () => {
      const day = isoToDay(fromBox.value);
      setFrom(day === null ? bounds.min : day);
      onChange();
    });
    toBox.addEventListener('change', () => {
      const day = isoToDay(toBox.value);
      setTo(day === null ? bounds.max : day);
      onChange();
    });

    function sync() {
      const f = from();
      const t = to();
      fromThumb.value = f;
      toThumb.value = t;
      fromThumb.setAttribute('aria-valuetext', formatDay(f));
      toThumb.setAttribute('aria-valuetext', formatDay(t));
      fromBox.value = dayToIso(f);
      toBox.value = dayToIso(t);
      const span = bounds.max - bounds.min;
      fill.style.left = `${((f - bounds.min) / span) * 100}%`;
      fill.style.right = `${((bounds.max - t) / span) * 100}%`;
      // When the thumbs meet at the right-hand end, keep "from" on top so it can still be dragged left
      fromThumb.style.zIndex = f > bounds.min + span / 2 ? 3 : 1;
    }

    return { sync };
  }

  // ---- the URL -------------------------------------------------------------

  function readStateFromUrl(groups, dateBounds) {
    const params = new URLSearchParams(window.location.search);
    const selected = {};
    for (const group of groups) {
      const known = new Set(group.options.map(o => o.value));
      selected[group.key] = params.getAll(group.key).filter(v => known.has(v));
    }
    let dateFrom = dateBounds ? isoToDay(params.get('from')) : null;
    let dateTo = dateBounds ? isoToDay(params.get('to')) : null;
    if (dateFrom !== null && dateFrom <= dateBounds.min) { dateFrom = null; }
    if (dateTo !== null && dateTo >= dateBounds.max) { dateTo = null; }
    if (dateFrom !== null && dateTo !== null && dateFrom > dateTo) { [dateFrom, dateTo] = [dateTo, dateFrom]; }
    return {
      selected: selected,
      matchAll: params.get('match') === 'all',
      // Not 'q': Quarto's site search reads and removes ?q= from the address
      query: params.get('search') || '',
      dateFrom: dateFrom,
      dateTo: dateTo
    };
  }

  function writeStateToUrl(state) {
    const url = new URL(window.location.href);
    const params = new URLSearchParams();
    if (state.query.trim()) { params.set('search', state.query.trim()); }
    for (const [key, values] of Object.entries(state.selected)) {
      values.forEach(v => params.append(key, v));
    }
    if (state.matchAll) { params.set('match', 'all'); }
    if (state.dateFrom !== null) { params.set('from', dayToIso(state.dateFrom)); }
    if (state.dateTo !== null) { params.set('to', dayToIso(state.dateTo)); }
    url.search = params.toString();
    // Drop Quarto's #category=..., which this panel has taken over
    if (url.hash.startsWith('#category=')) { url.hash = ''; }
    window.history.replaceState(null, '', url.toString());

    // Quarto writes the page's full URL, query string included, into the
    // Contents links when the page loads. Keep them on the current filters.
    for (const tocLink of document.querySelectorAll('#TOC a[data-scroll-target^="#"]')) {
      const target = new URL(url.toString());
      target.hash = tocLink.getAttribute('data-scroll-target');
      tocLink.setAttribute('href', target.toString());
    }
  }

  // Quarto sets up its listings on DOMContentLoaded in the page head, so by the
  // time this (at the end of the body) runs, they exist
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
</script>
