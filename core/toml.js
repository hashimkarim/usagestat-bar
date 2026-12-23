// Reads and writes the TOML of usagestat's configuration. GJS has no parser for it.

const ESCAPES = {b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\'};
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

class TomlReader {
    constructor(text) {
        this._text = text;
        this._at = 0;
    }

    /**
     * Every line that says something, as {raw, table} for a table header and
     * {raw, path, value} for a key. `raw` is its text with the comments above it.
     * A line that is not valid TOML and the end of the file only have `raw`.
     */
    * statements() {
        while (this._at < this._text.length) {
            const start = this._at;
            this._skip(/[\s]+|#.*/y);
            const line = this._at;
            let statement = {};
            try {
                if (line < this._text.length)
                    statement = this._peek('[') ? this._header() : this._assignment();
                this._skip(/[ \t\r]+|#.*/y);
                if (this._at < this._text.length)
                    this._expect('\n');
            } catch {
                statement = {};
                this._at = line;
                this._take(/.*\n?/y);
            }
            yield {raw: this._text.slice(start, this._at), ...statement};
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
            path.push(this._peek('"') || this._peek("'") ? this._string() : this._need(/[A-Za-z0-9_-]+/y));
            this._skip(/[ \t]+/y);
        } while (this._take(/\./y));
        return path;
    }

    _value() {
        if (this._peek('"') || this._peek("'"))
            return this._string();
        if (this._peek('['))
            return this._list('[', ']', () => this._value());
        if (this._peek('{')) {
            const table = {};
            this._list('{', '}', () => {
                const {path, value} = this._assignment();
                assignPath(table, path, value);
            });
            return table;
        }
        const word = this._need(/[^\s,\]}#]+/y);
        if (word === 'true' || word === 'false')
            return word === 'true';
        return /^[+-]?\d+(\.\d+)?$/.test(word) ? Number(word) : word;
    }

    _list(open, close, readItem) {
        const items = [];
        this._expect(open);
        while (true) {
            this._skip(/\s+|#.*/y);
            if (this._peek(close))
                break;
            items.push(readItem());
            this._skip(/\s+|#.*/y);
            if (!this._peek(close))
                this._expect(',');
        }
        this._expect(close);
        return items;
    }

    _string() {
        const literal = this._take(/'''\n?([^]*?'{0,2})'''/y) ?? this._take(/'([^'\n]*)'/y);
        if (literal !== null)
            return literal;
        // Also accepts line breaks between single quotation marks, which earlier versions wrote.
        const text = this._take(/"""\n?((?:[^\\]|\\[^])*?"{0,2})"""/y) ?? this._need(/"((?:[^"\\]|\\[^])*)"/y);
        return text.replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|([ \t]*\n\s*)|([^]))/g,
            (_match, short, long, lineBreak, char) => {
                if (short || long)
                    return String.fromCodePoint(parseInt(short || long, 16));
                return lineBreak ? '' : ESCAPES[char] ?? char;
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

/** The table at a path inside another one, created when it is missing. */
export function tableAt(table, path) {
    for (const key of path) {
        if (!Object.hasOwn(table, key) || table[key] === null || typeof table[key] !== 'object')
            setKey(table, key, {});
        table = table[key];
    }
    return table;
}

export function assignPath(table, path, value) {
    setKey(tableAt(table, path.slice(0, -1)), path.at(-1), value);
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
    if (typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))
        return String(value);
    if (Array.isArray(value))
        return `[${value.map(formatValue).join(', ')}]`;
    if (value !== null && typeof value === 'object')
        return `{${Object.entries(value).map(([key, item]) => ` ${formatKey(key)} = ${formatValue(item)}`).join(',')} }`;
    return quote(value);
}

/** One line that gives the key at a path its value. */
export const formatAssignment = (path, value) => `${path.map(formatKey).join('.')} = ${formatValue(value)}`;
