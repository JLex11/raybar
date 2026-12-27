// Spotlight: safe pure-JS math and unit/base conversion evaluator
// SPDX-License-Identifier: GPL-3.0-or-later

const CONSTANTS = {
    pi: Math.PI,
    tau: Math.PI * 2,
    e: Math.E,
};

const FUNCTIONS = {
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    abs: Math.abs,
    round: Math.round,
    floor: Math.floor,
    ceil: Math.ceil,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    log: Math.log10,
    log10: Math.log10,
    log2: Math.log2,
    ln: Math.log,
    exp: Math.exp,
    pow: Math.pow,
    min: Math.min,
    max: Math.max,
};

// Base factors for linear unit conversion categories.
const UNIT_CATEGORIES = {
    css: {px: 1, rem: 16},
    length: {m: 1, km: 1000, cm: 0.01, in: 0.0254, ft: 0.3048, mi: 1609.344},
    mass: {kg: 1, lb: 0.45359237},
    data: {
        b: 1,
        kb: 1e3,
        mb: 1e6,
        gb: 1e9,
        tb: 1e12,
        kib: 1024,
        mib: 1024 ** 2,
        gib: 1024 ** 3,
        tib: 1024 ** 4,
    },
};

const UNIT_LABELS = {
    px: 'px',
    rem: 'rem',
    m: 'm',
    km: 'km',
    cm: 'cm',
    in: 'in',
    ft: 'ft',
    mi: 'mi',
    kg: 'kg',
    lb: 'lb',
    b: 'B',
    kb: 'KB',
    mb: 'MB',
    gb: 'GB',
    tb: 'TB',
    kib: 'KiB',
    mib: 'MiB',
    gib: 'GiB',
    tib: 'TiB',
    c: '°C',
    f: '°F',
    k: 'K',
};

function formatNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return null;
    const cleaned = Number(value.toPrecision(12));
    if (Object.is(cleaned, -0))
        return '0';
    return String(cleaned);
}

function normalizeOperators(expr) {
    return expr
        .replace(/×/g, '*')
        .replace(/÷/g, '/')
        .replace(/−/g, '-')
        .replace(/π/g, 'pi')
        .replace(/\*\*/g, '^')
        .trim();
}

function tokenize(expr) {
    const tokens = [];
    let i = 0;

    while (i < expr.length) {
        const ch = expr[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }

        // Base literals: 0x..., 0b..., 0o...
        if (ch === '0' && i + 1 < expr.length) {
            const next = expr[i + 1].toLowerCase();
            if (next === 'x' || next === 'b' || next === 'o') {
                const digits = next === 'x'
                    ? /[0-9a-fA-F]/
                    : next === 'b'
                        ? /[01]/
                        : /[0-7]/;
                const radix = next === 'x' ? 16 : next === 'b' ? 2 : 8;
                let j = i + 2;
                while (j < expr.length && digits.test(expr[j]))
                    j++;
                if (j === i + 2)
                    return null;
                const value = parseInt(expr.slice(i + 2, j), radix);
                tokens.push({type: 'num', value, isBaseLiteral: true});
                i = j;
                continue;
            }
        }

        // Decimal numbers (including scientific notation like 1e5).
        if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(expr[i + 1] ?? ''))) {
            let j = i;
            let seenDot = false;
            while (j < expr.length) {
                const c = expr[j];
                if (/[0-9]/.test(c)) {
                    j++;
                } else if (c === '.' && !seenDot) {
                    seenDot = true;
                    j++;
                } else if (c === '.' && seenDot) {
                    return null;
                } else {
                    break;
                }
            }
            if ((expr[j] === 'e' || expr[j] === 'E') && /[0-9+-]/.test(expr[j + 1] ?? '')) {
                const expStart = j;
                j++;
                if (expr[j] === '+' || expr[j] === '-')
                    j++;
                const digitsStart = j;
                while (j < expr.length && /[0-9]/.test(expr[j]))
                    j++;
                if (j === digitsStart)
                    j = expStart;
            }
            const value = Number(expr.slice(i, j));
            if (!Number.isFinite(value))
                return null;
            tokens.push({type: 'num', value});
            i = j;
            continue;
        }

        // Identifiers (constants and functions).
        if (/[a-zA-Z_]/.test(ch)) {
            let j = i;
            while (j < expr.length && /[a-zA-Z0-9_]/.test(expr[j]))
                j++;
            const name = expr.slice(i, j).toLowerCase();
            if (!(name in CONSTANTS) && !(name in FUNCTIONS))
                return null;
            tokens.push({type: 'ident', name});
            i = j;
            continue;
        }

        if ('+-*/^%(),'.includes(ch)) {
            tokens.push({type: 'op', value: ch});
            i++;
            continue;
        }

        return null;
    }

    return tokens;
}

