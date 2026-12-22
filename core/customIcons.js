// Turns someone's own image into an SVG that behaves like a library logo.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Rsvg from 'gi://Rsvg?version=2.0';

const LONGEST_SIDE = 128;

export function svgPixels(svg, width, height = width) {
    // Use librsvg directly; sandboxed image loaders can lack fonts in the lab.
    const sized = svg.replace(/<svg\b[^>]*>/, tag => tag
        .replace(/\s(?:width|height)=["'][^"']*["']/g, '')
        .replace('<svg', `<svg width="${Math.round(width)}" height="${Math.round(height)}"`));
    return Rsvg.Handle.new_from_data(new TextEncoder().encode(sized)).get_pixbuf();
}

function svgSize(svg) {
    const handle = Rsvg.Handle.new_from_data(new TextEncoder().encode(svg));
    const [hasSize, width, height] = handle.get_intrinsic_size_in_pixels();
    const [, , , , hasViewBox, box] = handle.get_intrinsic_dimensions();
    if (hasSize)
        return {width, height, hasViewBox};
    return hasViewBox ? {width: box.width, height: box.height, hasViewBox} : null;
}

function rasterizeSvg(svg) {
    const size = svgSize(svg);
    if (!(size?.width > 0 && size.height > 0))
        return null;
    const {width, height, hasViewBox} = size;
    const scale = LONGEST_SIDE / Math.max(width, height);
    const drawable = hasViewBox ? svg : svg.replace('<svg', `<svg viewBox="0 0 ${width} ${height}"`);
    return svgPixels(drawable, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
}

function rasterize(bytes, neutral) {
    const text = new TextDecoder().decode(bytes);
    if (/<svg\b/.test(text))
        return rasterizeSvg(text.replaceAll('currentColor', neutral));
    const stream = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bytes));
    return GdkPixbuf.Pixbuf.new_from_stream_at_scale(stream, LONGEST_SIDE, LONGEST_SIDE, true, null);
}

/** Returns '' when the bytes are not a usable image. */
export function customIconSvgFromBytes(bytes, neutral) {
    let pixels;
    try {
        pixels = rasterize(bytes, neutral);
    } catch {
        return '';
    }
    if (!pixels)
        return '';
    // Isolate custom namespaces/definitions from composed panel SVGs and
    // give raster images the same sizing and usage-fill behavior as SVGs.
    const [, png] = pixels.save_to_bufferv('png', [], []);
    const size = `width="${pixels.get_width()}" height="${pixels.get_height()}"`;
    return [
        `<svg ${size} viewBox="0 0 ${pixels.get_width()} ${pixels.get_height()}"`,
        ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">',
        `<image ${size} xlink:href="data:image/png;base64,${GLib.base64_encode(png)}"/></svg>`,
    ].join('');
}

/** Where the converted image is kept, named after its content. */
export function customIconCachePath(svg) {
    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, svg, -1);
    return `${GLib.get_user_cache_dir()}/usagestat-bar/custom-icons/${hash}.svg`;
}
