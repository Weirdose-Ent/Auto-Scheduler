import { ReactNode, RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** A small panel attached to a button. Opens downwards, or upwards when there's no room. */
function Popover({ anchor, onClose, align = "left", children }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; align?: "left" | "right"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ opacity: 0 });

  useLayoutEffect(() => {
    const a = anchor.current?.getBoundingClientRect();
    const el = ref.current;
    if (!a || !el) return;
    const below = window.innerHeight - a.bottom - 12;
    const above = a.top - 12;
    const up = below < Math.min(el.scrollHeight, 320) && above > below;
    const width = Math.max(a.width, el.offsetWidth);
    const left = align === "right" ? a.right - width : a.left;
    // Hidden with opacity, not visibility, so the first item can take the keyboard straight away.
    setStyle({
      minWidth: a.width,
      left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
      maxHeight: Math.min(320, up ? above : below),
      ...(up ? { bottom: window.innerHeight - a.top + 4 } : { top: a.bottom + 4 }),
    });
  }, [anchor, align]);

  useEffect(() => {
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div ref={ref} className="popover" style={style}>
      {children}
    </div>,
    document.body,
  );
}

export type Option = { value: string; label: string; disabled?: boolean; title?: string; /** Heading this option sits under. */ group?: string };

/** The app's own drop-down list. Works like a normal one from the keyboard: arrows, Home/End, typing, Enter, Esc. */
export function Select({
  value,
  options,
  onChange,
  disabled,
  placeholder = "",
  label,
  className = "",
}: {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  /** Read out by screen readers when there's no visible label around it. */
  label?: string;
  className?: string;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const current = options.find((o) => o.value === value);
  const close = useRef(() => setOpen(false)).current;

  const show = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (o?: Option) => {
    if (!o || o.disabled) return;
    setOpen(false);
    button.current?.focus();
    if (o.value !== value) onChange(o.value);
  };
  /** The next option that can be picked, going one way. */
  const step = (from: number, by: 1 | -1) => {
    for (let i = from + by; i >= 0 && i < options.length; i += by) if (!options[i].disabled) return i;
    return from;
  };

  useEffect(() => {
    if (open) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, id]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Tab") return setOpen(false);
    if (e.key === "Escape") {
      if (open) e.stopPropagation();
      return setOpen(false);
    }
    const go = (i: number) => {
      e.preventDefault();
      if (open) setActive(i);
      else show();
    };
    if (e.key === "ArrowDown") return go(step(active, 1));
    if (e.key === "ArrowUp") return go(step(active, -1));
    if (e.key === "Home") return go(step(-1, 1));
    if (e.key === "End") return go(step(options.length, -1));
    const searching = typed.current.text !== "" && Date.now() - typed.current.at < 700;
    if (e.key === "Enter" || (e.key === " " && !searching)) {
      e.preventDefault();
      return open ? pick(options[active]) : show();
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      typed.current = { text: (searching ? typed.current.text : "") + e.key.toLowerCase(), at: Date.now() };
      const i = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text));
      if (!open) show();
      if (i >= 0) setActive(i);
    }
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        aria-label={label ? `${label}: ${current?.label ?? placeholder}` : undefined}
        className={`select ${className}`}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <span className={current ? "select-value" : "select-value muted"}>{current?.label ?? placeholder}</span>
        <Chevron />
      </button>
      {open && (
        <Popover anchor={button} onClose={close}>
          {/* preventDefault keeps focus on the button, and stops a surrounding label reacting. */}
          <div role="listbox" id={id} onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}>
            {options.map((o, i) => (
              <div key={o.value}>
                {o.group && o.group !== options[i - 1]?.group && <div className="popover-head">{o.group}</div>}
                <div
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={o.value === value}
                  aria-disabled={o.disabled}
                  title={o.title}
                  className={`popover-item${i === active ? " active" : ""}`}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => pick(o)}
                >
                  <span>{o.label}</span>
                  {o.value === value && <Tick />}
                </div>
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

export type MenuItem = { key: string; label: string; icon?: ReactNode; danger?: boolean; onPick: () => void };

/** A text button that runs its action, or offers a short list when there's more than one to choose from. */
export function MenuButton({ label, items, disabled }: { label: string; items: MenuItem[]; disabled?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = useRef(() => setOpen(false)).current;

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [open]);

  function onKeyDown(e: React.KeyboardEvent) {
    const all = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") all[(i + 1) % all.length]?.focus();
    else if (e.key === "ArrowUp") all[(i - 1 + all.length) % all.length]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") {
      setOpen(false);
      button.current?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  if (items.length === 0) return null;
  const single = items.length === 1;
  return (
    <>
      <button
        ref={button}
        className="link"
        disabled={disabled}
        aria-haspopup={single ? undefined : "menu"}
        aria-expanded={single ? undefined : open}
        onClick={() => (single ? items[0].onPick() : setOpen(!open))}
      >
        {label}
      </button>
      {open && !single && (
        <Popover anchor={button} onClose={close} align="right">
          <div ref={list} role="menu" aria-label={label} onKeyDown={onKeyDown}>
            {items.map((m) => (
              <button
                key={m.key}
                role="menuitem"
                className={`popover-item${m.danger ? " danger" : ""}`}
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  m.onPick();
                }}
              >
                {m.icon}
                <span>{m.label}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

const Chevron = () => (
  <svg className="select-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 4.5l3 3 3-3" />
  </svg>
);

const Tick = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3.5 8.5l3 3 6-7" />
  </svg>
);
