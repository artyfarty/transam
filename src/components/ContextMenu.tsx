import { useState } from 'react';

export interface MenuItem {
  label?: string;
  onClick?: () => void;
  danger?: boolean;
  separator?: boolean;
  disabled?: boolean;
  /** radio-style mark in front of the label (undefined = no check column) */
  checked?: boolean;
  /** opens to the side on hover */
  submenu?: MenuItem[];
}

interface Props {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

function Items({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <div
            key={i}
            className={`ctx-item ${it.danger ? 'danger' : ''} ${it.disabled ? 'disabled' : ''} ${it.submenu ? 'has-sub' : ''}`}
            onMouseEnter={() => setOpen(it.submenu && !it.disabled ? i : null)}
            onClick={() => {
              if (it.disabled || it.submenu) return;
              it.onClick?.();
              onClose();
            }}
          >
            {it.checked !== undefined && <span className="ctx-check">{it.checked ? '●' : ''}</span>}
            {it.label}
            {it.submenu && <span className="ctx-arrow">›</span>}
            {it.submenu && open === i && (
              <div className="ctx ctx-sub">
                <Items items={it.submenu} onClose={onClose} />
              </div>
            )}
          </div>
        ),
      )}
    </>
  );
}

export function ContextMenu({ x, y, items, onClose }: Props) {
  // open submenus to the left when there's no room on the right
  const flip = x > window.innerWidth - 480;
  return (
    <div className="ctx-back" onMouseDown={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div
        className={`ctx ${flip ? 'flip' : ''}`}
        style={{ left: x, top: y }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Items items={items} onClose={onClose} />
      </div>
    </div>
  );
}
