// The Phase 3 images-of-text PROPOSAL generator (the Action side of "Action
// generates, app gates") for WCAG 1.4.5. The first VISION producer: it reads the
// image PIXELS, asks the model whether the image is text-as-pixels and, if so, what
// the text says, and ships a confidence-scored proposal for a human to approve. It
// NEVER writes source — replacing an image of text with real styled text is a
// manual, design-sensitive edit, so the "diff" it emits is an informational
// reviewer note, not an appliable patch.
//
// Expressed as a `ProducerTool` over the shared semantic loop (semantic-loop.ts).
// The loop owns the WCAG filter, source read, and flag-never-guess try/catch; this
// file supplies image-byte loading (returning null — i.e. skip the node — when the
// pixels are unavailable), prompt assembly, and proposal assembly. Inline `<svg>`
// candidates have no `src` to read, so their markup rides the context and the model
// judges from text (image = null).
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import type { A11yViolation } from '@a11y-fixer/core';
import {
  IMAGES_OF_TEXT_CRITERION,
  type ImageTextProposal,
  type ImageTextProposalDraft,
} from '@a11y-fixer/core/semantic';
import type { AIProvider, ImageInput } from '../provider/index.js';
import {
  defineProducerTool,
  generateSemanticProposals,
  type PreparedCandidate,
  type ProposalDeps,
  type ReadImage,
} from './semantic-loop.js';

export type { ProposalDeps as ImageTextProposalDeps };

/** Max image we will decode and send to the model (keeps the request bounded). */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** Extensions we can send to a vision model, mapped to their MIME type. */
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

/** The `src` of an `<img>` on this line, or '' when absent. */
function srcOf(markup: string): string {
  return /\bsrc\s*=\s*["']([^"']*)["']/i.exec(markup)?.[1] ?? '';
}

/** Is this markup line an inline `<svg>` (whose text content is the source itself)? */
function isInlineSvg(markup: string): boolean {
  return /<svg[\s>]/i.test(markup);
}

/**
 * Resolve an image `src` to decoded bytes, or null when it is not a safe, local,
 * supported, in-budget raster. Rejects remote URLs and data URIs (deferred to a
 * follow-up), unknown types, and paths that escape the allowed root. Resolution is
 * relative to the source file's directory; a leading `/` resolves against `rootDir`
 * when supplied (the Action binds it), else it is treated as unavailable.
 */
export async function resolveLocalImage(
  src: string,
  sourceFile: string,
  opts: { rootDir?: string; readFileImpl?: (p: string) => Promise<Buffer> } = {},
): Promise<ImageInput | null> {
  if (!src) return null;
  const lower = src.toLowerCase();
  // Remote / protocol-relative / data URIs: no local bytes to read (deferred).
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('//') || lower.startsWith('data:')) {
    return null;
  }
  const clean = src.split(/[?#]/)[0] ?? src;
  const ext = path.extname(clean).replace(/^\./, '').toLowerCase();
  const mediaType = MIME_BY_EXT[ext];
  if (!mediaType) return null;

  const root = opts.rootDir ? path.resolve(opts.rootDir) : path.resolve(path.dirname(sourceFile));
  let abs: string;
  if (clean.startsWith('/')) {
    if (!opts.rootDir) return null; // root-relative needs a docroot we don't have
    abs = path.resolve(root, '.' + clean);
  } else {
    abs = path.resolve(path.dirname(sourceFile), clean);
  }
  // Boundary: the resolved path must stay within the allowed root.
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;

  const read = opts.readFileImpl ?? ((p: string) => readFile(p));
  let bytes: Buffer;
  try {
    bytes = await read(abs);
  } catch {
    return null;
  }
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
  return { bytes, mediaType };
}

/** The default image reader: a local-file read resolved relative to the source file. */
const defaultReadImage: ReadImage = (src, sourceFile) => resolveLocalImage(src, sourceFile);

/**
 * An informational reviewer note (NOT an appliable patch). Replacing an image of
 * text with real styled text is a manual change, so we describe it rather than
 * synthesize a fake source rewrite.
 */
function buildNote(filename: string | null, text: string): string {
  const where = filename ? `\`${filename}\`` : 'this inline SVG';
  return `Replace the image of text (${where}) with real, styled text: "${text}" — manual change.`;
}

interface ImageTextPrepared extends PreparedCandidate {
  filename: string | null;
}

/**
 * The images-of-text (WCAG 1.4.5) producer tool. For an `<img>` it loads the local
 * image bytes (skipping the node when they are unavailable — a remote/unreadable
 * image is flagged by the detector but never guessed at); for an inline `<svg>` it
 * passes no pixels and lets the model judge from the markup in context. The model's
 * `isTextImage`/`confidence` are UNTRUSTED; the backend re-gates with the veto floor
 * and force-queues every admitted 1.4.5 proposal to a human.
 */
export const imageTextProducerTool = defineProducerTool({
  criterion: IMAGES_OF_TEXT_CRITERION,
  provider: (ai: AIProvider) =>
    ai.proposeImageText ? (context: string, image?: ImageInput | null) => ai.proposeImageText!(image ?? null, context) : undefined,
  prepare: async (markup, node, source, deps): Promise<ImageTextPrepared | null> => {
    const src = srcOf(markup);
    const inlineSvg = isInlineSvg(markup);
    const read = deps.readImage ?? defaultReadImage;
    const image = src ? await read(src, node.sourceFile!) : null;
    // Need something for the model to read: either decoded pixels, or inline SVG
    // markup already present in the context. A remote/unreadable raster with no
    // inline markup is skipped (flag, never guess).
    if (!image && !inlineSvg) return null;
    const context = source?.context
      ? `Image element: ${source.line}\nSurrounding code:\n${source.context}`
      : `Image element: ${node.html}`;
    return { context, image, filename: src || null };
  },
  assemble: (node, _markup, draft: ImageTextProposalDraft, prep): ImageTextProposal => ({
    criterion: IMAGES_OF_TEXT_CRITERION,
    path: node.sourceFile!,
    locator: `line:${node.sourceLine!}`,
    isTextImage: draft.isTextImage,
    text: draft.text,
    confidence: draft.confidence,
    rationale: draft.rationale,
    context: prep.context,
    filename: prep.filename,
    diff: draft.isTextImage && draft.text ? buildNote(prep.filename, draft.text) : null,
  }),
});

/**
 * Generate images-of-text proposals for every 1.4.5 candidate with a known source
 * location. Back-compat single-criterion wrapper over the semantic loop; returns
 * `[]` when the provider is unavailable or lacks the vision path.
 */
export async function generateImageTextProposals(
  violations: readonly A11yViolation[],
  aiProvider: AIProvider,
  deps: ProposalDeps = {},
): Promise<ImageTextProposal[]> {
  const grouped = await generateSemanticProposals(violations, aiProvider, [imageTextProducerTool], deps);
  return (grouped.get(IMAGES_OF_TEXT_CRITERION) ?? []) as ImageTextProposal[];
}
