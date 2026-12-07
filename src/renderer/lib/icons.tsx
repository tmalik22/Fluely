// Hand-drawn 16px stroke icons. currentColor everywhere so CSS controls tint.
import type { SVGProps } from "react";

const base = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

type P = SVGProps<SVGSVGElement>;

export const IconGrip = (p: P) => (
  <svg {...base} {...p}>
    <circle cx="6" cy="4" r="0.6" fill="currentColor" />
    <circle cx="10" cy="4" r="0.6" fill="currentColor" />
    <circle cx="6" cy="8" r="0.6" fill="currentColor" />
    <circle cx="10" cy="8" r="0.6" fill="currentColor" />
    <circle cx="6" cy="12" r="0.6" fill="currentColor" />
    <circle cx="10" cy="12" r="0.6" fill="currentColor" />
  </svg>
);

export const IconStart = (p: P) => (
  <svg {...base} {...p}>
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="2.25" fill="currentColor" stroke="none" />
  </svg>
);

export const IconStop = (p: P) => (
  <svg {...base} {...p}>
    <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />
  </svg>
);

export const IconChat = (p: P) => (
  <svg {...base} {...p}>
    <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11h0A1 1 0 0 1 3 10z" />
  </svg>
);

export const IconPanel = (p: P) => (
  <svg {...base} {...p}>
    <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
    <path d="M6.5 3v10" />
  </svg>
);

export const IconSend = (p: P) => (
  <svg {...base} {...p}>
    <path d="M8 13V3.5M4 7.5 8 3.5l4 4" />
  </svg>
);

export const IconExpand = (p: P) => (
  <svg {...base} {...p}>
    <path d="M4 10l4-4 4 4" />
  </svg>
);

export const IconCollapse = (p: P) => (
  <svg {...base} {...p}>
    <path d="M4 6l4 4 4-4" />
  </svg>
);

export const IconScreen = (p: P) => (
  <svg {...base} {...p}>
    <rect x="2" y="3" width="12" height="8" rx="1.25" />
    <path d="M6 13.5h4" />
  </svg>
);

export const IconEyeOff = (p: P) => (
  <svg {...base} {...p}>
    <path d="M2 8s2.25-4 6-4c1.1 0 2.06.34 2.87.84M14 8s-2.25 4-6 4c-1.1 0-2.06-.34-2.87-.84" />
    <path d="M3 13 13 3" />
  </svg>
);

export const IconLogo = (p: P) => (
  <svg {...base} {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M5.5 9.5c.8.9 1.6 1.3 2.5 1.3s1.7-.4 2.5-1.3" />
    <circle cx="6" cy="6.5" r="0.7" fill="currentColor" stroke="none" />
    <circle cx="10" cy="6.5" r="0.7" fill="currentColor" stroke="none" />
  </svg>
);
