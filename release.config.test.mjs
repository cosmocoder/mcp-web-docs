import { analyzeCommits } from '@semantic-release/commit-analyzer';
import { generateNotes } from '@semantic-release/release-notes-generator';
import { describe, expect, it } from 'vitest';
import config from './release.config.mjs';

const pluginOptions = (name) => config.plugins.find(([plugin]) => plugin === name)[1];

const toCommits = (messages) => messages.map((message, index) => ({ hash: `${index}`.repeat(40), message }));

const analyze = (message) =>
  analyzeCommits(pluginOptions('@semantic-release/commit-analyzer'), {
    commits: toCommits([message]),
    logger: { log() {} },
  });

const notesFor = (...messages) =>
  generateNotes(pluginOptions('@semantic-release/release-notes-generator'), {
    commits: toCommits(messages),
    lastRelease: { gitTag: 'v1.0.0' },
    nextRelease: { gitTag: 'v2.0.0', version: '2.0.0' },
    options: { repositoryUrl: config.repositoryUrl },
  });

const repo = 'https://github.com/cosmocoder/mcp-web-docs';
const commitLink = (index) => `([${`${index}`.repeat(7)}](${repo}/commit/${`${index}`.repeat(40)}))`;

describe('release config', () => {
  it.each([
    ['feat!: drop X', 'major'],
    ['fix(api)!: drop X', 'major'],
    ['chore: drop X\n\nBREAKING CHANGE: X is gone.', 'major'],
    ['feat: add X', 'minor'],
    ['fix(deps): bump X', 'patch'],
    ['chore: tidy X', null],
  ])('%j releases %s', async (message, release) => {
    expect(await analyze(message)).toBe(release);
  });

  it('lists a breaking feature under Features, without its commit prefix', async () => {
    const notes = await notesFor('feat!: require Y\n\n- Raise Y\n- Pin Y\n\nBREAKING CHANGE: X is no longer supported.');

    expect(notes).toMatch(/^## \[2\.0\.0\]/);
    expect(notes).toContain(`### Features\n\n* require Y ${commitLink(0)}\n\n  - Raise Y\n  - Pin Y\n`);
    expect(notes).toContain('### BREAKING CHANGES\n\n* X is no longer supported.');
  });

  it('shows the scope and the closed issues, and drops the Dependabot intro and metadata', async () => {
    const notes = await notesFor(
      'fix(deps): bump qs from 1 to 2\n\nBumps [qs](https://example.com) from 1 to 2.\n\n- [Changelog](https://example.com/log)\n\n---\nupdated-dependencies:\n- dependency-name: qs\n...\n\nSigned-off-by: dependabot[bot] <support@github.com>',
      'fix: repair Z\n\nCloses #12',
      'fix: repair W'
    );

    expect(notes).toContain(`* **deps:** bump qs from 1 to 2 ${commitLink(0)}\n\n  - [Changelog](https://example.com/log)\n`);
    expect(notes).toContain(`* repair Z ${commitLink(1)}, closes [#12](${repo}/issues/12)`);
    expect(notes).not.toMatch(/dependency-name|---/);
  });
});
