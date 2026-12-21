import { defineAdapterAsset } from '../../helpers/adapter-assets';

export const piAdapter = defineAdapterAsset({
  name: 'pi-acp',
  package: 'pi-acp',
  entry: 'dist/index.js',
  format: 'esm',
});

/** Pi reads this file itself, unlike the adapter, which Electron runs. */
export const piSessionExtension = defineAdapterAsset({
  name: 'pi-session',
  package: '@emdash/plugins',
  entry: 'src/agents/impl/pi/session-extension.ts',
  format: 'esm',
});
