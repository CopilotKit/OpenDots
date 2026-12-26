import { z } from 'zod';
export const pageReviewSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    content: z.string().min(1).max(20000),
    spaceId: z.string().min(1),
    /** Update this existing page in place instead of creating a new one. */
    pageId: z.string().min(1).nullable().optional(),
    expectedRevision: z.number().int().positive().nullable().optional(),
  })
  .strict();
export type PageReviewDraft = z.infer<typeof pageReviewSchema>;
export const pageReviewTool = {
  name: 'review_space_page',
  description:
    'Present a Markdown draft for human review before saving it into an authorized Space. Omit pageId to create a page; to revise an existing page in place, pass its pageId and current expectedRevision from read_space_page. The user can approve and save, or decline. Do not create or edit the page yourself after this tool: its approved result includes the saved page URL. Call once, then wait for the review result.',
  parameters: z.toJSONSchema(pageReviewSchema),
};
