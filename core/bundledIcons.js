// Loads the shipped icon catalog at startup, for the preferences window and the
// desktop apps. GNOME Shell reads the same file without blocking.
import Gio from 'gi://Gio';
import {useBundledCatalog} from './providerMetadata.js';

const manifest = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('assets/provider-icons/manifest.json');
useBundledCatalog(JSON.parse(new TextDecoder().decode(manifest.load_contents(null)[1])));
