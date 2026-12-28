import { describe, it, expect } from 'vitest';
import {
  IMAGES_OF_TEXT_CRITERION,
  MAX_IMAGE_TEXT_LENGTH,
  TEXT_IMAGE_WORDS,
  imageTextVeto,
} from './images-of-text.js';
import { gatedConfidence } from './shared.js';

describe('IMAGES_OF_TEXT_CRITERION', () => {
  it('is 1.4.5', () => {
    expect(IMAGES_OF_TEXT_CRITERION).toBe('1.4.5');
  });
});

describe('TEXT_IMAGE_WORDS', () => {
  it('holds conservative text-image hint words', () => {
    expect(TEXT_IMAGE_WORDS.has('banner')).toBe(true);
    expect(TEXT_IMAGE_WORDS.has('headline')).toBe(true);
    expect(TEXT_IMAGE_WORDS.has('photo')).toBe(false);
  });
});

describe('imageTextVeto', () => {
  it('passes a confirmed image of text with real extracted text (no veto)', () => {
    expect(
      imageTextVeto({
        isTextImage: true,
        text: 'Summer Sale — 50% Off',
        context: 'Image element: <img src="summer-banner.png">',
      }),
    ).toEqual({ vetoed: false, reason: null });
  });

  it('vetoes when the model declined (not an image of text)', () => {
    expect(
      imageTextVeto({
        isTextImage: false,
        text: '',
        context: 'Image element: <img src="team-photo.jpg">',
      }),
    ).toEqual({ vetoed: true, reason: 'not-text-image' });
  });

  it('vetoes a declined candidate even if the model still returned text', () => {
    expect(
      imageTextVeto({
        isTextImage: false,
        text: 'some caption',
        context: 'ctx',
      }).reason,
    ).toBe('not-text-image');
  });

  it('vetoes when there is no context', () => {
    expect(
      imageTextVeto({ isTextImage: true, text: 'Hello', context: '   ' }),
    ).toEqual({ vetoed: true, reason: 'empty-context' });
  });

  it('vetoes degenerate output (empty / refusal / overlong)', () => {
    expect(imageTextVeto({ isTextImage: true, text: '', context: 'ctx' }).reason).toBe('degenerate-output');
    expect(
      imageTextVeto({ isTextImage: true, text: 'I cannot determine the text', context: 'ctx' }).reason,
    ).toBe('degenerate-output');
    expect(
      imageTextVeto({ isTextImage: true, text: 'x'.repeat(MAX_IMAGE_TEXT_LENGTH + 1), context: 'ctx' }).reason,
    ).toBe('degenerate-output');
  });

  it('gatedConfidence zeroes a veto and clamps an admitted proposal below the ceiling', () => {
    const vetoed = imageTextVeto({ isTextImage: false, text: '', context: 'ctx' });
    expect(gatedConfidence(0.9, vetoed)).toBe(0);
    const ok = imageTextVeto({ isTextImage: true, text: 'Big Sale', context: 'a banner' });
    expect(gatedConfidence(1, ok)).toBe(0.99);
    expect(gatedConfidence(0.4, ok)).toBeCloseTo(0.4);
  });
});
