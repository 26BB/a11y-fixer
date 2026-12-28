// The semantic IMAGES-OF-TEXT proposal (WCAG 1.4.5, Images of Text): the shared,
// PURE contract between the Action (which looks at the image with a VISION model
// and proposes the real text baked into it) and the app backend (which re-judges
// the proposal and signs a `semantic` claim). The structural twin of
// `sensory-characteristics.ts` and `alt-text.ts` — same spine, a different
// criterion and veto floor — but with ONE decisive difference, stated plainly:
//
//   1.4.5 is the first GENUINELY MULTIMODAL producer. Deciding "is this image
//   actually text, and is this the real text?" requires the image PIXELS. The
//   backend gate (semantic-derive.ts) does NOT have the pixels — the proposal
//   report carries no image bytes (a size/privacy boundary). So the deterministic
//   server-side veto floor CANNOT independently re-verify the pixel-level
//   judgment the way it re-verifies a text rewrite for 1.1.1/1.3.3/2.4.6. What the
//   floor below CAN check without the image: the model DECLINED (`isTextImage ===
//   false` ⇒ veto), the extracted text is empty / degenerate / overlong, and the
//   context was non-empty. Everything else rests on the HUMAN APPROVAL QUEUE — it,
//   not the veto floor, is the real authority for 1.4.5. The compensating control
//   lives in the gate: every admitted 1.4.5 proposal is force-queued to a human
//   (threshold T = 0), so there is no silent, unreviewed semantic pass.
//
// This module also hosts the deterministic text-image candidate VOCABULARY, so the
// candidate detector (`scanner/images-of-text.ts`) and this contract share ONE word
// list and can never drift.
//
// Trust model (what transfers): the model's self-reported `confidence` is
// UNTRUSTED; `imageTextVeto` is a one-way deterministic floor that only lowers it.
import {
  stripWrappingQuotes,
  semanticFloor,
  type VetoResult,
} from './shared.js';

/** The WCAG criterion this proposal governs (images of text). */
export const IMAGES_OF_TEXT_CRITERION = '1.4.5';

/** An image of text carries a headline/label/short phrase, not a paragraph. */
export const MAX_IMAGE_TEXT_LENGTH = 250;

/**
 * Text-ish words in an image filename or its alt attribute that mark it as a
 * CANDIDATE image-of-text (a banner/headline/wordmark rendered as pixels). A
 * conservative, high-precision list — the vision model is the confirmer, so this
 * only needs to raise plausible candidates, not catch every one. Shared with the
 * detector so the two can never drift. Lowercase; compared via token membership.
 */
export const TEXT_IMAGE_WORDS: ReadonlySet<string> = new Set([
  'text', 'quote', 'quotes', 'headline', 'heading', 'title', 'banner',
  'slogan', 'tagline', 'cta', 'wordmark', 'logotype', 'type', 'typography',
  'caption', 'label', 'callout', 'pullquote', 'subtitle', 'masthead',
]);

/** The raw structured output a VISION model returns for one image. UNTRUSTED. */
export interface ImageTextProposalDraft {
  /**
   * The model's judgment, from the pixels, that this image is primarily text
   * rendered as an image (a 1.4.5 subject) rather than a photo/icon/diagram.
   * `false` means the candidate is a false positive — the gate vetoes it.
   */
  isTextImage: boolean;
  /** The real text the model read out of the image (empty when `isTextImage` is false). */
  text: string;
  /** The model's self-reported confidence in [0,1]. Never trusted as-is. */
  confidence: number;
  /** One-line rationale, persisted as `agent-rationale` evidence. */
  rationale: string;
}

/** One image's full proposal, as the Action ships it to the backend. */
export interface ImageTextProposal extends ImageTextProposalDraft {
  /** The WCAG criterion — always `1.4.5`. */
  criterion: string;
  /** Repo-relative source path of the `<img>`/`<svg>`. */
  path: string;
  /** Stable per-node locator within the file (the component subject identity). */
  locator: string;
  /** The surrounding source context the model was given — for the server-side veto. */
  context: string;
  /** The image's `src` (or null for an inline `<svg>`), for display/provenance. */
  filename: string | null;
  /**
   * An INFORMATIONAL reviewer note (never an appliable patch): replacing an
   * image-of-text with real styled text is a manual, design-sensitive edit, so
   * unlike the other producers this diff is guidance, not a source rewrite.
   */
  diff?: string | null;
}

/**
 * The deterministic veto floor for images of text. Returns a veto when a
 * structural signal proves the proposal cannot be trusted regardless of the
 * model's number:
 *   - not-text-image:    the vision model judged the image is NOT text-as-pixels
 *                        (a declined false positive) — there is nothing to claim;
 *   - empty-context:     no surrounding context was supplied;
 *   - degenerate-output: empty / overlong / a refusal / hedge / echoed markup / URL.
 *
 * It CANNOT verify the pixel-level judgment (the backend has no image); that is the
 * human approval queue's job. One-way: it never raises confidence. Mirrors
 * {@link sensoryCharacteristicsVeto} in shape.
 */
export function imageTextVeto(input: {
  isTextImage: boolean;
  text: string;
  context: string;
}): VetoResult {
  if (!input.isTextImage) return { vetoed: true, reason: 'not-text-image' };
  return semanticFloor(stripWrappingQuotes(input.text.trim()), input.context, {
    maxLength: MAX_IMAGE_TEXT_LENGTH,
    contentVeto: () => null,
  });
}