function insertImplicitMultiplication(tokens) {
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
        const cur = tokens[i];
        if (out.length > 0) {
            const prev = out[out.length - 1];
            const prevEndsValue =
                prev.type === 'num' ||
                (prev.type === 'op' && prev.value === ')') ||
                (prev.type === 'ident' && prev.name in CONSTANTS);
            const curStartsValue =
                (cur.type === 'op' && cur.value === '(') ||
                cur.type === 'ident';
            if (prevEndsValue && curStartsValue)
                out.push({type: 'op', value: '*', implicit: true});
        }
        out.push(cur);
    }
    return out;
}

function parseMath(expr) {
    const normalized = normalizeOperators(expr);
    if (!normalized)
        return null;
    const rawTokens = tokenize(normalized);
    if (!rawTokens || rawTokens.length === 0)
        return null;

    const tokens = insertImplicitMultiplication(rawTokens);
    let pos = 0;
    let hasBinaryOperator = false;
    let hasParens = false;
    let hasFunctionCall = false;
    let hasBaseLiteral = rawTokens.some(t => t.isBaseLiteral);

    const peek = () => tokens[pos] ?? null;
    const consume = () => tokens[pos++];

    function parseExpression() {
        let left = parseTerm();
        while (true) {
            const tok = peek();
            if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
                consume();
                hasBinaryOperator = true;
                // Natural percentage: A + B% or A - B%
                const pctCheck = tryParseTrailingPercent();
                if (pctCheck !== null) {
                    left = tok.value === '+'
                        ? left * (1 + pctCheck / 100)
                        : left * (1 - pctCheck / 100);
                } else {
                    const right = parseTerm();
                    left = tok.value === '+' ? left + right : left - right;
                }
            } else {
                break;
            }
        }
        return left;
    }

    function tryParseTrailingPercent() {
        const savedPos = pos;
        const savedHasOp = hasBinaryOperator;
        const savedHasParens = hasParens;
        const savedHasFn = hasFunctionCall;
        try {
            const tok = peek();
            if (tok?.type === 'num' &&
                tokens[pos + 1]?.type === 'op' &&
                tokens[pos + 1]?.value === '%' &&
                !(tokens[pos + 2]?.type === 'num' ||
                  (tokens[pos + 2]?.type === 'op' && tokens[pos + 2]?.value === '(') ||
                  tokens[pos + 2]?.type === 'ident')) {
                const pctVal = consume().value;
                consume();
                return pctVal;
            }
        } catch {
            // Fall through to restore cursor.
        }
        pos = savedPos;
        hasBinaryOperator = savedHasOp;
        hasParens = savedHasParens;
        hasFunctionCall = savedHasFn;
        return null;
    }

    function parseTerm() {
        let left = parseUnary();
        while (true) {
            const tok = peek();
            if (tok?.type === 'op' && (tok.value === '*' || tok.value === '/' || tok.value === '%')) {
                consume();
                hasBinaryOperator = true;
                if (tok.value === '%') {
                    // Trailing standalone % (e.g. 50%, 50% + 10, 50% * 200) acts as / 100.
                    const next = peek();
                    const nextStartsFactor = next && (
                        next.type === 'num' ||
                        next.type === 'ident' ||
                        (next.type === 'op' && next.value === '(')
                    );
                    if (!nextStartsFactor) {
                        left = left / 100;
                        continue;
                    }
                    const right = parseUnary();
                    left = left % right;
                } else {
                    const right = parseUnary();
                    left = tok.value === '*' ? left * right : left / right;
                }
            } else {
                break;
            }
        }
        return left;
    }

    function parseUnary() {
        const tok = peek();
        if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
            consume();
            const val = parseUnary();
            return tok.value === '-' ? -val : val;
        }
        return parsePower();
    }

    function parsePower() {
        let base = parsePrimary();
        const tok = peek();
        if (tok?.type === 'op' && tok.value === '^') {
            consume();
            hasBinaryOperator = true;
            const exponent = parseUnary();
            base = Math.pow(base, exponent);
        }
        return base;
    }

    function parsePrimary() {
        const tok = peek();
        if (!tok)
            throw new Error('Unexpected end of input');

        if (tok.type === 'num') {
            consume();
            return tok.value;
        }

        if (tok.type === 'op' && tok.value === '(') {
            consume();
            hasParens = true;
            const val = parseExpression();
            const close = consume();
            if (close?.type !== 'op' || close.value !== ')')
                throw new Error('Unmatched parenthesis');
            return val;
        }

        if (tok.type === 'ident') {
            consume();
            if (tok.name in CONSTANTS)
                return CONSTANTS[tok.name];
            const fn = FUNCTIONS[tok.name];
            if (!fn)
                throw new Error('Unknown identifier');
            const open = consume();
            if (open?.type !== 'op' || open.value !== '(')
                throw new Error('Expected (');
            hasFunctionCall = true;
            const args = [parseExpression()];
            while (peek()?.type === 'op' && peek()?.value === ',') {
                consume();
                args.push(parseExpression());
            }
            const close = consume();
            if (close?.type !== 'op' || close.value !== ')')
                throw new Error('Expected )');
            return fn(...args);
        }

        throw new Error('Unexpected token');
    }

    try {
        const value = parseExpression();
        if (pos !== tokens.length)
            return null;
        if (!Number.isFinite(value))
            return null;
        return {value, hasBinaryOperator, hasParens, hasFunctionCall, hasBaseLiteral};
    } catch {
        return null;
    }
}

