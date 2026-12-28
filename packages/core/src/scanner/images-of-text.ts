// A conservative DETECTOR for WCAG 1.4.5 (Images of Text): it surfaces CANDIDATE
// images that are likely text rendered as pixels — a banner/headline/wordmark
// `<img>` (betrayed by a text-ish filename or alt) or an inline `<svg>` that
// contains a `<text>` element. No axe rule flags images of text (it needs to look
// at the pixels), so this fills that gap.
//
// This is a CANDIDATE detector, not a verdict: it emits standard `A11yViolation`s
// (wcagId `1.4.5`) that feed the semantic producer — a VISION model confirms the
// image really is text (and reads it out), the deterministic veto floor re-checks
// the proposal, and a human approves. So the detector is tuned for LOW false
// positives (texty filename/alt token, or inline `<svg><text>`), accepting that it
// will miss images whose filename gives nothing away; precision upstream, recall is
// a follow-up. The vision model is the real confirmer and can DECLINE a candidate.
//
// It shares ONE text-image vocabulary with the veto floor via
// `../semantic/images-of-text.js` (relative import — both pure core modules), so
// the two can never drift. Opt-in (like the sensory/vague-heading scanners): the
// caller merges its output into the scan only when asked.
import { readFile } from 'node:fs/promises';
import { collectFiles } from '../mapper/walk-files.js';
import type { A11yViolation, A11yNode } from '../detector/index.js';
import { stemTokens, tokens } from '../semantic/shared.js';
import { IMAGES_OF_TEXT_CRITERION, TEXT_IMAGE_WORDS } from '../semantic/images-of-text.js';

/** Markup files whose `<img>`/`<svg>` can carry an image of text. */
const IMAGE_FILE_RE = /\.(html?|jsx|tsx|vue|svelte|astro|md|markdown|mdx)$/i;

/** The axe-style rule id this detector stamps on its violations. */
export const IMAGES_OF_TEXT_RULE = 'image-of-text';

/** An icon this small (both dimensions, in px) is not a headline image — skip it. */
const ICON_MAX_PX = 32;
/** How far to look past an inline `<svg` for a `<text>` element before giving up. */
const SVG_SCAN_LINES = 40;

// All line-local, ReDoS-safe (bounded `[^>]`/`[^"']` runs, no nested quantifiers).
const IMG_RE = /<img\b[^>]*>/i;
const SVG_OPEN_RE = /<svg\b/i;
const SVG_CLOSE_RE = /<\/svg\s*>/i;
const TEXT_EL_RE = /<text\b/i;
const SRC_ATTR_RE = /\bsrc\s*=\s*["']([^"']*)["']/i;
const ALT_ATTR_RE = /\balt\s*=\s*["']([^"']*)["']/i;
const WIDTH_ATTR_RE = /\bwidth\s*=\s*["']?(\d{1,5})/i;
const HEIGHT_ATTR_RE = /\bheight\s*=\s*["']?(\d{1,5})/i;

/** True when the tag opts out of being a content image (decorative / hidden). */
function isDecorative(tag: string): boolean {
  if (/\brole\s*=\s*["'](presentation|none)["']/i.test(tag)) return true;
  if (/\baria-hidden\s*=\s*["']true["']/i.test(tag)) return true;
  return false;
}

/** True when explicit width AND height are both at or below the icon threshold. */
function isTinyIcon(tag: string): boolean {
  const w = WIDTH_ATTR_RE.exec(tag);
  const h = HEIGHT_ATTR_RE.exec(tag);
  if (!w || !h) return false;
  return Number(w[1]) <= ICON_MAX_PX && Number(h[1]) <= ICON_MAX_PX;
}

/** Does the `<img>`'s filename or alt carry a text-image hint word? */
function hasTextImageHint(src: string, alt: string): boolean {
  const toks = new Set([...stemTokens(src), ...tokens(alt)]);
  for (const t of toks) if (TEXT_IMAGE_WORDS.has(t)) return true;
  return false;
}

/**
 * Inspect one line for an `<img>` image-of-text candidate. Returns the matched tag
 * to flag, or null. The gate — a content (non-decorative, non-tiny) `<img>` whose
 * filename or alt carries a text-image hint word — keeps false positives low.
 */
export function detectImageOfText(line: string): string | null {
  const m = IMG_RE.exec(line);
  if (!m) return null;
  const tag = m[0];
  if (isDecorative(tag) || isTinyIcon(tag)) return null;
  const src = SRC_ATTR_RE.exec(tag)?.[1] ?? '';
  const alt = ALT_ATTR_RE.exec(tag)?.[1] ?? '';
  return hasTextImageHint(src, alt) ? tag : null;
}

/**
 * From an inline `<svg` opening at `lines[start]`, is there a `<text>` element
 * before the matching `</svg>` (within a bounded window)? An SVG that draws text
 * with a `<text>` node is the strongest image-of-text signal.
 */
function svgHasTextElement(lines: string[], start: number): boolean {
  const end = Math.min(lines.length - 1, start + SVG_SCAN_LINES);
  for (let i = start; i <= end; i++) {
    if (TEXT_EL_RE.test(lines[i])) return true;
    if (i > start && SVG_CLOSE_RE.test(lines[i])) return false;
  }
  return false;
}

/** Scan a single file's source for image-of-text candidates. */
function scanContent(file: string, content: string): A11yViolation[] {
  const lines = content.split('\n');
  const nodes: A11yNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const imgTag = detectImageOfText(line);
    const inlineSvg = SVG_OPEN_RE.test(line) && svgHasTextElement(lines, i);
    if (!imgTag && !inlineSvg) continue;
    const summary = imgTag
      ? `Image may contain text baked into pixels: ${imgTag}`
      : 'Inline SVG renders text as a graphic (<text> element)';
    nodes.push({
      html: line.trim(),
      target: [`${file}:${i + 1}`],
      failureSummary: summary,
      sourceFile: file,
      sourceLine: i + 1,
      sourceColumn: 1,
    });
  }
  if (nodes.length === 0) return [];
  return [
    {
      id: IMAGES_OF_TEXT_RULE,
      wcagId: IMAGES_OF_TEXT_CRITERION,
      impact: 'moderate',
      description:
        'Text should be real text, not an image of text (except logos/essential presentation)',
      helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/images-of-text.html',
      nodes,
    },
  ];
}

/**
 * Walk the repo's markup files and emit a 1.4.5 candidate violation per file that
 * contains likely images of text. Opt-in: callers merge this into the scan only
 * when the flag is set. Unreadable files are skipped silently.
 */
export async function scanImagesOfText(rootDir: string): Promise<A11yViolation[]> {
  const files = await collectFiles(rootDir, IMAGE_FILE_RE);
  const violations: A11yViolation[] = [];
  for (const file of files) {
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    violations.push(...scanContent(file, content));
  }
  return violations;
}
