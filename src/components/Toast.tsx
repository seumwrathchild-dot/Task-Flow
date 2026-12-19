import React from 'react';

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (!toasts.length) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-lg shadow-lg border text-sm transition-all duration-200 ${
            t.type === 'error'
              ? 'bg-[#FDF0ED] border-[#F2D5CE] text-[#B5432E]'
              : t.type === 'success'
              ? 'bg-[#DCEDE2] border-[#C2E0CC] text-[#2F6B49]'
              : 'bg-white border-[#E6E2D9] text-[#1C1A17]'
          }`}
        >
          <span className="font-medium">{t.message}</span>
          <button
            onClick={() => onDismiss(t.id)}
            className="text-xs opacity-60 hover:opacity-100 font-bold ml-2"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
