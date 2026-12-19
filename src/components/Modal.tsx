import React, { useState, useEffect } from 'react';

export interface ModalConfig {
  isOpen: boolean;
  title: string;
  message?: string;
  type?: 'prompt' | 'confirm' | 'alert';
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: (value?: string) => void;
  onCancel?: () => void;
}

export function Modal({ config, onClose }: { config: ModalConfig; onClose: () => void }) {
  const [inputVal, setInputVal] = useState(config.defaultValue || '');

  useEffect(() => {
    setInputVal(config.defaultValue || '');
  }, [config.defaultValue, config.isOpen]);

  if (!config.isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    config.onConfirm(inputVal);
    onClose();
  };

  const handleCancel = () => {
    if (config.onCancel) config.onCancel();
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs transition-opacity"
    >
      <div
        className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-[#E6E2D9] overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 pt-5 pb-3">
          <h3 className="text-lg font-semibold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
            {config.title}
          </h3>
          {config.message && (
            <p className="mt-2 text-sm text-[#4A4740] leading-relaxed">
              {config.message}
            </p>
          )}
        </div>

        <form onSubmit={handleSubmit} className="px-6 pb-6 pt-2">
          {config.type === 'prompt' && (
            <div className="mb-5">
              <textarea
                autoFocus
                rows={3}
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                placeholder={config.placeholder || 'Type here...'}
                className="w-full border border-[#E6E2D9] rounded-lg p-3 text-sm text-[#1C1A17] focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/20 transition-all resize-none"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            {config.type !== 'alert' && (
              <button
                type="button"
                onClick={handleCancel}
                className="px-4 py-2 text-xs font-semibold text-[#4A4740] bg-white border border-[#E6E2D9] rounded-lg hover:bg-[#FAF9F6] active:translate-y-px transition-all"
              >
                {config.cancelText || 'Cancel'}
              </button>
            )}
            <button
              type="submit"
              className={`px-4 py-2 text-xs font-semibold text-white rounded-lg shadow-sm transition-all active:translate-y-px ${
                config.danger
                  ? 'bg-[#B5432E] hover:bg-[#963725]'
                  : 'bg-[#C1622E] hover:bg-[#9C4C22]'
              }`}
            >
              {config.confirmText || (config.type === 'alert' ? 'OK' : 'Confirm')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
