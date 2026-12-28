import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { A11yViolation } from '@a11y-fixer/core';
import {
  generateImageTextProposals,
  resolveLocalImage,
  MAX_IMAGE_BYTES,
} from './images-of-text-proposal.js';
import type { AIProvider, ImageInput } from '../provider/index.js';
import type { SourceLineContext } from './source-line.js';
import type { ReadImage } from './semantic-loop.js';

function makeProvider(overrides: Partial<AIProvider> = {}): AIProvider {
  return {
    available: () => true,
    describeImage: vi.fn(),
    suggestAltText: vi.fn(),
    rewriteLinkText: vi.fn(),
    suggestAccessibleName: vi.fn(),
    proposeImageText: vi.fn().mockResolvedValue({
      isTextImage: true,
      text: 'Summer Sale — 50% Off',
      confidence: 0.8,
      rationale: 'the image is a stylized headline',
    }),
    ...overrides,
  };
}

function violation(file: string | null, line: number | null, wcagId = '1.4.5'): A11yViolation {
  return {
    id: 'image-of-text',
    wcagId,
    impact: 'moderate',
    description: 'image of text',
    helpUrl: '',
    nodes: [
      {
        html: `${file}:${line}:1`,
        target: ['img'],
        failureSummary: '',
        sourceFile: file ?? undefined,
        sourceLine: line ?? undefined,
        sourceColumn: 1,
      },
    ],
  } as A11yViolation;
}

const readLine = (line: string, context: string) => async (): Promise<SourceLineContext> => ({ line, context });
const fakeImage: ImageInput = { bytes: Buffer.from('PNGDATA'), mediaType: 'image/png' };
const readImageOk: ReadImage = async () => fakeImage;

describe('generateImageTextProposals', () => {
  it('produces a proposal with the extracted text, filename, and an informational note', async () => {
    const provider = makeProvider();
    const proposals = await generateImageTextProposals([violation('page.html', 2)], provider, {
      readLine: readLine('<img src="summer-banner.png" alt="sale">', '<section>deals</section>'),
      readImage: readImageOk,
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      criterion: '1.4.5',
      path: 'page.html',
      locator: 'line:2',
      isTextImage: true,
      text: 'Summer Sale — 50% Off',
      confidence: 0.8,
      filename: 'summer-banner.png',
    });
    expect(proposals[0].diff).toContain('manual change');
    expect(provider.proposeImageText).toHaveBeenCalledWith(fakeImage, expect.any(String));
  });

  it('passes no pixels for an inline <svg> (model judges from markup)', async () => {
    const provider = makeProvider();
    const neverRead: ReadImage = vi.fn(async () => null);
    const proposals = await generateImageTextProposals([violation('c.tsx', 3)], provider, {
      readLine: readLine('<svg><text x="0" y="10">Logo</text></svg>', 'ctx'),
      readImage: neverRead,
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0].filename).toBeNull();
    expect(provider.proposeImageText).toHaveBeenCalledWith(null, expect.any(String));
  });

  it('skips a remote/unreadable raster with no inline markup (flag, never guess)', async () => {
    const provider = makeProvider();
    const proposals = await generateImageTextProposals([violation('d.html', 1)], provider, {
      readLine: readLine('<img src="https://cdn.example.com/banner.png">', 'ctx'),
      readImage: async () => null,
    });
    expect(proposals).toEqual([]);
    expect(provider.proposeImageText).not.toHaveBeenCalled();
  });

  it('keeps the model self-report verbatim (the backend re-gates it)', async () => {
    const provider = makeProvider({
      proposeImageText: vi.fn().mockResolvedValue({ isTextImage: true, text: 'Hi', confidence: 1, rationale: '' }),
    });
    const proposals = await generateImageTextProposals([violation('a.html', 1)], provider, {
      readLine: readLine('<img src="hi-headline.png">', 'ctx'),
      readImage: readImageOk,
    });
    expect(proposals[0].confidence).toBe(1);
  });

  it('skips non-1.4.5 violations and candidates with no source location', async () => {
    const proposals = await generateImageTextProposals(
      [violation('a.html', 1, '1.1.1'), violation(null, null)],
      makeProvider(),
      { readLine: readLine('<img src="x-banner.png">', 'ctx'), readImage: readImageOk },
    );
    expect(proposals).toEqual([]);
  });

  it('returns [] when the provider is unavailable or lacks the vision path', async () => {
    expect(
      await generateImageTextProposals([violation('a.html', 1)], makeProvider({ available: () => false })),
    ).toEqual([]);
    expect(
      await generateImageTextProposals([violation('a.html', 1)], makeProvider({ proposeImageText: undefined })),
    ).toEqual([]);
  });

  it('skips a candidate when the provider throws (flag, never guess)', async () => {
    const provider = makeProvider({ proposeImageText: vi.fn().mockRejectedValue(new Error('rate limit')) });
    const proposals = await generateImageTextProposals([violation('a.html', 1)], provider, {
      readLine: readLine('<img src="banner.png">', 'ctx'),
      readImage: readImageOk,
    });
    expect(proposals).toEqual([]);
  });
});

describe('resolveLocalImage', () => {
  it('reads a local raster relative to its source file and infers the mime type', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'iot-img-'));
    try {
      await writeFile(path.join(dir, 'logo.png'), Buffer.from('abc'));
      const out = await resolveLocalImage('logo.png', path.join(dir, 'page.html'));
      expect(out).not.toBeNull();
      expect(out!.mediaType).toBe('image/png');
      expect(out!.bytes.toString()).toBe('abc');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects remote URLs, data URIs, and unknown types', async () => {
    expect(await resolveLocalImage('https://x/y.png', '/a/b.html')).toBeNull();
    expect(await resolveLocalImage('data:image/png;base64,AAAA', '/a/b.html')).toBeNull();
    expect(await resolveLocalImage('notes.txt', '/a/b.html')).toBeNull();
  });

  it('rejects a root-relative src without a rootDir, and a path escaping the root', async () => {
    expect(await resolveLocalImage('/assets/x.png', '/a/b.html')).toBeNull();
    expect(
      await resolveLocalImage('../../../etc/passwd.png', '/repo/src/page.html', { rootDir: '/repo' }),
    ).toBeNull();
  });

  it('rejects an oversize image', async () => {
    const big = async () => Buffer.alloc(MAX_IMAGE_BYTES + 1);
    expect(await resolveLocalImage('huge.png', '/a/b.html', { readFileImpl: big })).toBeNull();
  });
});
