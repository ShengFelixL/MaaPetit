import { expect, it } from 'vitest';
import { dreamcrownGuide } from '@/catalog/dreamcrownGuide';

it('says how a king is grown in every language, note by note', () => {
  const chinese = dreamcrownGuide('zh-CN');
  expect(chinese.map(({ id }) => id)).toEqual(['bountiful', 'odd', 'community-dreamcrown', 'community-dig', 'community-stunted']);
  for (const language of ['zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'vi-VN']) {
    const guide = dreamcrownGuide(language);
    expect(guide.map(({ id }) => id), language).toEqual(chinese.map(({ id }) => id));
    guide.forEach(({ title, body }, index) => {
      expect(title && body, language).toBeTruthy();
      expect(body, language).not.toBe(chinese[index].body);
    });
  }
});
