import html2canvas from 'html2canvas';
import { TaskUpdateItem, TaskItem } from '../types';
import { cellParts } from './exportExcel';

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.download = filename;
  a.href = dataUrl;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function usedRange(rows: any[][]) {
  let maxR = -1;
  let maxC = -1;
  (rows || []).forEach((row, r) => {
    (row || []).forEach((cell, c) => {
      const v = cell && typeof cell === 'object' ? cell.v : cell;
      if (v && String(v).trim()) {
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      }
    });
  });
  return { maxR, maxC };
}

function escapeHtml(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[c] || c;
  });
}

export function cleanGridHtml(rows: any[][]): string | null {
  const { maxR, maxC } = usedRange(rows);
  if (maxR < 0) return null;

  let html = `<div style="font-family:'IBM Plex Sans',sans-serif;padding:16px;background:#ffffff;display:inline-block;">
    <table style="border-collapse:collapse;table-layout:auto;background:#ffffff;">`;

  for (let r = 0; r <= maxR; r++) {
    html += '<tr>';
    for (let c = 0; c <= maxC; c++) {
      const p = cellParts(rows[r] ? rows[r][c] : '');
      if (p.hidden) continue;
      const span = p.span && p.span > 1 ? ` colspan="${Math.min(p.span, maxC - c + 1)}"` : '';
      const border = p.bd ? '2px solid #4A4740' : '1px solid #D8D4CA';
      const styles = [
        `border:${border}`,
        'padding:7px 12px',
        'font-size:13px',
        'color:#1C1A17',
        'vertical-align:top',
        'white-space:pre-wrap',
        'max-width:380px',
        p.bg ? `background:${p.bg}` : 'background:#ffffff',
        p.b ? 'font-weight:700' : 'font-weight:400',
        p.i ? 'font-style:italic' : 'font-style:normal',
      ].join(';');

      html += `<td${span} style="${styles}">${escapeHtml(p.v)}</td>`;
    }
    html += '</tr>';
  }
  html += '</table></div>';
  return html;
}

export async function renderHtmlToPng(html: string, filename: string) {
  const holder = document.createElement('div');
  holder.style.position = 'fixed';
  holder.style.left = '-99999px';
  holder.style.top = '0';
  holder.style.background = '#ffffff';
  holder.style.zIndex = '-1000';
  holder.innerHTML = html;
  document.body.appendChild(holder);

  try {
    const canvas = await html2canvas(holder, {
      backgroundColor: '#FFFFFF',
      scale: 2,
      logging: false,
      useCORS: true,
    });
    downloadDataUrl(canvas.toDataURL('image/png'), filename);
  } finally {
    holder.remove();
  }
}

export async function exportElementPng(elementId: string, filename: string) {
  const el = document.getElementById(elementId);
  if (!el) throw new Error('Target element not found.');

  const canvas = await html2canvas(el, {
    backgroundColor: '#FFFFFF',
    scale: 2,
    logging: false,
    useCORS: true,
  });
  downloadDataUrl(canvas.toDataURL('image/png'), filename);
}

export async function exportTaskPng(task: TaskItem, updates: TaskUpdateItem[], filename: string) {
  const gridUpdate = (updates || []).find((u) => u.kind === 'grid' && u.grid_data?.length);
  if (gridUpdate && gridUpdate.grid_data) {
    const html = cleanGridHtml(gridUpdate.grid_data as any[][]);
    if (html) {
      await renderHtmlToPng(html, filename);
      return;
    }
  }

  if (!updates || !updates.length) {
    throw new Error('No updates to export for this task.');
  }

  let html = `
    <div style="font-family:'IBM Plex Sans',sans-serif;padding:20px;background:#ffffff;display:inline-block;min-width:400px;max-width:700px;">
      <div style="margin-bottom:12px;border-bottom:2px solid #C1622E;padding-bottom:8px;">
        <h2 style="margin:0;font-size:18px;color:#1C1A17;font-family:'Space Grotesk',sans-serif;">${escapeHtml(task.name)}</h2>
        <div style="font-size:12px;color:#7A756C;margin-top:2px;">${task.code} &middot; Due: ${task.deadline || 'No deadline'} &middot; Status: ${task.status.toUpperCase()}</div>
      </div>
      <table style="border-collapse:collapse;width:100%;font-size:13px;">
        <thead>
          <tr>
            <th style="border:1px solid #D8D4CA;padding:8px 12px;background:#F5F3ED;text-align:left;color:#4A4740;width:120px;">Date</th>
            <th style="border:1px solid #D8D4CA;padding:8px 12px;background:#F5F3ED;text-align:left;color:#4A4740;">Update</th>
          </tr>
        </thead>
        <tbody>
  `;

  updates.forEach((u) => {
    html += `
      <tr>
        <td style="border:1px solid #E6E2D9;padding:8px 12px;white-space:nowrap;vertical-align:top;color:#7A756C;">${u.entry_date}</td>
        <td style="border:1px solid #E6E2D9;padding:8px 12px;vertical-align:top;color:#1C1A17;line-height:1.5;">${escapeHtml(u.note)}</td>
      </tr>
    `;
  });

  html += `</tbody></table></div>`;
  await renderHtmlToPng(html, filename);
}
