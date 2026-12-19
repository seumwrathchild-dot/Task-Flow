import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GridCellData } from '../types';
import { cellParts } from '../lib/exportExcel';

interface GridEditorProps {
  gridId: string;
  initialRows?: any[][];
  onChange: (rows: GridCellData[][]) => void;
  colWidths: Record<string, number>;
  onColWidthChange: (key: string, width: number) => void;
}

const DEFAULT_ROWS = 20;
const DEFAULT_COLS = 20;
const colLetter = (i: number) => String.fromCharCode(65 + i);

export function GridEditor({
  gridId,
  initialRows,
  onChange,
  colWidths,
  onColWidthChange,
}: GridEditorProps) {
  const [data, setData] = useState<GridCellData[][]>(() => {
    const rows: GridCellData[][] = [];
    const rowCount = Math.max(DEFAULT_ROWS, initialRows?.length || 0);
    for (let r = 0; r < rowCount; r++) {
      const row: GridCellData[] = [];
      for (let c = 0; c < DEFAULT_COLS; c++) {
        const raw = initialRows?.[r]?.[c];
        row.push(cellParts(raw));
      }
      rows.push(row);
    }
    return rows;
  });

  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>({ r: 0, c: 0 });
  const [focusCell, setFocusCell] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [selection, setSelection] = useState<{ r1: number; c1: number; r2: number; c2: number }>({
    r1: 0,
    c1: 0,
    r2: 0,
    c2: 0,
  });
  const [extraCells, setExtraCells] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  const notifyChange = useCallback(
    (newRows: GridCellData[][]) => {
      setData(newRows);
      onChange(newRows);
    },
    [onChange]
  );

  useEffect(() => {
    onChange(data);
  }, []);

  const isCellSelected = (r: number, c: number) => {
    const inBox =
      r >= Math.min(selection.r1, selection.r2) &&
      r <= Math.max(selection.r1, selection.r2) &&
      c >= Math.min(selection.c1, selection.c2) &&
      c <= Math.max(selection.c1, selection.c2);
    if (inBox) return true;
    return extraCells.has(`${r}:${c}`);
  };

  const handleCellClick = (e: React.MouseEvent, r: number, c: number) => {
    setFocusCell({ r, c });

    if (e.ctrlKey || e.metaKey) {
      const key = `${r}:${c}`;
      setExtraCells((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      setAnchor({ r, c });
      return;
    }

    if (e.shiftKey && anchor) {
      setSelection({
        r1: anchor.r,
        c1: anchor.c,
        r2: r,
        c2: c,
      });
      setExtraCells(new Set());
    } else {
      setAnchor({ r, c });
      setSelection({ r1: r, c1: c, r2: r, c2: c });
      setExtraCells(new Set());
      setIsDragging(true);
    }
  };

  const handleCellMouseEnter = (r: number, c: number) => {
    if (isDragging && anchor) {
      setSelection({
        r1: anchor.r,
        c1: anchor.c,
        r2: r,
        c2: c,
      });
      setFocusCell({ r, c });
    }
  };

  useEffect(() => {
    const handleMouseUp = () => setIsDragging(false);
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, []);

  const selectRow = (r: number) => {
    setAnchor({ r, c: 0 });
    setFocusCell({ r, c: 0 });
    setSelection({ r1: r, c1: 0, r2: r, c2: DEFAULT_COLS - 1 });
    setExtraCells(new Set());
  };

  const selectColumn = (c: number) => {
    setAnchor({ r: 0, c });
    setFocusCell({ r: 0, c });
    setSelection({ r1: 0, c1: c, r2: data.length - 1, c2: c });
    setExtraCells(new Set());
  };

  const selectAll = () => {
    setAnchor({ r: 0, c: 0 });
    setFocusCell({ r: 0, c: 0 });
    setSelection({ r1: 0, c1: 0, r2: data.length - 1, c2: DEFAULT_COLS - 1 });
    setExtraCells(new Set());
  };

  const updateSelectedCells = (fn: (cell: GridCellData) => GridCellData) => {
    const minR = Math.min(selection.r1, selection.r2);
    const maxR = Math.max(selection.r1, selection.r2);
    const minC = Math.min(selection.c1, selection.c2);
    const maxC = Math.max(selection.c1, selection.c2);

    const next = data.map((row, r) =>
      row.map((cell, c) => {
        const inBox = r >= minR && r <= maxR && c >= minC && c <= maxC;
        if (inBox || extraCells.has(`${r}:${c}`)) {
          return fn({ ...cell });
        }
        return cell;
      })
    );
    notifyChange(next);
  };

  const setFill = (color: string | null) => {
    updateSelectedCells((cell) => ({
      ...cell,
      bg: color || '',
    }));
  };

  const toggleStyle = (prop: 'b' | 'i' | 'bd') => {
    const minR = Math.min(selection.r1, selection.r2);
    const minC = Math.min(selection.c1, selection.c2);
    const currentVal = !!data[minR]?.[minC]?.[prop];
    updateSelectedCells((cell) => ({
      ...cell,
      [prop]: !currentVal,
    }));
  };

  const clearSelection = () => {
    updateSelectedCells((cell) => ({
      ...cell,
      v: '',
      bg: '',
      b: false,
      i: false,
      bd: false,
      span: 1,
      rowSpan: 1,
      hidden: false,
    }));
  };

  const mergeSelected = () => {
    const minR = Math.min(selection.r1, selection.r2);
    const maxR = Math.max(selection.r1, selection.r2);
    const minC = Math.min(selection.c1, selection.c2);
    const maxC = Math.max(selection.c1, selection.c2);

    if (minR === maxR && minC === maxC) return;

    const span = maxC - minC + 1;
    const rowSpan = maxR - minR + 1;

    let combinedText: string[] = [];
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const val = data[r]?.[c]?.v?.trim();
        if (val) combinedText.push(val);
      }
    }

    const next = data.map((row, r) =>
      row.map((cell, c) => {
        if (r === minR && c === minC) {
          return {
            ...cell,
            v: combinedText.join(' '),
            span,
            rowSpan,
            hidden: false,
          };
        }
        if (r >= minR && r <= maxR && c >= minC && c <= maxC) {
          return {
            ...cell,
            v: '',
            hidden: true,
          };
        }
        return cell;
      })
    );
    notifyChange(next);
  };

  const addRows = (count: number = 10) => {
    const next = [...data];
    for (let i = 0; i < count; i++) {
      const row: GridCellData[] = [];
      for (let c = 0; c < DEFAULT_COLS; c++) {
        row.push({ v: '', span: 1, rowSpan: 1, hidden: false });
      }
      next.push(row);
    }
    notifyChange(next);
  };

  const insertRowAbove = () => {
    const targetR = Math.min(selection.r1, selection.r2);
    const newRow = Array.from({ length: DEFAULT_COLS }, () => ({
      v: '',
      span: 1,
      rowSpan: 1,
      hidden: false,
    }));
    const next = [...data];
    next.splice(targetR, 0, newRow);
    notifyChange(next);
  };

  const insertColLeft = () => {
    const targetC = Math.min(selection.c1, selection.c2);
    const next = data.map((row) => {
      const copy = [...row];
      copy.splice(targetC, 0, { v: '', span: 1, rowSpan: 1, hidden: false });
      return copy.slice(0, DEFAULT_COLS);
    });
    notifyChange(next);
  };

  const deleteSelectedRows = () => {
    const minR = Math.min(selection.r1, selection.r2);
    const maxR = Math.max(selection.r1, selection.r2);
    const count = maxR - minR + 1;
    let next = [...data];
    next.splice(minR, count);
    while (next.length < DEFAULT_ROWS) {
      next.push(
        Array.from({ length: DEFAULT_COLS }, () => ({
          v: '',
          span: 1,
          rowSpan: 1,
          hidden: false,
        }))
      );
    }
    notifyChange(next);
    setSelection({ r1: Math.min(minR, next.length - 1), c1: 0, r2: Math.min(minR, next.length - 1), c2: 0 });
  };

  const deleteSelectedCols = () => {
    const minC = Math.min(selection.c1, selection.c2);
    const maxC = Math.max(selection.c1, selection.c2);
    const count = maxC - minC + 1;
    const next = data.map((row) => {
      const copy = [...row];
      copy.splice(minC, count);
      while (copy.length < DEFAULT_COLS) {
        copy.push({ v: '', span: 1, rowSpan: 1, hidden: false });
      }
      return copy;
    });
    notifyChange(next);
  };

  const handleCellBlur = (r: number, c: number, value: string) => {
    if (data[r]?.[c]?.v === value) return;
    const next = data.map((row, ri) =>
      row.map((cell, ci) => {
        if (ri === r && ci === c) {
          return { ...cell, v: value };
        }
        return cell;
      })
    );
    notifyChange(next);
  };

  const parseClipboardHtml = (html: string): string[][] | null => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return null;
    const out: string[][] = [];
    table.querySelectorAll('tr').forEach((tr) => {
      const row: string[] = [];
      tr.querySelectorAll('td,th').forEach((td) => {
        const text = td.textContent || '';
        row.push(text.replace(/\u00a0/g, ' ').trim());
        const span = parseInt(td.getAttribute('colspan') || '1', 10);
        for (let k = 1; k < span; k++) row.push('');
      });
      if (row.length) out.push(row);
    });
    return out.length ? out : null;
  };

  const parseTsv = (text: string): string[][] => {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized[i];
      if (inQuotes) {
        if (ch === '"') {
          if (normalized[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else if (ch === '"' && cell === '') {
        inQuotes = true;
      } else if (ch === '\t') {
        row.push(cell);
        cell = '';
      } else if (ch === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
    if (cell !== '' || row.length) {
      row.push(cell);
      rows.push(row);
    }
    while (rows.length && rows[rows.length - 1].every((c) => c === '')) {
      rows.pop();
    }
    return rows;
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const html = e.clipboardData.getData('text/html');
    const plain = e.clipboardData.getData('text/plain');
    const parsed = (html && parseClipboardHtml(html)) || parseTsv(plain);

    if (!parsed || !parsed.length) return;
    e.preventDefault();

    const startR = Math.min(selection.r1, selection.r2);
    const startC = Math.min(selection.c1, selection.c2);

    const neededRows = startR + parsed.length;
    let next = [...data];
    while (next.length < neededRows) {
      next.push(
        Array.from({ length: DEFAULT_COLS }, () => ({
          v: '',
          span: 1,
          rowSpan: 1,
          hidden: false,
        }))
      );
    }

    next = next.map((row, r) => {
      if (r < startR || r >= startR + parsed.length) return row;
      const parsedRow = parsed[r - startR];
      return row.map((cell, c) => {
        if (c < startC || c >= startC + parsedRow.length || c >= DEFAULT_COLS) return cell;
        const val = parsedRow[c - startC];
        return { ...cell, v: val };
      });
    });

    notifyChange(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Delete' || (e.key === 'Backspace' && (selection.r1 !== selection.r2 || selection.c1 !== selection.c2))) {
      const active = document.activeElement;
      if (active && active.getAttribute('contenteditable') === 'true') {
        // user is typing inside cell, let browser handle backspace
        return;
      }
      e.preventDefault();
      clearSelection();
    }
  };

  const startColResize = (e: React.MouseEvent, c: number) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.pageX;
    const initialWidth = colWidths[`grid:${c}`] || 78;

    const onMouseMove = (ev: MouseEvent) => {
      const newWidth = Math.max(40, initialWidth + (ev.pageX - startX));
      onColWidthChange(`grid:${c}`, newWidth);
    };

    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const refName = `${colLetter(focusCell.c)}${focusCell.r + 1}`;

  return (
    <div
      ref={containerRef}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      className="border border-[#D8D4CA] rounded-lg overflow-hidden bg-white mb-3 shadow-xs focus:outline-none"
    >
      {/* Toolbar */}
      <div className="flex items-center gap-1.5 p-2 bg-gradient-to-b from-[#FAF9F5] to-[#F2F0E9] border-b border-[#D8D4CA] flex-wrap select-none text-xs">
        {/* Swatches */}
        <div className="flex items-center gap-1 pr-2 border-r border-[#D8D4CA]">
          <button
            type="button"
            title="No fill"
            onClick={() => setFill(null)}
            className="w-4 h-4 rounded border border-[#C9C4B8] bg-white hover:scale-115 transition-transform"
          />
          <button
            type="button"
            title="Yellow"
            onClick={() => setFill('#F5E9D3')}
            className="w-4 h-4 rounded border border-[#C9C4B8] bg-[#F5E9D3] hover:scale-115 transition-transform"
          />
          <button
            type="button"
            title="Green"
            onClick={() => setFill('#DFEEE4')}
            className="w-4 h-4 rounded border border-[#C9C4B8] bg-[#DFEEE4] hover:scale-115 transition-transform"
          />
          <button
            type="button"
            title="Orange"
            onClick={() => setFill('#F0E2D3')}
            className="w-4 h-4 rounded border border-[#C9C4B8] bg-[#F0E2D3] hover:scale-115 transition-transform"
          />
          <button
            type="button"
            title="Blue"
            onClick={() => setFill('#D9E3F0')}
            className="w-4 h-4 rounded border border-[#C9C4B8] bg-[#D9E3F0] hover:scale-115 transition-transform"
          />
          <button
            type="button"
            title="Pink"
            onClick={() => setFill('#F0D9E2')}
            className="w-4 h-4 rounded border border-[#C9C4B8] bg-[#F0D9E2] hover:scale-115 transition-transform"
          />
        </div>

        {/* Formatting Actions */}
        <button
          type="button"
          onClick={mergeSelected}
          className="h-6 px-2.5 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          Merge
        </button>
        <button
          type="button"
          onClick={() => toggleStyle('bd')}
          className="h-6 px-2.5 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          Borders
        </button>
        <button
          type="button"
          onClick={() => toggleStyle('b')}
          className="h-6 px-2.5 rounded border border-[#D3CEC3] bg-white text-[11px] font-bold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          B
        </button>
        <button
          type="button"
          onClick={() => toggleStyle('i')}
          className="h-6 px-2.5 rounded border border-[#D3CEC3] bg-white text-[11px] italic font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          I
        </button>

        <span className="w-px h-4 bg-[#D3CEC3] mx-1" />

        <button
          type="button"
          onClick={insertRowAbove}
          title="Insert row above"
          className="h-6 px-2 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          + Row
        </button>
        <button
          type="button"
          onClick={insertColLeft}
          title="Insert column left"
          className="h-6 px-2 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          + Col
        </button>
        <button
          type="button"
          onClick={deleteSelectedRows}
          title="Delete selected row(s)"
          className="h-6 px-2 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          − Row
        </button>
        <button
          type="button"
          onClick={deleteSelectedCols}
          title="Delete selected column(s)"
          className="h-6 px-2 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          − Col
        </button>
        <button
          type="button"
          onClick={clearSelection}
          className="h-6 px-2 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          Clear
        </button>
        <button
          type="button"
          onClick={() => addRows(10)}
          className="h-6 px-2 rounded border border-[#D3CEC3] bg-white text-[11px] font-semibold text-[#4A4740] hover:bg-[#F7F5F0]"
        >
          +10 Rows
        </button>

        <div className="grow" />

        <div className="font-['IBM_Plex_Mono'] text-[11px] text-[#7A756C] px-2 py-0.5 rounded bg-white border border-[#D8D4CA]">
          {refName}
        </div>
      </div>

      {/* Grid Container */}
      <div
        className="overflow-auto max-h-[380px] relative select-none"
        onPaste={handlePaste}
      >
        <table className="border-collapse table-fixed w-max text-xs">
          <colgroup>
            <col style={{ width: '38px' }} />
            {Array.from({ length: DEFAULT_COLS }, (_, c) => {
              const w = colWidths[`grid:${c}`] || 78;
              return <col key={c} style={{ width: `${w}px` }} />;
            })}
          </colgroup>
          <thead>
            <tr className="sticky top-0 z-10 bg-gradient-to-b from-[#F7F5F0] to-[#EFEDE5] font-['IBM_Plex_Mono'] text-[10px] text-[#4A4740] font-semibold h-[25px]">
              <th
                onClick={selectAll}
                title="Select all"
                className="sticky left-0 z-20 border-r border-b border-[#E7E4DB] bg-[#EFEDE5] cursor-pointer hover:bg-[#E3DFD5]"
              />
              {Array.from({ length: DEFAULT_COLS }, (_, c) => {
                const isColSel =
                  c >= Math.min(selection.c1, selection.c2) &&
                  c <= Math.max(selection.c1, selection.c2);
                return (
                  <th
                    key={c}
                    onClick={() => selectColumn(c)}
                    className={`border-r border-b border-[#E7E4DB] relative px-1 text-center font-medium cursor-pointer transition-colors ${
                      isColSel ? 'bg-[#C1622E]/20 text-[#9C4C22]' : 'hover:bg-[#EBE7DD]'
                    }`}
                  >
                    {colLetter(c)}
                    <span
                      onMouseDown={(e) => startColResize(e, c)}
                      className="absolute right-0 top-0 w-1.5 h-full cursor-col-resize hover:bg-[#C1622E]/50"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {data.map((row, r) => {
              const isRowSel =
                r >= Math.min(selection.r1, selection.r2) &&
                r <= Math.max(selection.r1, selection.r2);

              return (
                <tr key={r}>
                  <td
                    onClick={() => selectRow(r)}
                    className={`sticky left-0 z-5 border-r border-b border-[#E7E4DB] text-center font-['IBM_Plex_Mono'] text-[10px] h-[23px] cursor-pointer transition-colors select-none ${
                      isRowSel
                        ? 'bg-[#C1622E]/25 text-[#9C4C22] font-bold'
                        : 'bg-gradient-to-r from-[#F7F5F0] to-[#F2F0E9] text-[#A9A49B] hover:bg-[#EBE7DD]'
                    }`}
                  >
                    {r + 1}
                  </td>

                  {row.map((cell, c) => {
                    if (cell.hidden) return null;
                    const selected = isCellSelected(r, c);
                    const isAnchor = anchor?.r === r && anchor?.c === c;

                    return (
                      <td
                        key={c}
                        colSpan={cell.span && cell.span > 1 ? cell.span : undefined}
                        rowSpan={cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined}
                        contentEditable
                        suppressContentEditableWarning
                        onMouseDown={(e) => handleCellClick(e, r, c)}
                        onMouseEnter={() => handleCellMouseEnter(r, c)}
                        onBlur={(e) => handleCellBlur(r, c, e.currentTarget.textContent || '')}
                        style={{ backgroundColor: cell.bg || undefined }}
                        className={`h-[23px] px-1.5 py-0.5 border-r border-b border-[#E7E4DB] text-[12px] outline-none truncate transition-colors ${
                          cell.b ? 'font-bold' : ''
                        } ${cell.i ? 'italic' : ''} ${
                          cell.bd ? 'ring-2 ring-inset ring-[#4A4740]' : ''
                        } ${
                          selected
                            ? 'bg-[#C1622E]/15! text-[#1C1A17]'
                            : 'hover:bg-[#FDFCFA]'
                        } ${isAnchor ? 'ring-2 ring-inset ring-[#C1622E]' : ''}`}
                      >
                        {cell.v}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="p-2 text-[11px] text-[#7A756C] bg-[#FBFAF7] border-t border-[#E7E4DB] flex items-center justify-between">
        <span>Paste (Ctrl+V) an Excel table &middot; Drag or Shift-click to select range &middot; Click header to select row/col &middot; Delete clears</span>
      </div>
    </div>
  );
}
