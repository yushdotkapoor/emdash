/**
 * Where this fork's desktop tells remote machines to download the workspace server: the fork's
 * GitHub Releases. The path shape is the installer's own (`<base>/<version>/<file>` and
 * `<base>/channels/stable/protocol-<major>.json`), with release tags in place of directories.
 *
 * `apps/workspace-server/scripts/fork-layout.ts` holds the same value for the publishing script;
 * a test there fails if the two differ. See `agents/integrations/project-agent/README.md`.
 */
export const FORK_BASE_URL = 'https://github.com/yushdotkapoor/emdash/releases/download';

/** The default before this fork hosted its own daemon. Kept only to recognize stored copies. */
export const UPSTREAM_INSTALL_BASE_URL = 'https://releases.emdash.sh/workspace-server';
