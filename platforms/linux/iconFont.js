// Installs the icon font that comes with a downloaded icon library. Text bars
// such as Polybar draw provider logos as glyphs of this font.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const FONT = 'UsageStatProviderIcons.ttf';
const file = path => Gio.File.new_for_path(path);

function copy(source, target) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(target), 0o700);
    const [, bytes] = file(source).load_contents(null);
    file(target).replace_contents(bytes, null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

function linkTarget(path) {
    try {
        return GLib.file_read_link(path);
    } catch {
        return null;
    }
}

function copyFolder(source, target) {
    if (!file(source).query_exists(null))
        return;
    const entries = file(source).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    for (const entry of entries)
        copy(`${source}/${entry.get_name()}`, `${target}/${entry.get_name()}`);
    entries.close(null);
}

function replaceLink(path, target) {
    const temporary = file(`${GLib.path_get_dirname(path)}/.usagestat-font-${GLib.uuid_string_random()}`);
    temporary.make_symbolic_link(target, null);
    try {
        temporary.move(file(path), Gio.FileCopyFlags.OVERWRITE, null, null);
    } catch (error) {
        temporary.delete(null);
        throw error;
    }
}

export function installIconFont(directory) {
    if (!file(`${directory}/fonts/${FONT}`).query_exists(null))
        return;
    const data = GLib.get_user_data_dir();
    // Fontconfig must keep working if the disposable catalog cache is cleared.
    const durable = `${data}/usagestat-bar-icons/fonts/${GLib.path_get_basename(directory)}`;
    const folder = `${data}/fonts`;
    if (linkTarget(`${folder}/${FONT}`) === `${durable}/${FONT}`)
        return;
    for (const name of [FONT, 'glyphs.json'])
        copy(`${directory}/fonts/${name}`, `${durable}/${name}`);
    for (const name of ['LICENSE', 'NOTICE'])
        copy(`${directory}/${name}`, `${durable}/${name}`);
    copyFolder(`${directory}/licenses`, `${durable}/licenses`);
    GLib.mkdir_with_parents(folder, 0o700);
    replaceLink(`${folder}/${FONT}`, `${durable}/${FONT}`);
    if (GLib.find_program_in_path('fc-cache')) {
        Gio.Subprocess.new(['fc-cache', folder],
            Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    }
}
