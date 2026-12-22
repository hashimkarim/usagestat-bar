// Edits logo artwork as text: recolors it and fills it like a gauge.

const PRESENTATION_ATTRIBUTES = [
    'color', 'fill', 'fill-rule', 'fill-opacity', 'clip-rule',
    'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity',
];
const EMPTY_OPACITY = 0.22;

export const FILL_MODES = ['vertical', 'horizontal', 'pie'];

export function svgViewBox(svg) {
    const numbers = svg.match(/viewBox=["']\s*([-\d.]+)\s+([-\d.]+)\s+([\d.]+)\s+([\d.]+)\s*["']/);
    if (!numbers)
        return null;
    const [x, y, width, height] = numbers.slice(1).map(Number);
    return width > 0 && height > 0 && Number.isFinite(x + y + width + height) ? {x, y, width, height} : null;
}

function rootAttributes(svg) {
    const [, root = ''] = svg.match(/<svg\b([^>]*)>/i) ?? [];
    return [...root.matchAll(/([\w:.-]+)=(["'])(.*?)\2/g)]
        .filter(([, name]) => PRESENTATION_ATTRIBUTES.includes(name))
        .map(([attribute]) => ` ${attribute}`)
        .join('');
}

function sectorPath({x, y, width, height}, percent) {
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const radius = Math.hypot(width, height) / 2;
    const angle = (percent / 100 * 360 - 90) * Math.PI / 180;
    const endX = centerX + radius * Math.cos(angle);
    const endY = centerY + radius * Math.sin(angle);
    const largeArc = percent > 50 ? 1 : 0;
    return [
        `<path d="M ${centerX} ${centerY} L ${centerX} ${centerY - radius}`,
        `A ${radius} ${radius} 0 ${largeArc} 1 ${endX} ${endY} Z" fill="#fff"/>`,
    ].join(' ');
}

function filledArea(mode, percent, viewBox) {
    const {x, y, width, height} = viewBox;
    const rect = (top, w, h) => `<rect x="${x}" y="${top}" width="${w}" height="${h}"/>`;
    if (percent <= 0)
        return '<rect width="0" height="0"/>';
    if (percent >= 100)
        return rect(y, width, height);
    if (mode === 'horizontal')
        return rect(y, width * percent / 100, height);
    if (mode === 'vertical') {
        const filled = height * percent / 100;
        return rect(y + height - filled, width, filled);
    }
    return sectorPath(viewBox, percent);
}

/** Dims a logo except for the given part of it. Returns null for artwork it cannot read. */
export function fillLogo(svg, mode, percent) {
    const viewBox = svgViewBox(svg);
    const [, content] = svg.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/i) ?? [];
    if (!viewBox || content === undefined)
        return null;
    const {x, y, width, height} = viewBox;
    const logo = content.replace(/<(title|desc)\b[\s\S]*?<\/\1>/gi, '');
    const attributes = rootAttributes(svg);
    return [
        `<svg width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}" fill="none"`,
        ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">',
        `<defs><clipPath id="usage">${filledArea(mode, percent, viewBox)}</clipPath></defs>`,
        `<g opacity="${EMPTY_OPACITY}"${attributes}>${logo}</g>`,
        `<g clip-path="url(#usage)"${attributes}>${logo}</g>`,
        '</svg>',
    ].join('');
}
