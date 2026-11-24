// Íconos de línea propios (SVG inline, sin dependencias). Heredan color con currentColor.
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;
const base = (p: P) => ({
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  ...p,
});

export const IconWarning = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.5 2.5 20h19L12 3.5Z" fill="currentColor" stroke="none" />
    <path d="M12 10v4.5M12 17.2v.1" stroke="#fff" strokeWidth={2} />
  </svg>
);
export const IconInfo = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" />
    <path d="M12 11v5M12 7.8v.1" stroke="#fff" strokeWidth={2} />
  </svg>
);
export const IconShield = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8.2 7.5 9.5 4.4-1.3 7.5-5.1 7.5-9.5V6L12 3Z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);
export const IconThermo = (p: P) => (
  <svg {...base(p)}>
    <path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0Z" />
    <path d="M12 10v7" />
  </svg>
);
export const IconTank = (p: P) => (
  <svg {...base(p)}>
    <rect x="5" y="4" width="14" height="16" rx="2" />
    <path d="M5 13h14" />
  </svg>
);
export const IconDoor = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 20V4h12v16M3.5 20h17" />
    <path d="M14.5 12.5v.1" strokeWidth={2.2} />
  </svg>
);
export const IconBulb = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 18h6M10 21h4M8 14a6 6 0 1 1 8 0c-.8.7-1 1.6-1 2.5V17H9v-.5c0-.9-.2-1.8-1-2.5Z" />
  </svg>
);
export const IconCalendar = (p: P) => (
  <svg {...base(p)}>
    <rect x="4" y="5" width="16" height="15" rx="1.5" />
    <path d="M4 10h16M8 3v4M16 3v4" />
  </svg>
);
export const IconClock = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </svg>
);
export const IconHash = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 4 7 20M17 4l-2 16M4.5 9h16M3.5 15h16" />
  </svg>
);
export const IconSearch = (p: P) => (
  <svg {...base(p)}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4 4" />
  </svg>
);
export const IconBell = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16ZM10 20.5h4" />
  </svg>
);
export const IconBus = (p: P) => (
  <svg {...base(p)}>
    <rect x="4" y="3.5" width="16" height="14" rx="2" />
    <path d="M4 11h16M8 17.5V20M16 17.5V20M7.5 14.5h.1M16.5 14.5h.1" />
  </svg>
);
export const IconExpand = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
);
export const IconCollapse = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
  </svg>
);
export const IconPlus = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const IconMinus = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 12h14" />
  </svg>
);
export const IconReset = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5" />
  </svg>
);
export const IconDroplet = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.5s6 6.4 6 10.5a6 6 0 0 1-12 0c0-4.1 6-10.5 6-10.5Z" />
  </svg>
);
export const IconWind = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h7" />
  </svg>
);
export const IconTap = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 9h9a3 3 0 0 1 3 3v2M9 9V6h4M7 6h8M17 18.5v.1" strokeWidth={1.8} />
  </svg>
);
export const IconExtinguisher = (p: P) => (
  <svg {...base(p)}>
    <rect x="8" y="8" width="7" height="13" rx="2" />
    <path d="M11.5 8V5.5M11.5 5.5h4l2 2M10 4h3" />
  </svg>
);
export const IconExit = (p: P) => (
  <svg {...base(p)}>
    <path d="M14 4h5v16h-5M10 8l4 4-4 4M14 12H4" />
  </svg>
);
