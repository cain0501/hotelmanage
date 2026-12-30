// Safe, dependency-free Markdown rendering for assistant messages and tables.
// Model output is always escaped; only http(s) links are converted to anchors and
// raw HTML is never inserted. Kept separate from app.js so it can be unit tested.
(function (global) {
  'use strict';
  const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ESCAPE[char]);
  const safeUrl = value => {
    const raw = String(value ?? '').trim();
    if (!raw || /[\u0000-\u001f]/.test(raw)) return '';
    try {
      const url = new URL(raw);
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      if (url.username || url.password) return '';
      return url.toString();
    } catch { return ''; }
  };
  const emphasize = text => text
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');

  function renderInline(raw) {
    const tokens = [];
    const keep = html => `\u0000${tokens.push(html) - 1}\u0000`;
    let text = String(raw ?? '');
    text = text.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`));
    // Markdown images are intentionally not embedded (no remote pixels/tracking);
    // keep only their alt text.
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt) => escapeHtml(alt || '图片'));
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, url) => {
      const href = safeUrl(url);
      const labelHtml = emphasize(escapeHtml(label));
      return href ? keep(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`) : labelHtml;
    });
    text = text.replace(/https?:\/\/[^\s<>"'\u0000]+/g, match => {
      let trailing = '';
      const suffix = match.match(/[.,;:!?，。；：！？）)】\]]+$/);
      if (suffix) { trailing = suffix[0]; match = match.slice(0, -trailing.length); }
      const href = safeUrl(match);
      return href ? keep(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(match)}</a>`) + escapeHtml(trailing) : escapeHtml(match) + escapeHtml(trailing);
    });
    let html = emphasize(escapeHtml(text));
    return html.replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)] ?? '');
  }

  function splitRow(line) {
    let value = String(line ?? '').trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);
    const cells = [];
    let current = '';
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if (char === '\\' && value[index + 1] === '|') { current += '|'; index += 1; continue; }
      if (char === '|') { cells.push(current.trim()); current = ''; } else current += char;
    }
    cells.push(current.trim());
    return cells;
  }
  const isTableSeparator = line => {
    if (!String(line || '').includes('|')) return false;
    const cells = splitRow(line);
    return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell.trim()));
  };
  const alignments = line => splitRow(line).map(cell => {
    const value = cell.trim();
    if (/^:.*:$/.test(value)) return 'center';
    if (/:$/.test(value)) return 'right';
    return 'left';
  });

  function toolbar(exportAllowed) {
    return `<div class="assistant-table-tools"><button type="button" data-copy-table>复制表格</button>${exportAllowed ? '<button type="button" data-export-table>导出 CSV</button>' : ''}</div>`;
  }
  function tableHtml({ headers = [], rows = [], totalRow = null, aligns = [], label = '表格', exportAllowed = true, className = '' }) {
    const cell = (tag, value, index) => {
      const align = aligns[index] || 'left';
      const missing = value === null || value === undefined || String(value).trim() === '';
      return `<${tag} class="align-${align}"${align === 'right' || align === 'center' ? ' data-numeric="true"' : ''}>${missing ? '<span class="assistant-missing">—</span>' : renderInline(value)}</${tag}>`;
    };
    return `<div class="assistant-table-box"><div class="assistant-table-head"><span>${escapeHtml(label)}</span>${toolbar(exportAllowed)}</div>
      <div class="assistant-table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(label)}，可横向滚动"><table class="assistant-md-table ${escapeHtml(className)}">
      <thead><tr>${headers.map((header, index) => cell('th', header, index)).join('')}</tr></thead>
      <tbody>${rows.map(row => `<tr>${headers.map((_, index) => cell('td', row[index], index)).join('')}</tr>`).join('')}</tbody>
      ${totalRow ? `<tfoot><tr>${headers.map((_, index) => cell('td', totalRow[index], index)).join('')}</tr></tfoot>` : ''}
      </table></div></div>`;
  }

  function renderTable(headerLine, separatorLine, bodyLines) {
    const headers = splitRow(headerLine);
    const aligns = alignments(separatorLine).slice(0, headers.length);
    const rows = bodyLines.map(splitRow).map(cells => headers.map((_, index) => cells[index] ?? ''));
    const exportAllowed = typeof global.canFeature === 'function' ? global.canFeature('orders.view') : true;
    return tableHtml({ headers, rows, aligns, label: '表格', exportAllowed });
  }

  function render(markdown) {
    const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
    const html = [];
    let paragraph = [];
    const flush = () => {
      if (!paragraph.length) return;
      html.push(`<p>${paragraph.map(line => renderInline(line)).join('<br>')}</p>`);
      paragraph = [];
    };
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { flush(); index += 1; continue; }
      if (/^```/.test(line)) {
        flush();
        const code = [];
        index += 1;
        while (index < lines.length && !/^```/.test(lines[index])) code.push(lines[index++]);
        if (index < lines.length) index += 1;
        html.push(`<div class="assistant-code-block"><button type="button" class="assistant-code-copy" data-copy-code>复制代码</button><pre><code>${escapeHtml(code.join('\n'))}</code></pre></div>`);
        continue;
      }
      if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
        flush();
        const headers = splitRow(line), separator = lines[index + 1];
        index += 2;
        const body = [];
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) body.push(lines[index++]);
        const exportAllowed = typeof global.canFeature === 'function' ? global.canFeature('orders.view') : true;
        html.push(tableHtml({ headers, rows: body.map(splitRow).map(cells => headers.map((_, cellIndex) => cells[cellIndex] ?? '')), aligns: alignments(separator).slice(0, headers.length), label: '表格', exportAllowed }));
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        flush();
        const level = Math.min(6, heading[1].length + 2);
        html.push(`<h${level} class="assistant-md-heading">${renderInline(heading[2])}</h${level}>`);
        index += 1;
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        flush();
        const items = [];
        while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*[-*+]\s+/, ''));
        html.push(`<ul>${items.map(item => `<li>${renderInline(item)}</li>`).join('')}</ul>`);
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        flush();
        const items = [];
        while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*\d+[.)]\s+/, ''));
        html.push(`<ol>${items.map(item => `<li>${renderInline(item)}</li>`).join('')}</ol>`);
        continue;
      }
      if (/^>\s?/.test(line)) {
        flush();
        const quoted = [];
        while (index < lines.length && /^>\s?/.test(lines[index])) quoted.push(lines[index++].replace(/^>\s?/, ''));
        html.push(`<blockquote>${quoted.map(item => renderInline(item)).join('<br>')}</blockquote>`);
        continue;
      }
      if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
        flush();
        html.push('<hr class="assistant-md-rule">');
        index += 1;
        continue;
      }
      paragraph.push(line);
      index += 1;
    }
    flush();
    return html.join('');
  }

  // Prevent spreadsheet formula execution when copying/exporting. Numeric-looking
  // cells are preserved unless they begin with a formula trigger.
  function spreadsheetSafe(value) {
    const text = String(value ?? '');
    return /^\s*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  }

  global.AssistantMarkdown = { escapeHtml, safeUrl, renderInline, render, tableHtml, spreadsheetSafe };
})(typeof window !== 'undefined' ? window : globalThis);