function tryBaseConversion(text) {
    const m = text.match(/^(.+?)\s+(?:to|in|en|a)\s+(hex|bin|oct|dec)$/i);
    if (!m)
        return null;
    const parsed = parseMath(m[1].trim());
    if (!parsed || !Number.isInteger(parsed.value))
        return null;
    const target = m[2].toLowerCase();
    const n = parsed.value;
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    let formatted;
    if (target === 'hex')
        formatted = `${sign}0x${abs.toString(16)}`;
    else if (target === 'bin')
        formatted = `${sign}0b${abs.toString(2)}`;
    else if (target === 'oct')
        formatted = `${sign}0o${abs.toString(8)}`;
    else
        formatted = String(n);
    return {
        expression: text,
        formatted,
        copyText: formatted,
        kind: 'conversion',
    };
}

function convertTemperature(value, from, to) {
    let celsius;
    if (from === 'c')
        celsius = value;
    else if (from === 'f')
        celsius = (value - 32) * (5 / 9);
    else if (from === 'k')
        celsius = value - 273.15;
    else
        return null;

    if (to === 'c')
        return celsius;
    if (to === 'f')
        return celsius * (9 / 5) + 32;
    if (to === 'k')
        return celsius + 273.15;
    return null;
}

function tryUnitConversion(text) {
    const m = text.match(/^(.+?)\s*([a-zA-Z°]+)\s+(?:to|in|en|a)\s+([a-zA-Z°]+)$/i);
    if (!m)
        return null;
    const from = m[2].replace(/°/g, '').toLowerCase();
    const to = m[3].replace(/°/g, '').toLowerCase();
    if (!(from in UNIT_LABELS) || !(to in UNIT_LABELS))
        return null;
    const parsed = parseMath(m[1].trim());
    if (!parsed)
        return null;

    let result = null;
    if (['c', 'f', 'k'].includes(from) && ['c', 'f', 'k'].includes(to)) {
        result = convertTemperature(parsed.value, from, to);
    } else {
        for (const cat of Object.values(UNIT_CATEGORIES)) {
            if (from in cat && to in cat) {
                result = (parsed.value * cat[from]) / cat[to];
                break;
            }
        }
    }
    if (result === null)
        return null;
    const numStr = formatNumber(result);
    if (numStr === null)
        return null;
    const unitLabel = UNIT_LABELS[to];
    const formatted = unitLabel.startsWith('°') ? `${numStr}${unitLabel}` : `${numStr} ${unitLabel}`;
    return {
        expression: text,
        formatted,
        copyText: formatted,
        kind: 'conversion',
    };
}

