/**
 * 新建学习单的草稿槽位。
 *
 * 🔴 这一层为什么值得钉：`worksheet-draft:new` 是**唯一**的新建槽位，列表页点「新建」
 * 必须先把它丢掉，否则编辑器会把上一次写了半截的内容当成空白页的初始值恢复出来
 * （教师看到「新建出来的是旧内容」）。键写错或漏删都不报错，只会安静地恢复旧草稿。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { discardNewWorksheetDraft, draftKeyFor } from './worksheet-draft.ts';

test('新建草稿是固定槽位，已有学习单的草稿按 id 分键', () => {
  assert.equal(draftKeyFor(null), 'worksheet-draft:new');
  assert.equal(draftKeyFor('abc'), 'worksheet-draft:abc');
});

test('点「新建」只丢弃新建槽位，不碰已有学习单的草稿', () => {
  const removed: string[] = [];
  discardNewWorksheetDraft({ removeItem: key => { removed.push(key); } });
  assert.deepEqual(removed, ['worksheet-draft:new']);
});

test('站点数据不可用时静默失败（隐私模式），不打断新建', () => {
  assert.doesNotThrow(() => discardNewWorksheetDraft({ removeItem: () => { throw new Error('denied'); } }));
});
