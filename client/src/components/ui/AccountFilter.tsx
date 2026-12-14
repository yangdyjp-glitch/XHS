import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Selection applies immediately. Empty selection always represents the full visible matrix.
export default function AccountFilter({ accounts, selected, onChange, widthClass = "w-[16.5rem]" }: {
  accounts?: { id: number; accountName: string; mainColor?: string | null }[];
  selected: number[];
  onChange: (ids: number[]) => void;
  widthClass?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const searchable = (accounts?.length ?? 0) >= 9;
  const term = query.normalize("NFKC").toLowerCase().trim();
  const matches = accounts?.filter(a => a.accountName.normalize("NFKC").toLowerCase().includes(term));

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const anchor = trigger.current, panel = menu.current;
    if (!open || !anchor || !panel) return;
    const position = () => {
      const r = anchor.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight || !r.width) return setOpen(false);
      const width = Math.min(innerWidth - 20, Math.max(268, r.width));
      const up = innerHeight - r.bottom < 360 && r.top > innerHeight - r.bottom;
      Object.assign(panel.style, {
        width: width + "px", left: Math.max(10, Math.min(r.left, innerWidth - width - 10)) + "px",
        maxHeight: Math.min(384, (up ? r.top : innerHeight - r.bottom) - 16) + "px",
        top: up ? "auto" : r.bottom + 6 + "px",
        bottom: up ? innerHeight - r.top + 6 + "px" : "auto",
      });
    };
    const dismiss = (e: Event) => {
      const target = e.target as Node;
      if (!panel.contains(target) && !anchor.contains(target)) setOpen(false);
    };
    const events = new AbortController();
    const opts = { signal: events.signal, capture: true };
    document.addEventListener("pointerdown", dismiss, opts);
    document.addEventListener("focusin", dismiss, opts);
    window.addEventListener("resize", position, opts);
    window.addEventListener("scroll", position, opts);
    window.addEventListener("blur", () => setOpen(false), { signal: events.signal });
    position();
    panel.querySelector<HTMLElement>(".ty-filter-search, input:checked, button")?.focus({ preventScroll: true });
    return () => events.abort();
  }, [open]);

  const label = selected.length === 0
    ? "全部账号"
    : selected.length === 1
      ? accounts?.find((a) => a.id === selected[0])?.accountName || "1 个账号"
      : `已选 ${selected.length} 个账号`;

  const toggle = (id: number) => {
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  };

  return (
    <div>
      <button type="button" ref={trigger} aria-label={`筛选账号，${label}`}
        aria-controls={open ? id : undefined} aria-expanded={open} aria-haspopup="dialog"
        onClick={() => { setQuery(""); setOpen(!open); }}
        onKeyDown={e => {
          if (e.key === "ArrowDown") { e.preventDefault(); setQuery(""); setOpen(true); }
        }}
        className={`compass-account-filter flex items-center gap-2 transition-colors ${widthClass} justify-between`}
      >
        <span className={`flex-1 min-w-0 truncate text-left ${selected.length > 0 ? "text-ink" : "text-muted"}`}>{label}</span>
        <svg className={`w-3 h-3 text-muted shrink-0 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && createPortal(
        <div ref={menu} id={id} className="ty-filter-pop" data-theme="compass"
          role="dialog" aria-label="筛选账号"
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input, button"));
            const pos = items.indexOf(e.target as HTMLElement);
            if (e.key === "Tab" && (e.shiftKey ? pos === 0 : pos === items.length - 1)) { close(); return; }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              items[(pos + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
            } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
              e.preventDefault();
              if (e.target.type === "checkbox") e.target.click();
              else if (matches?.length === 1) toggle(matches[0].id);
            }
          }}>
          {searchable && <div className="ty-filter-bar">
            <input className="ty-filter-search" placeholder="搜索账号" aria-label="搜索账号"
              value={query} onChange={e => setQuery(e.target.value)} />
          </div>}
          <div className="ty-filter-list">
            <button className="account-item" type="button" aria-pressed={!selected.length}
              onClick={() => { onChange([]); close(); }}>
              全部账号 <span className="ty-filter-count">{accounts?.length ?? 0}</span>
            </button>
            {matches?.map(a => (
              <label key={a.id} className="account-item">
                <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} />
                {a.mainColor && <span className="account-color" style={{ backgroundColor: a.mainColor }} />}
                <span>{a.accountName}</span>
              </label>
            ))}
            {!matches?.length && <div role="status" className="ty-filter-empty">{term ? "没有匹配的账号" : "暂无可选账号"}</div>}
          </div>
          <div className="account-footer">
            <span aria-live="polite">{selected.length ? `已选 ${selected.length} 个账号` : "显示全部账号"}</span>
            <button type="button" onClick={close}>完成</button>
          </div>
        </div>, document.body
      )}
    </div>
  );
}
