import React from 'react';
import type { IndependentToolMenuProps } from '../types';

export const TextToolMenu: React.FC<IndependentToolMenuProps> = ({
  isActive,
  onToggle,
}) => {
  return (
    <div className="relative flex items-center">
      {/* Imagen 1: Botón Principal de la Herramienta Texto en la Barra Superior */}
      <button
        type="button"
        onClick={onToggle}
        className={`p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
          isActive
            ? 'bg-[var(--gf-accent-soft)] text-[var(--gf-accent)] ring-1 ring-[var(--gf-accent-border)] shadow-sm'
            : 'opacity-85 hover:opacity-100 hover:bg-[var(--gf-surface-hover)]'
        }`}
        title="Herramienta de Texto (T)"
      >
        {/* Icono exacto de Imagen 1: Marco cuadrado redondeado con dos nodos laterales y letra T con serifas */}
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none">
          {/* Marco cuadrado redondeado */}
          <rect
            x="4.5"
            y="4.5"
            width="15"
            height="15"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.9"
          />
          {/* Dos nodos circulares laterales izquierdo y derecho sobre el borde */}
          <circle
            cx="4.5"
            cy="12"
            r="1.9"
            fill="currentColor"
          />
          <circle
            cx="19.5"
            cy="12"
            r="1.9"
            fill="currentColor"
          />
          {/* Letra T central con serifas */}
          <path
            d="M8.5 8.5h7v1.8M8.5 8.5v1.8M12 8.5v7.2M10.2 15.7h3.6"
            stroke="currentColor"
            strokeWidth="1.95"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
};