function tryPercentOf(text) {
    const m = text.match(/^(.+?)\s*%\s+(?:of|de)\s+(.+)$/i);
    if (!m)
        return null;
    const pct = parseMath(m[1].trim());
    const base = parseMath(m[2].trim());
    if (!pct || !base)
        return null;
    const value = (pct.value / 100) * base.value;
    const formatted = formatNumber(value);
    if (formatted === null)
        return null;
    return {
        expression: text,
        formatted,
        copyText: formatted,
        kind: 'math',
    };
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeUtf8Base64(str) {
    const utf8 = unescape(encodeURIComponent(str));
    let out = '';
    for (let i = 0; i < utf8.length; i += 3) {
        const b1 = utf8.charCodeAt(i);
        const has2 = i + 1 < utf8.length;
        const has3 = i + 2 < utf8.length;
        const b2 = has2 ? utf8.charCodeAt(i + 1) : 0;
        const b3 = has3 ? utf8.charCodeAt(i + 2) : 0;
        out += BASE64_CHARS[b1 >> 2];
        out += BASE64_CHARS[((b1 & 3) << 4) | (b2 >> 4)];
        out += has2 ? BASE64_CHARS[((b2 & 15) << 2) | (b3 >> 6)] : '=';
        out += has3 ? BASE64_CHARS[b3 & 63] : '=';
    }
    return out;
}

function decodeUtf8Base64(raw) {
    const cleaned = raw.replace(/\s+/g, '');
    if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned))
        return null;
    let binary = '';
    for (let i = 0; i < cleaned.length; i += 4) {
        const c1 = BASE64_CHARS.indexOf(cleaned[i]);
        const c2 = BASE64_CHARS.indexOf(cleaned[i + 1]);
        const c3 = cleaned[i + 2] === '=' ? -1 : BASE64_CHARS.indexOf(cleaned[i + 2]);
        const c4 = cleaned[i + 3] === '=' ? -1 : BASE64_CHARS.indexOf(cleaned[i + 3]);
        if (c1 < 0 || c2 < 0)
            return null;
        binary += String.fromCharCode((c1 << 2) | (c2 >> 4));
        if (c3 >= 0)
            binary += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
        if (c4 >= 0)
            binary += String.fromCharCode(((c3 & 3) << 6) | c4);
    }
    try {
        return decodeURIComponent(escape(binary));
    } catch {
        return null;
    }
}

function generateUuidV4() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
        const r = Math.floor(Math.random() * 16);
        const v = ch === 'x' ? r : ((r & 0x3) | 0x8);
        return v.toString(16);
    });
}

function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn)
            h = (gn - bn) / d + (gn < bn ? 6 : 0);
        else if (max === gn)
            h = (bn - rn) / d + 2;
        else
            h = (rn - gn) / d + 4;
        h /= 6;
    }
    return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

function octalToSymbolic(octal) {
    const normalized = octal.length === 4 ? octal.slice(1) : octal;
    if (!/^[0-7]{3}$/.test(normalized))
        return null;
    const map = ['---', '--x', '-w-', '-wx', 'r--', 'r-x', 'rw-', 'rwx'];
    return map[Number(normalized[0])] + map[Number(normalized[1])] + map[Number(normalized[2])];
}

function symbolicToOctal(sym) {
    if (!/^[r-][w-][x-][r-][w-][x-][r-][w-][x-]$/.test(sym))
        return null;
    let out = '0';
    for (let i = 0; i < 9; i += 3) {
        let v = 0;
        if (sym[i] === 'r')
            v += 4;
        if (sym[i + 1] === 'w')
            v += 2;
        if (sym[i + 2] === 'x')
            v += 1;
        out += String(v);
    }
    return out;
}

