// Reads and writes the TOML of usagestat's configuration. GJS has no parser for it.

const ESCAPES = {b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\'};
// Not `.` and `\s`: they also know line breaks and spaces that TOML does not.
const BLANK = /[ \t\r\n]+|#[^\n]*/y;
const FORBIDDEN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\r(?!\n)/;
const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const DIGITS = String.raw`\d(?:_?\d)*`;
const TIME = String.raw`\d\d:\d\d(?::\d\d(?:\.\d+)?)?`;
const DATE_OR_NUMBER = new RegExp([
    String.raw`\d{4}-\d\d-\d\d(?:[Tt ]${TIME}(?:[Zz]|[+-]\d\d:\d\d)?)?`,
    TIME,
    '0x[\\da-fA-F](?:_?[\\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*',
    `[+-]?(?:(?:0|[1-9](?:_?\\d)*)(?:\\.${DIGITS})?(?:[eE][+-]?${DIGITS})?|inf|nan)`,
].map(pattern => `(?:${pattern})(?![\\w.:+-])`).join('|'), 'y');

/** Whether the parts of a date or time are in range. True for a number, which has none. */
function isInRange(literal) {
    const date = /^(\d{4})-(\d\d)-(\d\d)/.exec(literal)?.slice(1).map(Number);
    if (date) {
        const [year, month, day] = date;
        // Leap years repeat every 400 years; before the year 100 JavaScript counts from 1900.
        const days = new Date(Date.UTC(2000 + year % 400, month, 0)).getUTCDate();
        if (month < 1 || month > 12 || day < 1 || day > days)
            return false;
    }
    return [...literal.matchAll(/(\d\d):(\d\d)(?::(\d\d))?/g)]
        .every(([, hour, minute, second = 0]) => hour < 24 && minute < 60 && second < 60);
}

/** A number or date that JavaScript would write in another way, such as `1.0` or `0x1f`. */
class TomlLiteral {
    constructor(text) {
        this._text = text;
    }

    toString() {
        return this._text;
    }

    toJSON() {
        return this._text;
    }

    valueOf() {
        return Number(this._text.replaceAll('_', ''));
    }
}

// How a table was written while reading: 'inline', after a 'header' or as the first part
// of 'keys'. A second header may not add to any of them.
const written = new WeakMap();

class TomlReader {
    constructor(text) {
        this._text = text;
        this._at = 0;
    }

    /**
     * Every line that says something, as {raw, line, table} for a table header and
     * {raw, line, path, value} for a key. `raw` is its text with the comments above
     * it, `line` its number. A line that is not valid TOML has `error` instead, and
     * the end of the file neither.
     */
    * statements() {
        let line = 1;
        const linesIn = (from, to) => this._text.slice(from, to).split('\n').length - 1;
        while (this._at < this._text.length) {
            const start = this._at;
            this._skip(BLANK);
            const from = this._at;
            const firstLine = line;
            line += linesIn(start, from);
            let statement = {};
            try {
                if (from < this._text.length)
                    statement = this._peek('[') ? this._header() : this._assignment();
                this._skip(/[ \t\r]+|#[^\n]*/y);
                if (this._at < this._text.length)
                    this._expect('\n');
            } catch {
                statement = {error: 'This is not valid TOML'};
                this._at = from;
                this._take(/[^\n]*\n?/y);
            }
            const raw = this._text.slice(start, this._at);
            const control = raw.search(FORBIDDEN);
            if (control >= 0)
                statement = {error: 'There is a control character', line: firstLine + linesIn(start, start + control)};
            yield {raw, line, ...statement};
            line += linesIn(from, this._at);
        }
    }

    _header() {
        const isList = this._take(/\[\[/y) !== null;
        if (!isList)
            this._expect('[');
        const path = this._path();
        this._expect(isList ? ']]' : ']');
        return {table: {path, isList}};
    }

    _assignment() {
        const path = this._path();
        this._expect('=');
        this._skip(/[ \t]+/y);
        return {path, value: this._value()};
    }

    _path() {
        const path = [];
        do {
            this._skip(/[ \t]+/y);
            path.push(this._peek('"') || this._peek("'") ? this._line() : this._need(/[A-Za-z0-9_-]+/y));
            this._skip(/[ \t]+/y);
        } while (this._take(/\./y));
        return path;
    }

    _value() {
        if (this._peek('"') || this._peek("'"))
            return this._string();
        if (this._peek('[')) {
            const list = this._list('[', ']', () => this._value());
            written.set(list, 'inline');
            return list;
        }
        if (this._peek('{')) {
            const table = {};
            this._list('{', '}', () => {
                const {path, value} = this._assignment();
                assignPath(table, path, value);
            });
            written.set(table, 'inline');
            return table;
        }
        const word = this._take(/true|false/y);
        if (word)
            return word === 'true';
        const literal = this._need(DATE_OR_NUMBER);
        if (!isInRange(literal))
            throw new SyntaxError(`${literal} does not exist`);
        return String(Number(literal)) === literal ? Number(literal) : new TomlLiteral(literal);
    }

    _list(open, close, readItem) {
        const items = [];
        this._expect(open);
        while (true) {
            this._skip(BLANK);
            if (this._peek(close))
                break;
            items.push(readItem());
            this._skip(BLANK);
            if (!this._peek(close))
                this._expect(',');
        }
        this._expect(close);
        return items;
    }

    _string() {
        const literal = this._take(/'''(?:\r?\n)?([^]*?'{0,2})'''/y);
        if (literal !== null)
            return literal;
        const text = this._take(/"""(?:\r?\n)?((?:[^\\]|\\[^])*?"{0,2})"""/y);
        return text === null ? this._line() : this._unescape(text);
    }

    /** A string on one line, which a key can also be. */
    _line() {
        return this._take(/'([^'\n]*)'/y) ?? this._unescape(this._need(/"((?:[^"\\\n]|\\[^\n])*)"/y));
    }

    _unescape(text) {
        return text.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|U([\da-fA-F]{8})|([ \t\r]*\n[ \t\r\n]*)|([^]))/g,
            (_match, byte, short, long, lineBreak, char) => {
                const code = byte || short || long;
                if (code) {
                    const point = parseInt(code, 16);
                    if (point >= 0xd800 && point <= 0xdfff)
                        throw new SyntaxError(`${code} is half a character`);
                    return String.fromCodePoint(point);
                }
                if (!lineBreak && !Object.hasOwn(ESCAPES, char))
                    throw new SyntaxError(`Unknown escape \\${char}`);
                return lineBreak ? '' : ESCAPES[char];
            });
    }

    _peek(text) {
        return this._text.startsWith(text, this._at);
    }

    /** Moves past what a sticky pattern matches here. Returns its group or all of it, null without a match. */
    _take(pattern) {
        pattern.lastIndex = this._at;
        const match = pattern.exec(this._text);
        if (!match)
            return null;
        this._at = pattern.lastIndex;
        return match[1] ?? match[0];
    }

    _need(pattern) {
        const found = this._take(pattern);
        if (found === null)
            throw new SyntaxError(`Unexpected text at ${this._at}`);
        return found;
    }

    _expect(text) {
        if (!this._peek(text))
            throw new SyntaxError(`Expected ${text} at ${this._at}`);
        this._at += text.length;
    }

    _skip(pattern) {
        while (this._take(pattern));
    }
}

export const tomlStatements = text => new TomlReader(text).statements();

export const isTable = value => value !== null && typeof value === 'object'
    && !Array.isArray(value) && !(value instanceof TomlLiteral);

export const isWholeNumber = value => Number.isInteger(value)
    || value instanceof TomlLiteral && /^[+-]?\d[\d_]*$|^0[xob]/.test(value);

/** The table at a path inside another one, created when it is missing. In a list it is the last one. */
export function tableAt(table, path) {
    for (const key of path) {
        if (!Object.hasOwn(table, key))
            setKey(table, key, {});
        const found = table[key];
        if (typeof found !== 'object' || found instanceof TomlLiteral || written.get(found) === 'inline')
            throw new SyntaxError(`${key} already has a value`);
        table = Array.isArray(found) ? found.at(-1) : found;
    }
    return table;
}

/** The table that a header `[a.b]` starts. Fails when it is there twice. */
export function startTable(table, path) {
    const parent = tableAt(table, path.slice(0, -1));
    const name = path.at(-1);
    const started = tableAt(parent, [name]);
    if (written.has(started) || Array.isArray(parent[name]))
        throw new SyntaxError(`${path.join('.')} is there twice`);
    written.set(started, 'header');
    return started;
}

/** The new table that a header `[[a.b]]` adds to a list. */
export function addTable(table, path) {
    const parent = tableAt(table, path.slice(0, -1));
    const name = path.at(-1);
    if (!Object.hasOwn(parent, name))
        setKey(parent, name, []);
    if (!Array.isArray(parent[name]) || written.has(parent[name]))
        throw new SyntaxError(`${name} already has a value`);
    parent[name].push({});
    return parent[name].at(-1);
}

/** Fails when the key already has a value. */
export function assignPath(table, path, value) {
    let parent = table;
    for (const key of path.slice(0, -1)) {
        // Only a header can continue the last table of a list.
        if (Array.isArray(parent[key]))
            throw new SyntaxError(`${key} already has a value`);
        parent = tableAt(parent, [key]);
        // `a.b = 1` makes `a` a table as a header would, but may be followed by `a.c = 2`.
        if (written.get(parent) === 'header')
            throw new SyntaxError(`${key} is there twice`);
        written.set(parent, 'keys');
    }
    if (Object.hasOwn(parent, path.at(-1)))
        throw new SyntaxError(`${path.join('.')} is there twice`);
    setKey(parent, path.at(-1), value);
}

// A plain assignment to `__proto__` would change the object's prototype.
const setKey = (table, key, value) => Object.defineProperty(table, key,
    {value, configurable: true, enumerable: true, writable: true});

const quote = value => `"${String(value)
    .replace(/["\\]/g, '\\$&')
    .replace(/[\x00-\x1f\x7f]/g, char => {
        const name = Object.keys(ESCAPES).find(key => key !== 'e' && ESCAPES[key] === char);
        return name ? `\\${name}` : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
    })}"`;

const formatKey = key => BARE_KEY.test(key) ? key : quote(key);

function formatValue(value) {
    if (typeof value === 'boolean' || typeof value === 'number' || value instanceof TomlLiteral)
        return String(value);
    if (Array.isArray(value))
        return `[${value.map(formatValue).join(', ')}]`;
    if (value !== null && typeof value === 'object')
        return `{${Object.entries(value).map(([key, item]) => ` ${formatKey(key)} = ${formatValue(item)}`).join(',')} }`;
    return quote(value);
}

/** One line that gives the key at a path its value. */
export const formatAssignment = (path, value) => `${path.map(formatKey).join('.')} = ${formatValue(value)}`;
