'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Filter, Search, X } from 'lucide-react';

export interface FilterOption {
  value: string;
  label?: string;
  count: number;
}

export interface ActiveFilterItem {
  key: string;
  label: string;
  selected: string[];
  onClear: () => void;
}

export function ActiveFilterBar({
  items,
  filteredCount,
  totalCount,
  onClearAll,
}: {
  items: ActiveFilterItem[];
  filteredCount: number;
  totalCount: number;
  onClearAll: () => void;
}) {
  const active = items.filter((item) => item.selected.length > 0);
  if (active.length === 0) return null;

  return (
    <div className="px-4 py-2.5 bg-slate-950/70 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold text-blue-300 flex items-center space-x-1 mr-1">
          <Filter className="w-3 h-3" />
          <span>
            필터 결과: <strong className="font-mono">{filteredCount}</strong> / {totalCount}
          </span>
        </span>
        {active.map((item) => {
          const preview =
            item.selected.length <= 2
              ? item.selected.join(', ')
              : `${item.selected.slice(0, 2).join(', ')} 외 ${item.selected.length - 2}개`;
          return (
            <span
              key={item.key}
              className="inline-flex items-center space-x-1 bg-blue-950/60 border border-blue-800/70 text-blue-200 px-2 py-0.5 rounded-md text-[11px]"
            >
              <span className="text-blue-400 font-semibold">{item.label}:</span>
              <span className="font-mono truncate max-w-[180px]" title={item.selected.join(', ')}>
                {preview}
              </span>
              <button
                type="button"
                onClick={item.onClear}
                className="text-blue-300 hover:text-white ml-0.5"
                title={`${item.label} 필터 해제`}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onClearAll}
        className="text-[11px] font-semibold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2.5 py-1 rounded-lg transition shrink-0"
      >
        전체 필터 초기화
      </button>
    </div>
  );
}

export function buildFilterOptions(
  values: string[],
  labelMap?: Record<string, string>
): FilterOption[] {
  const counts = new Map<string, number>();
  for (const val of values) {
    counts.set(val, (counts.get(val) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([value, count]) => ({
      value,
      label: labelMap?.[value] || value,
      count,
    }))
    .sort((a, b) => (a.label || a.value).localeCompare(b.label || b.value, 'ko'));
}

interface ColumnFilterHeaderProps {
  label: string;
  options: FilterOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  align?: 'left' | 'right';
}

export default function ColumnFilterHeader({
  label,
  options,
  selected,
  onChange,
  align = 'left',
}: ColumnFilterHeaderProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [draftSelected, setDraftSelected] = useState<Set<string>>(new Set());
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 260,
  });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const isActive = selected.length > 0;

  const openPopover = () => {
    if (isOpen) {
      setIsOpen(false);
      return;
    }

    const allVals = options.map((o) => o.value);
    const validSet = new Set(allVals);
    const validSelected = selected.filter((v) => validSet.has(v));
    setDraftSelected(validSelected.length > 0 ? new Set(validSelected) : new Set(allVals));
    setSearch('');

    if (triggerRef.current && typeof window !== 'undefined') {
      const rect = triggerRef.current.getBoundingClientRect();
      const popWidth = 260;
      const estimatedHeight = 360;
      let left = align === 'right' ? rect.right - popWidth : rect.left;
      left = Math.max(8, Math.min(left, window.innerWidth - popWidth - 8));

      let top = rect.bottom + 6;
      if (top + estimatedHeight > window.innerHeight - 8 && rect.top - estimatedHeight - 6 > 8) {
        top = rect.top - estimatedHeight - 6;
      } else {
        top = Math.min(top, Math.max(8, window.innerHeight - estimatedHeight - 8));
      }

      setPos({ top, left, width: popWidth });
    }
    setIsOpen(true);
  };

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleResize = () => setIsOpen(false);
    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [isOpen]);

  const visibleOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.value.toLowerCase().includes(q) ||
        (o.label && o.label.toLowerCase().includes(q))
    );
  }, [options, search]);

  const allVisibleChecked =
    visibleOptions.length > 0 && visibleOptions.every((o) => draftSelected.has(o.value));

  const toggleAllVisible = () => {
    setDraftSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleChecked) {
        for (const o of visibleOptions) next.delete(o.value);
      } else {
        for (const o of visibleOptions) next.add(o.value);
      }
      return next;
    });
  };

  const toggleOption = (val: string) => {
    setDraftSelected((prev) => {
      const next = new Set(prev);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      return next;
    });
  };

  const handleApply = () => {
    const validSelected = options.map((o) => o.value).filter((v) => draftSelected.has(v));
    if (validSelected.length === 0 || validSelected.length >= options.length) {
      onChange([]);
    } else {
      onChange(validSelected);
    }
    setIsOpen(false);
  };

  const handleClear = () => {
    onChange([]);
    setIsOpen(false);
  };

  const handleOnly = (val: string) => {
    onChange([val]);
    setIsOpen(false);
  };

  return (
    <div
      className={`inline-flex items-center space-x-1.5 ${
        align === 'right' ? 'justify-end' : 'justify-start'
      }`}
    >
      <span>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        onClick={openPopover}
        title={isActive ? `${label} 필터 적용 중 (${selected.length}개 선택)` : `${label} 필터`}
        className={`inline-flex items-center space-x-1 px-1.5 py-0.5 rounded border text-[10px] transition ${
          isActive
            ? 'bg-blue-600/25 text-blue-300 border-blue-500/60 hover:bg-blue-600/35'
            : 'bg-transparent border-transparent text-slate-500 hover:text-slate-200 hover:bg-slate-800 hover:border-slate-700'
        }`}
      >
        <Filter className="w-3 h-3" />
        {isActive && <span className="font-mono font-bold">{selected.length}</span>}
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-[70] bg-slate-900 border border-slate-700 rounded-xl shadow-2xl text-slate-200 text-xs overflow-hidden normal-case tracking-normal font-normal"
          >
            {/* Header */}
            <div className="px-3 py-2 bg-slate-950/90 border-b border-slate-800 flex items-center justify-between">
              <span className="font-bold text-[11px] text-slate-300 truncate">{label} 필터</span>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="text-slate-400 hover:text-white p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Search */}
            <div className="p-2 border-b border-slate-800 bg-slate-950/50">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="값 검색..."
                  autoFocus
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-2.5 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {/* Select All */}
            {options.length > 0 && (
              <div className="px-3 py-1.5 border-b border-slate-800/80 bg-slate-900/90 flex items-center justify-between">
                <button
                  type="button"
                  onClick={toggleAllVisible}
                  className="flex items-center space-x-2 text-[11px] font-semibold text-slate-300 hover:text-white"
                >
                  <span
                    className={`w-3.5 h-3.5 rounded border flex items-center justify-center transition ${
                      allVisibleChecked
                        ? 'bg-blue-600 border-blue-500 text-white'
                        : 'bg-slate-950 border-slate-600'
                    }`}
                  >
                    {allVisibleChecked && <Check className="w-2.5 h-2.5" />}
                  </span>
                  <span>(전체 선택)</span>
                </button>
                <span className="text-[10px] font-mono text-slate-500">{options.length}개 값</span>
              </div>
            )}

            {/* Options list */}
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/40">
              {visibleOptions.length === 0 ? (
                <div className="py-6 text-center text-[11px] text-slate-500">
                  일치하는 항목이 없습니다
                </div>
              ) : (
                visibleOptions.map((opt) => {
                  const checked = draftSelected.has(opt.value);
                  return (
                    <div
                      key={opt.value}
                      className="px-3 py-1.5 flex items-center justify-between hover:bg-slate-800/60 group"
                    >
                      <button
                        type="button"
                        onClick={() => toggleOption(opt.value)}
                        className="flex items-center space-x-2 flex-1 min-w-0 text-left"
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 transition ${
                            checked
                              ? 'bg-blue-600 border-blue-500 text-white'
                              : 'bg-slate-950 border-slate-600'
                          }`}
                        >
                          {checked && <Check className="w-2.5 h-2.5" />}
                        </span>
                        <span
                          className="truncate text-[11px] text-slate-200 font-mono"
                          title={opt.label || opt.value}
                        >
                          {opt.label || opt.value}
                        </span>
                      </button>

                      <div className="flex items-center space-x-1.5 shrink-0 ml-2">
                        <span className="text-[10px] text-slate-500 font-mono">({opt.count})</span>
                        <button
                          type="button"
                          onClick={() => handleOnly(opt.value)}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-[10px] px-1.5 py-0.5 rounded bg-blue-950/80 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-800/60 transition"
                          title="이 항목만 단독 선택"
                        >
                          단독
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="px-3 py-2 bg-slate-950/90 border-t border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleClear}
                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 transition"
              >
                필터 해제
              </button>
              <button
                type="button"
                onClick={handleApply}
                disabled={draftSelected.size === 0}
                className="px-3 py-1 rounded-lg text-[11px] font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 transition"
              >
                적용
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
