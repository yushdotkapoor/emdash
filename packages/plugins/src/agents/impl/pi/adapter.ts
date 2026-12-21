import { defineAdapterAsset } from '../../helpers/adapter-assets';

export const piAdapter = defineAdapterAsset({
  name: 'pi-acp',
  package: 'pi-acp',
  entry: 'dist/index.js',
  format: 'esm',
});
