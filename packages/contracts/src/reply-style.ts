import { z } from 'zod';

export const replyVoices = [
  'default',
  'professional',
  'friendly',
  'candid',
  'quirky',
  'efficient',
  'cynical',
] as const;
export const replyTraits = ['warmth', 'enthusiasm', 'emoji', 'visual', 'headings'] as const;
export type ReplyVoice = (typeof replyVoices)[number];
export type ReplyTrait = (typeof replyTraits)[number];

const level = z.enum(['more', 'less']);
const emojiLevel = z.enum(['every_sentence', ...level.options]);
export const ReplyStyleSchema = z.strictObject({
  voice: z.enum(replyVoices).optional(),
  warmth: level.optional(),
  enthusiasm: level.optional(),
  emoji: emojiLevel.optional(),
  visual: z.literal('minimal').optional(),
  headings: level.optional(),
});
export type ReplyStyle = z.infer<typeof ReplyStyleSchema>;

// Each write touches one setting. Null restores the preset value.
export const ReplyStyleChangeSchema = z.discriminatedUnion('key', [
  z.strictObject({ key: z.literal('voice'), value: z.enum(replyVoices) }),
  z.strictObject({ key: z.literal('emoji'), value: emojiLevel.nullable() }),
  z.strictObject({
    key: z.enum(['warmth', 'enthusiasm', 'headings']),
    value: level.nullable(),
  }),
  z.strictObject({ key: z.literal('visual'), value: z.literal('minimal').nullable() }),
]);
export type ReplyStyleChange = z.infer<typeof ReplyStyleChangeSchema>;
