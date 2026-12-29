import { describe, expect, it } from 'vitest';
import { withoutAppImage } from '../../electron/appImageEnv';

describe('withoutAppImage', () => {
  it('leaves the environment alone outside an AppImage', () => {
    const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };
    expect(withoutAppImage(env)).toBe(env);
  });

  it('drops the AppImage folders and its own variables for a child program', () => {
    const dir = '/tmp/.mount_TessAbC';
    expect(withoutAppImage({
      APPDIR: dir, APPIMAGE: '/home/u/Tessera.AppImage', ARGV0: 'Tessera.AppImage', OWD: '/home/u',
      PATH: `${dir}:${dir}/usr/sbin:/usr/bin:/bin`,
      LD_LIBRARY_PATH: `${dir}/usr/lib`,
      GSETTINGS_SCHEMA_DIR: `${dir}/usr/share/glib-2.0/schemas`,
      XDG_DATA_DIRS: `${dir}/usr/share:/usr/share`,
      HOME: '/home/u',
    })).toEqual({ PATH: '/usr/bin:/bin', XDG_DATA_DIRS: '/usr/share', HOME: '/home/u' });
  });
});