function tryDevUtility(text) {
    const lower = text.toLowerCase();

    if (lower === 'uuid') {
        const uuid = generateUuidV4();
        return {expression: 'UUID v4', formatted: uuid, copyText: uuid, kind: 'dev'};
    }

    if (lower === 'now' || lower === 'epoch' || lower === 'timestamp') {
        const ts = String(Math.floor(Date.now() / 1000));
        return {expression: 'Unix Timestamp', formatted: ts, copyText: ts, kind: 'dev'};
    }

    const tsMatch = text.match(/^(?:timestamp|epoch)\s+(\d{1,16})$/i);
    if (tsMatch) {
        const rawNum = Number(tsMatch[1]);
        const ms = rawNum >= 1e12 ? rawNum : rawNum * 1000;
        const d = new Date(ms);
        if (Number.isFinite(d.getTime())) {
            const iso = d.toISOString();
            return {expression: text, formatted: iso, copyText: iso, kind: 'dev'};
        }
    }

    const b64Enc = text.match(/^(?:b64|base64)\s+(.+)$/i);
    if (b64Enc) {
        const out = encodeUtf8Base64(b64Enc[1]);
        return {expression: 'Base64 Encode', formatted: out, copyText: out, kind: 'dev'};
    }

    const b64Dec = text.match(/^(?:b64d|unbase64)\s+(.+)$/i);
    if (b64Dec) {
        const out = decodeUtf8Base64(b64Dec[1]);
        if (out !== null)
            return {expression: 'Base64 Decode', formatted: out, copyText: out, kind: 'dev'};
        return null;
    }

    const urlEnc = text.match(/^(?:url|urlencode)\s+(.+)$/i);
    if (urlEnc) {
        const out = encodeURIComponent(urlEnc[1]);
        return {expression: 'URL Encode', formatted: out, copyText: out, kind: 'dev'};
    }

    const urlDec = text.match(/^(?:urld|urldecode)\s+(.+)$/i);
    if (urlDec) {
        try {
            const out = decodeURIComponent(urlDec[1]);
            return {expression: 'URL Decode', formatted: out, copyText: out, kind: 'dev'};
        } catch {
            return null;
        }
    }

    const chmodMatch = text.match(/^chmod\s+([0-7]{3,4}|[rwx-]{9})$/i);
    if (chmodMatch) {
        const arg = chmodMatch[1];
        const out = /^[0-7]+$/.test(arg) ? octalToSymbolic(arg) : symbolicToOctal(arg.toLowerCase());
        if (out)
            return {expression: text, formatted: out, copyText: out, kind: 'dev'};
    }

    const hexMatch = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
        let hex = hexMatch[1];
        if (hex.length === 3)
            hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const [h, s, l] = rgbToHsl(r, g, b);
        const rgb = `rgb(${r}, ${g}, ${b})`;
        return {
            expression: `#${hex.toLowerCase()}`,
            formatted: `${rgb} · hsl(${h}, ${s}%, ${l}%)`,
            copyText: rgb,
            kind: 'color',
        };
    }

    const rgbMatch = text.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
    if (rgbMatch) {
        const r = Number(rgbMatch[1]);
        const g = Number(rgbMatch[2]);
        const b = Number(rgbMatch[3]);
        if (r <= 255 && g <= 255 && b <= 255) {
            const hex = `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
            return {expression: text, formatted: hex, copyText: hex, kind: 'color'};
        }
    }

    return null;
}

export function evaluateExpression(rawText, {explicit = false} = {}) {
    if (typeof rawText !== 'string')
        return null;
    let text = rawText.trim();
    if (explicit && text.startsWith('='))
        text = text.slice(1).trim();
    if (!text)
        return null;

    const devUtil = tryDevUtility(text);
    if (devUtil)
        return devUtil;

    const baseConv = tryBaseConversion(text);
    if (baseConv)
        return baseConv;

    const unitConv = tryUnitConversion(text);
    if (unitConv)
        return unitConv;

    const pctOf = tryPercentOf(text);
    if (pctOf)
        return pctOf;

    if (!explicit && /^\d{4}-\d{2}-\d{2}$/.test(text))
        return null;

    const parsed = parseMath(text);
    if (!parsed)
        return null;

    if (!explicit) {
        const isMathLike =
            parsed.hasBinaryOperator ||
            parsed.hasParens ||
            parsed.hasFunctionCall ||
            parsed.hasBaseLiteral;
        if (!isMathLike)
            return null;
    }

    const formatted = formatNumber(parsed.value);
    if (formatted === null)
        return null;
    return {
        expression: text,
        formatted,
        copyText: formatted,
        kind: 'math',
    };
}
