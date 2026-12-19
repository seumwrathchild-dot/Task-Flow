import ExcelJS from 'exceljs';
import { TaskItem, TaskUpdateItem, GridCellData } from '../types';

export function cellParts(cell: any): GridCellData {
  if (cell && typeof cell === 'object') {
    return {
      v: String(cell.v ?? ''),
      bg: cell.bg || '',
      b: !!cell.b,
      i: !!cell.i,
      bd: !!cell.bd,
      span: cell.span || 1,
      rowSpan: cell.rowSpan || 1,
      hidden: !!cell.hidden,
    };
  }
  return {
    v: String(cell ?? ''),
    bg: '',
    b: false,
    i: false,
    bd: false,
    span: 1,
    rowSpan: 1,
    hidden: false,
  };
}

export function rgbToArgb(css: string): string | null {
  if (!css) return null;
  const trimmed = css.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return (
        'FF' +
        hex
          .split('')
          .map((x) => x + x)
          .join('')
          .toUpperCase()
      );
    }
    if (hex.length === 6) {
      return ('FF' + hex).toUpperCase();
    }
  }
  const m = trimmed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return null;
  return (
    'FF' +
    [m[1], m[2], m[3]]
      .map((n) => (+n).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function safeSheetName(base: string, used: Set<string>): string {
  const clean = String(base).replace(/[\\/?*[\]:]/g, '-').slice(0, 28) || 'Grid';
  let name = clean;
  let counter = 2;
  while (used.has(name)) {
    name = `${clean.slice(0, 24)} ${counter}`;
    counter++;
  }
  used.add(name);
  return name;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function writeGridSheet(ws: ExcelJS.Worksheet, rows: any[][]) {
  if (!rows || !rows.length) return;
  const maxCols = Math.max(...rows.map((r) => (r || []).length), 1);
  ws.columns = Array.from({ length: maxCols }, () => ({ width: 18 }));

  rows.forEach((row, ri) => {
    const xr = ws.getRow(ri + 1);
    (row || []).forEach((cell, ci) => {
      const p = cellParts(cell);
      if (p.hidden) return;
      const xc = xr.getCell(ci + 1);
      xc.value = p.v;
      xc.font = { size: 10.5, bold: p.b, italic: p.i };
      xc.alignment = { vertical: 'top', wrapText: true };
      if (p.bg) {
        const hex = rgbToArgb(p.bg);
        if (hex) {
          xc.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: hex },
          };
        }
      }
      const bs = p.bd ? 'medium' : 'hair';
      const bc = p.bd ? 'FF4A4740' : 'FFE7E4DB';
      xc.border = {
        top: { style: bs as ExcelJS.BorderStyle, color: { argb: bc } },
        bottom: { style: bs as ExcelJS.BorderStyle, color: { argb: bc } },
        left: { style: bs as ExcelJS.BorderStyle, color: { argb: bc } },
        right: { style: bs as ExcelJS.BorderStyle, color: { argb: bc } },
      };
      if (p.span && p.span > 1) {
        try {
          ws.mergeCells(ri + 1, ci + 1, ri + 1, ci + p.span);
        } catch {
          // ignore already merged errors
        }
      }
    });
  });
}

function styleSheet(ws: ExcelJS.Worksheet, headers: string[], widths: number[]) {
  ws.columns = headers.map((h, i) => ({ header: h, key: 'c' + i, width: widths[i] }));
  const hdr = ws.getRow(1);
  hdr.height = 24;
  hdr.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D45' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD8D4CA' } },
      bottom: { style: 'thin', color: { argb: 'FFD8D4CA' } },
      left: { style: 'thin', color: { argb: 'FFD8D4CA' } },
      right: { style: 'thin', color: { argb: 'FFD8D4CA' } },
    };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
}

