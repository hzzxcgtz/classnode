import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('./opinion-cloud-settings.tsx', import.meta.url), 'utf8');

test('观点云 / 分类云在右上角用胶囊切换，标题跟随当前云类型', () => {
  assert.match(source, /const title = categoriesMode \? '分类云' : '观点云'/);
  assert.match(source, /const TitleIcon = categoriesMode \? IconCategory : IconCloud/);
  assert.match(source, /<TitleIcon className="worksheet-editor-heading-icon"/);
  assert.match(source, /className=\{styles\.headActions\}/);
  assert.match(source, /className=\{styles\.titleGroup\}/);
  assert.match(source, /className=\{styles\.modeSwitch\} role="group" aria-label="选择观点云或分类云"/);
  assert.match(source, />观点云<\/button>/);
  assert.match(source, />分类云<\/button>/);
  const title = source.indexOf('{title}</strong>');
  const enable = source.indexOf('className="worksheet-editor-head-switch"');
  const mode = source.indexOf('className={styles.modeSwitch}');
  assert.ok(title > 0 && title < enable && enable < mode, '启用开关要跟在标题后面');
  assert.equal(source.includes('按我的分类整理'), false);
});

test('启用使用与上方 AI 评价与评分相同的滑动开关', () => {
  assert.match(source, /className="worksheet-editor-head-switch"/);
  assert.match(source, /className="worksheet-editor-autograde-control"/);
  assert.equal(source.includes('<span>启用</span>'), false);
  assert.equal(source.includes('styles.switch'), false);
});
