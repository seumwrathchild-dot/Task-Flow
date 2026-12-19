import React from 'react';
import { cellParts } from '../lib/exportExcel';
import { GridRowData } from '../types';

interface GridViewProps {
  gridData: GridRowData[];
  colWidths?: Record<string, number>;
}

export function GridView({ gridData, colWidths = {} }: GridViewProps) {
  if (!gridData || !gridData.length) {
    return <div className="p-3 text-xs text-[#7A756C] italic">Empty grid</div>;
  }

  const numCols = Math.max(...gridData.map((r) => (r || []).length), 1);
  const colLetter = (i: number) => String.fromCharCode(65 + (i % 26));

  return (
    <div className="overflow-auto max-h-[300px] border border-[#D8D4CA] rounded-md bg-white shadow-xs">
      <table className="border-collapse table-fixed w-max text-xs">
        <colgroup>
          <col style={{ width: '38px' }} />
          {Array.from({ length: numCols }, (_, c) => {
            const w = colWidths[`grid:${c}`] || 78;
            return <col key={c} style={{ width: `${w}px` }} />;
          })}
        </colgroup>
        <thead>
          <tr className="sticky top-0 z-10 bg-gradient-to-b from-[#F7F5F0] to-[#EFEDE5] font-['IBM_Plex_Mono'] text-[10px] text-[#4A4740] font-semibold h-[25px]">
            <th className="sticky left-0 z-20 border-r border-b border-[#E7E4DB] bg-[#EFEDE5]"></th>
            {Array.from({ length: numCols }, (_, c) => (
              <th
                key={c}
                className="border-r border-b border-[#E7E4DB] px-1 text-center font-medium"
              >
                {colLetter(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {gridData.map((row, r) => (
            <tr key={r}>
              <td className="sticky left-0 z-5 bg-gradient-to-r from-[#F7F5F0] to-[#F2F0E9] border-r border-b border-[#E7E4DB] text-center font-['IBM_Plex_Mono'] text-[10px] text-[#A9A49B] h-[23px] select-none">
                {r + 1}
              </td>
              {Array.from({ length: numCols }, (_, c) => {
                const cell = row ? row[c] : '';
                const p = cellParts(cell);
                if (p.hidden) return null;

                const classes = [
                  'h-[23px] px-2 py-0.5 border-r border-b border-[#E7E4DB] text-[12px] truncate',
                  p.b ? 'font-bold' : '',
                  p.i ? 'italic' : '',
                  p.bd ? 'ring-2 ring-inset ring-[#4A4740]' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <td
                    key={c}
                    colSpan={p.span && p.span > 1 ? p.span : undefined}
                    rowSpan={p.rowSpan && p.rowSpan > 1 ? p.rowSpan : undefined}
                    className={classes}
                    style={{ backgroundColor: p.bg || undefined }}
                    title={p.v}
                  >
                    {p.v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