function styleBody(ws: ExcelJS.Worksheet, headers: string[]) {
  const statusIdx = headers.indexOf('Status') + 1;
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    row.alignment = { vertical: 'top', wrapText: true };
    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'hair', color: { argb: 'FFE7E4DB' } },
        bottom: { style: 'hair', color: { argb: 'FFE7E4DB' } },
        left: { style: 'hair', color: { argb: 'FFE7E4DB' } },
        right: { style: 'hair', color: { argb: 'FFE7E4DB' } },
      };
      cell.font = { size: 10.5 };
    });
    if (r % 2 === 1) {
      row.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAF9F6' } };
      });
    }
    if (statusIdx > 0) {
      const statusCell = row.getCell(statusIdx);
      const val = String(statusCell.value || '').toLowerCase();
      if (val.includes('completed')) {
        statusCell.font = { size: 10.5, bold: true, color: { argb: 'FF3D7A56' } };
      } else if (val.includes('progress')) {
        statusCell.font = { size: 10.5, bold: true, color: { argb: 'FF9C6B1F' } };
      } else if (val.includes('open')) {
        statusCell.font = { size: 10.5, bold: true, color: { argb: 'FF726E66' } };
      }
    }
  }
}

export async function exportWorkbook(
  tasks: TaskItem[],
  updatesByTask: Record<string, TaskUpdateItem[]>,
  filename: string
) {
  const SUMMARY_H = ['Name', 'Task ID', 'Assigned Person', 'Assign Date', 'Deadline', 'Last Update', 'Status'];
  const DETAILS_H = ['Name', 'Task ID', 'Assigned Person', 'Assign Date', 'Deadline', 'Last Update', 'Status', 'Date', 'Post'];

  const wb = new ExcelJS.Workbook();
  wb.creator = 'TaskFlow';
  wb.created = new Date();

  const wsS = wb.addWorksheet('Summary');
  const wsD = wb.addWorksheet('Details');
  styleSheet(wsS, SUMMARY_H, [34, 12, 22, 13, 14, 52, 13]);
  styleSheet(wsD, DETAILS_H, [34, 12, 22, 13, 14, 40, 13, 12, 60]);

  const usedNames = new Set(['Summary', 'Details']);
  const gridSheets: { name: string; rows: any[][] }[] = [];

  tasks.forEach((t) => {
    const ups = updatesByTask[t.id] || [];
    const last = ups[0];
    const lastTxt = last ? (last.kind === 'grid' ? '(see grid sheet)' : last.note) : '';
    const assignee = t.assignee?.name || 'Unassigned';
    const assignDate = t.created_at ? t.created_at.slice(0, 10) : '';
    const deadline = t.deadline || '';
    const status = t.status.replace('_', ' ').toUpperCase();

    wsS.addRow([t.name, t.code, assignee, assignDate, deadline, lastTxt, status]);

    if (!ups.length) {
      wsD.addRow([t.name, t.code, assignee, assignDate, deadline, lastTxt, status, '', '']);
    } else {
      ups.forEach((u) => {
        let post = u.note;
        if (u.kind === 'grid' && u.grid_data && u.grid_data.length) {
          const sheetName = safeSheetName(`${t.code} ${u.entry_date}`, usedNames);
          gridSheets.push({ name: sheetName, rows: u.grid_data as any[][] });
          post = `Grid update — see sheet "${sheetName}"`;
        }
        wsD.addRow([t.name, t.code, assignee, assignDate, deadline, lastTxt, status, u.entry_date, post]);
      });
    }
  });

  styleBody(wsS, SUMMARY_H);
  styleBody(wsD, DETAILS_H);

  gridSheets.forEach((g) => writeGridSheet(wb.addWorksheet(g.name), g.rows));

  const buf = await wb.xlsx.writeBuffer();
  saveBlob(
    new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename
  );
}

export async function exportSingleGridExcel(update: TaskUpdateItem, filename: string) {
  if (!update.grid_data || !update.grid_data.length) {
    throw new Error('Grid has no data to export.');
  }
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TaskFlow';
  wb.created = new Date();
  writeGridSheet(wb.addWorksheet('Grid'), update.grid_data as any[][]);
  const buf = await wb.xlsx.writeBuffer();
  saveBlob(
    new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename
  );
}
