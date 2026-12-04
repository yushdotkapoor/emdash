import { describe, expect, it } from 'vitest';
import { parsePackageTarget } from './package-helpers';
import { parsePublishForkArgs } from './publish-fork';

describe('parsePublishForkArgs', () => {
  it('does not publish unless asked, and builds linux-x64 by default', () => {
    expect(parsePublishForkArgs([])).toMatchObject({
      publish: false,
      layoutOnly: false,
      skipPackage: false,
      targets: [parsePackageTarget('linux-x64')],
    });
    expect(parsePublishForkArgs([]).version).toBeUndefined();
  });

  it('publishes only with the explicit flag, with or without the pnpm separator', () => {
    expect(parsePublishForkArgs(['--publish']).publish).toBe(true);
    expect(parsePublishForkArgs(['--', '--publish']).publish).toBe(true);
    expect(parsePublishForkArgs(['--version', '0.1.19-fork.1']).publish).toBe(false);
  });

  it('refuses to publish from the layout-only command', () => {
    expect(() => parsePublishForkArgs(['--layout-only', '--publish'])).toThrow(/--layout-only/);
  });

  it('accepts only fork build versions', () => {
    expect(parsePublishForkArgs(['--version', '0.1.19-fork.2']).version).toBe('0.1.19-fork.2');
    expect(() => parsePublishForkArgs(['--version', '0.1.19'])).toThrow(/not a fork build/);
    expect(() => parsePublishForkArgs(['--version', '0.1.19-dev.abc'])).toThrow(/not a fork build/);
  });

  it('needs a version to reuse an archive, and rejects unknown options', () => {
    expect(() => parsePublishForkArgs(['--skip-package'])).toThrow(/--version/);
    expect(() => parsePublishForkArgs(['--force'])).toThrow(/Unknown option/);
    expect(() => parsePublishForkArgs(['--target'])).toThrow(/requires a value/);
  });
});
