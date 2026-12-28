// Spotlight: pure-JS Markdown parser to blocks and Pango markup
// SPDX-License-Identifier: GPL-3.0-or-later

export function escapePango(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function transformInlineSegment(segment) {
    let out = escapePango(segment);
    // Links: [label](url) -> underlined label (Pango in St does not reliably open links)
    out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '<u>$1</u>');
    // Bold: **text** or __text__
    out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>');
    out = out.replace(/(?<!\w)__([^_\n]+?)__(?!\w)/g, '<b>$1</b>');
    // Strikethrough: ~~text~~
    out = out.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>');
    // Italic: *text* (avoid matching inside words or empty spaces)
    out = out.replace(/(?<![*\w])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?![*\w])/g, '<i>$1</i>');
    return out;
}

export function inlineMarkdownToPango(text) {
    const input = String(text ?? '');
    if (!input)
        return '';

    const parts = input.split(/(`[^`\n]+`)/g);
    let result = '';
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!part)
            continue;
        if (part.length >= 2 && part.startsWith('`') && part.endsWith('`'))
            result += `<tt><span alpha="90%">${escapePango(part.slice(1, -1))}</span></tt>`;
        else
            result += transformInlineSegment(part);
    }
    return result;
}

function isTableSeparator(line) {
    return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
}

function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|'))
        trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|'))
        trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map(cell => cell.trim());
}

function isBlockStart(lines, index) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed)
        return true;
    if (/^```/.test(trimmed))
        return true;
    if (/^#{1,6}\s+/.test(trimmed))
        return true;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed))
        return true;
    if (/^>\s?/.test(line))
        return true;
    if (/^[-*+]\s+/.test(trimmed))
        return true;
    if (/^\d+\.\s+/.test(trimmed))
        return true;
    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1]))
        return true;
    return false;
}

export function parseMarkdownBlocks(markdown) {
    const text = String(markdown ?? '').replace(/\r\n/g, '\n');
    if (!text.trim())
        return [];

    const lines = text.split('\n');
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
            i++;
            continue;
        }

        // Fenced code block (gracefully handles unclosed fences while streaming)
        const fenceMatch = trimmed.match(/^```([\w.+-]*)/);
        if (fenceMatch) {
            const lang = fenceMatch[1] || '';
            const codeLines = [];
            i++;
            while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length)
                i++;
            blocks.push({
                type: 'code',
                lang,
                code: codeLines.join('\n'),
            });
            continue;
        }

        // Heading
        const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
        if (headingMatch) {
            blocks.push({
                type: 'heading',
                level: headingMatch[1].length,
                text: headingMatch[2].trim(),
            });
            i++;
            continue;
        }

        // Horizontal rule
        if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
            blocks.push({type: 'hr'});
            i++;
            continue;
        }

        // Table
        if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
            const headers = splitTableRow(line);
            const rows = [];
            i += 2;
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
                rows.push(splitTableRow(lines[i]));
                i++;
            }
            blocks.push({type: 'table', headers, rows});
            continue;
        }

        // Blockquote
        if (/^>\s?/.test(line)) {
            const quoteLines = [];
            while (i < lines.length && /^>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^>\s?/, ''));
                i++;
            }
            blocks.push({
                type: 'quote',
                text: quoteLines.join('\n'),
            });
            continue;
        }

        // Unordered list
        if (/^[-*+]\s+/.test(trimmed)) {
            const items = [];
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
                const match = lines[i].match(/^\s*[-*+]\s+(.*)$/);
                items.push({marker: '•', text: match ? match[1] : lines[i].trim()});
                i++;
            }
            blocks.push({type: 'list', ordered: false, items});
            continue;
        }

        // Ordered list
        if (/^\d+\.\s+/.test(trimmed)) {
            const items = [];
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                const match = lines[i].match(/^\s*(\d+\.)\s+(.*)$/);
                items.push({
                    marker: match ? match[1] : `${items.length + 1}.`,
                    text: match ? match[2] : lines[i].trim(),
                });
                i++;
            }
            blocks.push({type: 'list', ordered: true, items});
            continue;
        }

        // Paragraph
        const paraLines = [];
        while (i < lines.length && !isBlockStart(lines, i)) {
            paraLines.push(lines[i]);
            i++;
        }
        blocks.push({
            type: 'paragraph',
            text: paraLines.join('\n'),
        });
    }

    return blocks;
}
