"use client";

import { useState } from "react";

interface DishGalleryProps {
  images: string[];
  dishName: string;
  restaurantName: string;
}

function getAngleLabel(idx: number): string {
  if (idx === 0) return "Frente / Principal";
  if (idx === 1) return "Espalda / Reverso";
  return "Detalle";
}

export function DishGallery({ images, dishName, restaurantName }: DishGalleryProps) {
  const [activeIndex, setActiveIndex] = useState(0);

  if (!images || images.length === 0) return null;

  const safeIndex = activeIndex >= 0 && activeIndex < images.length ? activeIndex : 0;
  const activeSrc = images[safeIndex];

  return (
    <div className="space-y-3">
      <div className="w-full h-64 md:h-80 rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 relative">
        <img
          src={activeSrc}
          alt={`${dishName} - ${restaurantName}`}
          className="w-full h-full object-cover"
        />
        {images.length > 1 && (
          <div className="absolute top-3 right-3 px-2.5 py-1 rounded-xl bg-slate-950/80 backdrop-blur border border-slate-700 text-amber-300 text-xs font-bold shadow-lg">
            📷 Galería ({images.length} fotos)
          </div>
        )}
      </div>

      {images.length > 1 && (
        <div className="grid grid-cols-3 gap-2">
          {images.map((imgUrl, idx) => {
            const label = getAngleLabel(idx);
            const isActive = safeIndex === idx;
            return (
              <div key={idx} className="space-y-1">
                <button
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  aria-label={label}
                  aria-pressed={isActive}
                  className={`block w-full h-24 rounded-xl overflow-hidden bg-slate-950 border border-slate-800 relative cursor-pointer transition focus:outline-none ${
                    isActive
                      ? "ring-2 ring-amber-400"
                      : "opacity-70 hover:opacity-100"
                  }`}
                >
                  <img
                    src={imgUrl}
                    alt={`${dishName} - ángulo ${idx + 1}`}
                    className="w-full h-full object-cover"
                  />
                </button>
                <p
                  className={`text-[10px] text-center font-medium ${
                    isActive ? "text-amber-300" : "text-slate-400"
                  }`}
                >
                  {label}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
