import React from 'react';
import type { GeometryToolMode } from './geometryTypes';

export const GeoToolIcon: React.FC<{
  mode: GeometryToolMode;
  className?: string;
}> = ({ mode, className = 'w-[18px] h-[18px]' }) => {
  switch (mode) {
    case 'select':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5.5 3.5l12.5 8.3-5.4 1.4-2.4 5.3-4.7-15Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'point':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="3.4" stroke="currentColor" strokeWidth="2.1" />
        </svg>
      );
    case 'segment':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="6.4" y1="17.6" x2="17.6" y2="6.4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="5.4" cy="18.6" r="2.2" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="18.6" cy="5.4" r="2.2" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      );
    case 'line':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="3" y1="21" x2="21" y2="3" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <circle cx="8" cy="16" r="2.1" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.75" />
          <circle cx="16" cy="8" r="2.1" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.75" />
        </svg>
      );
    case 'ray':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="6.5" y1="17.5" x2="20.5" y2="3.5" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <circle cx="5.5" cy="18.5" r="2.2" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="13.8" cy="10.2" r="1.9" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.75" />
        </svg>
      );
    case 'arrow':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="5" y1="19" x2="18.5" y2="5.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M11.5 5.2H18.8V12.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'circle-center':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="2" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.7" />
        </svg>
      );
    case 'triangle':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="12,4.5 20,19 4,19" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round" />
        </svg>
      );
    case 'rectangle':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4.5" y="6.5" width="15" height="11" rx="1" stroke="currentColor" strokeWidth="1.85" />
        </svg>
      );
    case 'regular-polygon':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon
            points="12,3.8 19.8,9.5 16.8,18.7 7.2,18.7 4.2,9.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'perpendicular-bisector':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="4" y1="15" x2="20" y2="15" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
          <line x1="12" y1="4" x2="12" y2="20" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="5.2" cy="15" r="1.8" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="18.8" cy="15" r="1.8" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'perpendicular':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="3.5" y1="18.5" x2="20.5" y2="18.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="12" y1="4.5" x2="12" y2="18.5" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <path d="M12 14.5h4v4" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      );
    case 'parallel':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <line x1="4.5" y1="17" x2="15.5" y2="6" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <line x1="8.5" y1="20" x2="19.5" y2="9" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
        </svg>
      );
    case 'angle-bisector':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M19 6.5L5 17.5H20" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="5" y1="17.5" x2="19.5" y2="12" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeDasharray="2.5 2" />
        </svg>
      );
    case 'tangent':
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="10.5" cy="13.5" r="6" stroke="currentColor" strokeWidth="1.75" />
          <line x1="6.5" y1="3.5" x2="20.5" y2="17.5" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <circle cx="14.7" cy="9.3" r="2.1" fill="var(--gf-capsule-bg, #1d1f24)" stroke="currentColor" strokeWidth="1.7" />
        </svg>
      );
    default:
      return null;
  }
};
