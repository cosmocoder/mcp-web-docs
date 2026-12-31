import type { ParsedCodeBlock, ParsedProp } from './processor/metadata-parser.js';
import type { ChunkMetadata } from './types.js';

declare module './processor/metadata-parser.js' {
  interface ParsedProp {
    consumerField?: string;
  }
  interface ParsedCodeBlock {
    consumerField?: string;
  }
}

describe('ChunkMetadata', () => {
  // Checked by `npm run test:types`: vitest itself does not check types
  it('stays independent of consumer augmentations of the parser types', () => {
    type Prop = NonNullable<ChunkMetadata['props']>[number];
    type CodeBlock = NonNullable<ChunkMetadata['codeBlocks']>[number];

    expectTypeOf<ParsedProp>().toHaveProperty('consumerField');
    expectTypeOf<ParsedCodeBlock>().toHaveProperty('consumerField');
    expectTypeOf<Prop>().not.toHaveProperty('consumerField');
    expectTypeOf<CodeBlock>().not.toHaveProperty('consumerField');
    expectTypeOf<Prop>().toExtend<Record<string, unknown>>();
    expectTypeOf<CodeBlock>().toExtend<Record<string, unknown>>();
  });
});
