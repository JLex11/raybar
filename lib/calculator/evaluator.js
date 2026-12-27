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

export function evaluateExpression(rawText, {explicit = false} = {}) {
    if (typeof rawText !== 'string')
        return null;
    let text = rawText.trim();
    if (explicit && text.startsWith('='))
        text = text.slice(1).trim();
    if (!text)
        return null;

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
