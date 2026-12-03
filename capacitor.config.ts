import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.keshwani.tessera',
  appName: 'Tessera',
  webDir: 'dist',
  server: { androidScheme: 'https' },
  ios: { scheme: 'App', contentInset: 'never' },
  android: { allowMixedContent: false },
  plugins: {
    SystemBars: { insetsHandling: 'css', style: 'DEFAULT' },
    Keyboard: { resize: 'native' },
  },
};

export default config;
