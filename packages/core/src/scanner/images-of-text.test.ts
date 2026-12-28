import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  detectImageOfText,
  scanImagesOfText,
  IMAGES_OF_TEXT_RULE,
} from './images-of-text.js';

describe('detectImageOfText', () => {
  it('flags an <img> whose filename hints at text', () => {
    expect(detectImageOfText('<img src="/assets/summer-banner.png">')).not.toBeNull();
    expect(detectImageOfText('<img src="hero-headline.svg" />')).not.toBeNull();
  });

  it('flags an <img> whose alt hints at text', () => {
    expect(detectImageOfText('<img src="x.png" alt="Pull quote from the CEO">')).not.toBeNull();
  });

  it('does not flag a plain photo', () => {
    expect(detectImageOfText('<img src="team-photo.jpg" alt="The team at the office">')).toBeNull();
    expect(detectImageOfText('<img src="/img/hero.webp">')).toBeNull();
  });

  it('does not flag decorative or hidden images', () => {
    expect(detectImageOfText('<img src="banner.png" role="presentation">')).toBeNull();
    expect(detectImageOfText('<img src="headline.png" aria-hidden="true">')).toBeNull();
  });

  it('does not flag a tiny icon even with a texty name', () => {
    expect(detectImageOfText('<img src="text-icon.svg" width="16" height="16">')).toBeNull();
  });

  it('returns null when there is no <img> on the line', () => {
    expect(detectImageOfText('<p>just some prose</p>')).toBeNull();
  });
});

describe('scanImagesOfText', () => {
  it('flags <img> candidates and inline <svg><text>, with source locations', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'iot-'));
    try {
      await writeFile(
        path.join(dir, 'page.html'),
        [
          '<div>',
          '  <img src="summer-banner.png" alt="Summer sale headline">',
          '  <img src="team.jpg" alt="The team">',
          '  <svg viewBox="0 0 100 20">',
          '    <text x="0" y="15">Logo Text</text>',
          '  </svg>',
          '</div>',
        ].join('\n'),
        'utf8',
      );
      const violations = await scanImagesOfText(dir);
      expect(violations).toHaveLength(1);
      const v = violations[0];
      expect(v.id).toBe(IMAGES_OF_TEXT_RULE);
      expect(v.wcagId).toBe('1.4.5');
      // The banner <img> (line 2) and the inline <svg> start (line 4) — not the photo.
      const lines = v.nodes.map(n => n.sourceLine).sort((a, b) => (a ?? 0) - (b ?? 0));
      expect(lines).toEqual([2, 4]);
      expect(v.nodes.every(n => n.sourceFile?.endsWith('page.html'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('emits nothing for a file with only ordinary images', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'iot-'));
    try {
      await writeFile(path.join(dir, 'ok.html'), '<img src="cat.jpg" alt="A cat">', 'utf8');
      expect(await scanImagesOfText(dir)).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
