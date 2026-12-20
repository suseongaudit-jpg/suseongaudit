import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

interface ReportFilterDropdownProps {
  value: string;
  reports: string[];
  onChange: (value: string) => void;
}

export const ReportFilterDropdown: React.FC<ReportFilterDropdownProps> = ({
  value,
  reports,
  onChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();

  const options = useMemo(
    () => [
      { value: '전체', label: '감사 사례별 (전체)' },
      ...reports.map((reportName) => ({ value: reportName, label: reportName })),
    ],
    [reports]
  );

  const selectedIndex = useMemo(() => {
    const idx = options.findIndex((opt) => opt.value === value);
    return idx >= 0 ? idx : 0;
  }, [options, value]);

  const selectedLabel = options[selectedIndex]?.label || '감사 사례별 (전체)';

  useEffect(() => {
    if (!isOpen) return;

    setActiveIndex(selectedIndex);

    const handleOutsideClick = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        buttonRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    document.addEventListener('keydown', handleGlobalKey);

    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
      document.removeEventListener('keydown', handleGlobalKey);
    };
  }, [isOpen, selectedIndex]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.children[activeIndex] as HTMLElement | undefined;
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [isOpen, activeIndex]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setIsOpen(false);
    buttonRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(options.length - 1, prev + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const target = options[activeIndex];
      if (target) {
        handleSelect(target.value);
      }
    } else if (e.key === 'Tab') {
      setIsOpen(false);
    }
  };

  return (
    <div ref={containerRef} className="relative inline-block max-w-[260px] sm:max-w-[320px]">
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-label="감사 사례별 필터"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        onClick={() => setIsOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`inline-flex items-center justify-between gap-2 px-3 py-1.5 text-xs font-medium bg-slate-50 border rounded-lg text-slate-800 hover:bg-slate-100/80 focus:outline-none max-w-full cursor-pointer transition-colors ${
          isOpen ? 'border-blue-900 bg-white' : 'border-slate-200 focus:border-blue-900'
        }`}
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-blue-900' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <ul
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="감사 사례별 목록"
          className="absolute left-0 top-full mt-1.5 z-20 min-w-full w-max max-w-[min(92vw,420px)] max-h-[384px] bg-white border border-slate-200 rounded-lg shadow-lg overflow-y-auto focus:outline-none"
        >
          {options.map((option, idx) => {
            const isSelected = option.value === value;
            const isActive = idx === activeIndex;
            return (
              <li
                key={option.value}
                role="option"
                aria-selected={isSelected}
                title={option.label}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => handleSelect(option.value)}
                className={`h-8 px-3 flex items-center justify-between gap-2.5 text-xs cursor-pointer select-none transition-colors ${
                  isSelected
                    ? 'bg-blue-50 text-blue-900 font-semibold'
                    : isActive
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="truncate">{option.label}</span>
                {isSelected && <Check className="w-3.5 h-3.5 text-blue-900 shrink-0" aria-hidden="true" />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
