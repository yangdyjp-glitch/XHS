// The original select remains the source of truth for values, groups, form data and change events.
// One transient picker serves all marked, single-value filters on the page.
export function installFilterMenus(theme) {
  if (typeof document === "undefined") return () => {};
  const selector = "select[data-filter-menu]:not([multiple]):enabled";
  const lifetime = new AbortController();
  let picker;
  const listen = (target, type, handler) =>
    target.addEventListener(type, handler, { capture: true, signal: lifetime.signal });

  function open(select, initial = "") {
    picker?.close();
    const title = select.dataset.filterMenu;
    const choices = Array.from(select.options).filter(o => !o.hidden && !o.closest("optgroup[hidden]"));
    const searchable = choices.length >= 9;
    const showHeading = !searchable && select.closest(".column-filter");
    const panel = element("div", "ty-filter-pop");
    panel.dataset.theme = theme;
    panel.lang = "zh-CN";
    const search = searchable ? element("input", "ty-filter-search") : null;
    const list = element("div", "ty-filter-list");
    list.id = "ty-filter-options";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", title);
    const focusTarget = search || list;
    if (search) {
      const bar = element("div", "ty-filter-bar");
      search.placeholder = "搜索" + title;
      search.autocomplete = "off";
      search.spellcheck = false;
      search.setAttribute("aria-label", search.placeholder);
      search.setAttribute("role", "combobox");
      search.setAttribute("aria-autocomplete", "list");
      search.setAttribute("aria-expanded", "true");
      search.setAttribute("aria-controls", list.id);
      search.value = initial;
      bar.append(search);
      panel.append(bar);
    } else {
      list.tabIndex = -1;
      if (showHeading) panel.append(element("div", "ty-filter-heading", title));
    }
    panel.append(list);
    const root = select.closest("dialog[open]") || document.body;
    root.append(panel);
    let active = -1;
    let rows = [];
    const events = new AbortController();
    const on = (node, name, fn, capture = false) => node.addEventListener(name, fn, { signal: events.signal, capture });
    const observer = new MutationObserver(() => {
      if (!select.isConnected || !select.matches(selector) || !select.getClientRects().length) close();
      else if (select.options.length !== optionsLength || select.value !== originalValue) close();
    });
    const originalValue = select.value;
    const optionsLength = select.options.length;
    function close(restore = false) {
      if (picker?.panel !== panel) return;
      picker = null;
      observer.disconnect();
      events.abort();
      panel.remove();
      select.removeAttribute("aria-expanded");
      select.removeAttribute("aria-controls");
      if (restore && select.isConnected) select.focus({preventScroll:true});
    }
    function commit(option) {
      if (option.closest(":disabled") || option.hidden || option.closest("select") !== select) return;
      close(true);
      if (select.selectedIndex === option.index) return;
      select.selectedIndex = option.index;
      select.dispatchEvent(new Event("input", { bubbles:true }));
      select.dispatchEvent(new Event("change", { bubbles:true }));
    }
    function highlight(index, reveal) {
      if (active >= 0) rows[active].node.classList.remove("is-current");
      active = index;
      if (active < 0) { focusTarget.removeAttribute("aria-activedescendant"); return; }
      const {node} = rows[active];
      node.classList.add("is-current");
      focusTarget.setAttribute("aria-activedescendant", node.id);
      if (reveal) node.scrollIntoView({block:"nearest", inline:"nearest"});
    }
    function render() {
      const term = normalize(search?.value);
      list.replaceChildren();
      active = -1;
      rows = [];
      let group;
      for (const opt of choices) {
        const heading = opt.parentElement.tagName === "OPTGROUP" ? opt.parentElement.label : "";
        if (term && !normalize(heading + opt.label).includes(term)) continue;
        if (heading && heading !== group && !(showHeading && title === heading)) list.append(element("div", "ty-filter-group", heading));
        group = heading;
        const node = element("div", "ty-filter-item");
        node.id = list.id + "-" + opt.index;
        node.setAttribute("role", "option");
        node.setAttribute("aria-selected", String(opt.selected));
        const label = element("span", "ty-filter-text", opt.dataset.filterLabel || opt.label);
        if (opt.dataset.projectLevel) label.dataset.projectLevel = opt.dataset.projectLevel;
        node.append(label);
        if (opt.dataset.filterCount) node.append(element("span", "ty-filter-count", opt.dataset.filterCount));
        if (opt.matches(":disabled")) node.setAttribute("aria-disabled", "true");
        else {
          const index = rows.length;
          rows.push({ node, opt });
          node.onpointermove = () => { if (active !== index) highlight(index, false); };
          node.onmousedown = e => e.preventDefault();
          node.onclick = () => commit(opt);
        }
        list.append(node);
      }
      if (!list.childElementCount) {
        const empty = element("div", "ty-filter-empty", term ? "没有匹配的选项" : "暂无可选项");
        empty.setAttribute("role", "status");
        list.append(empty);
      }
      const selected = rows.findIndex(r => r.opt.selected);
      list.scrollTop = 0;
      highlight(rows.length ? Math.max(0, selected) : -1, true);
    }
    function position() {
      const r = select.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return close();
      const edge = 10, gap = 6;
      const below = innerHeight - r.bottom - edge - gap;
      const above = r.top - edge - gap;
      const up = below < Math.min(352, choices.length * 36 + (searchable ? 66 : 30)) && above > below;
      const room = Math.max(100, up ? above : below);
      const width = Math.min(innerWidth - 2 * edge, Math.max(r.width, searchable ? 252 : 218,
        choices.some(o => (o.dataset.filterLabel || o.label).length > 16) ? 320 : 0));
      const left = r.left + width <= innerWidth - edge ? r.left : r.right - width;
      Object.assign(panel.style, {
        width: width + "px", maxHeight: Math.min(room, 368) + "px",
        left: Math.max(edge, Math.min(left, innerWidth - edge - width)) + "px",
        top: up ? "auto" : r.bottom + gap + "px",
        bottom: up ? innerHeight - r.top + gap + "px" : "auto",
        transformOrigin: up ? "bottom" : "top",
      });
    }
    picker = { select, panel, close };
    select.setAttribute("aria-expanded", "true");
    select.setAttribute("aria-controls", list.id);
    position();
    if (!panel.isConnected) return;
    render();
    focusTarget.focus({ preventScroll:true });
    if (search) on(search,"input",render);
    on(panel, "keydown", e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Tab") { close(true); return; }
      if (e.key === "Escape") close(true);
      else if (e.key === "Enter" || (!search && e.key === " ")) {
        if (active >= 0) commit(rows[active].opt);
      } else if (["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
        if (rows.length) {
          const last = rows.length - 1;
          highlight(e.key === "Home" ? 0 : e.key === "End" ? last :
            (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length, true);
        }
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    on(document, "focusin", e => { if (!panel.contains(e.target) && e.target !== select) close(); }, true);
    on(window, "resize", position);
    on(window, "scroll", e => { if (!panel.contains(e.target)) position(); }, true);
    on(window, "blur", () => close());
    on(window, "popstate", () => close());
    on(window, "hashchange", () => close());
    observer.observe(root, {subtree:true,childList:true});
    observer.observe(select, {attributes:true,attributeFilter:["disabled"]});
  }

  listen(document, "pointerdown", e => {
    if (picker && !picker.panel.contains(e.target) && e.target !== picker.select) picker.close();
  });
  listen(document, "mousedown", e => {
    const select = e.target;
    if (e.button !== 0 || !select.matches?.(selector) || select.size > 1 || !matchMedia("(pointer:fine)").matches) return;
    e.preventDefault();
    if (picker?.select === select) return picker.close(true);
    select.focus({preventScroll:true});
    open(select);
  });
  listen(document, "keydown", e => {
    if (e.isComposing || e.ctrlKey || e.metaKey || !e.target.matches?.(selector) || e.target.size > 1) return;
    const type = !e.altKey && e.key.length === 1 && e.key !== " " && e.target.options.length >= 9;
    if (!type && !["Enter"," ","ArrowDown","ArrowUp","F4"].includes(e.key)) return;
    e.preventDefault();
    open(e.target, type ? e.key : "");
  });
  return () => { picker?.close(); lifetime.abort(); };
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function normalize(value = "") {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}
