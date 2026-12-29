// The default Angular preset does not parse the `!` of a breaking change, e.g. `feat!: ...`
const parserOpts = { breakingHeaderPattern: /^(\w*)(?:\((.*)\))?!: (.*)$/ };

/**
 * Drops the parts of a Dependabot commit body that add nothing to the release notes: the
 * "Bumps [pkg](url) from X to Y." intro, which repeats the subject, and the
 * "updated-dependencies" metadata at the end.
 */
function stripDependabotNoise(body) {
  return (body ?? '').replace(/^\s*Bumps\b.*\n*/, '').replace(/^---\nupdated-dependencies:[\s\S]*/m, '');
}

/**
 * Adds the commit body below the default commit line. `isPatch` gives every version a second-level
 * heading, because the default template uses a first-level heading for minor and major versions.
 */
function finalizeContext(context) {
  return {
    ...context,
    isPatch: true,
    commitPartial: (...args) => `${context.commitPartial(...args)}\n\n${stripDependabotNoise(args[1].body)}`,
  };
}

/**
 * @type {import('semantic-release').GlobalConfig}
 */
export default {
  branches: ['main', { name: 'beta', prerelease: true }],
  repositoryUrl: 'git+https://github.com/cosmocoder/mcp-web-docs.git',
  tagFormat: 'v${version}',

  plugins: [
    ['@semantic-release/commit-analyzer', { parserOpts }],
    [
      '@semantic-release/release-notes-generator',
      {
        parserOpts,
        writerOpts: { finalizeContext },
      },
    ],
    [
      '@semantic-release/npm',
      {
        provenance: true,
      },
    ],
    '@semantic-release/github',
  ],
};
