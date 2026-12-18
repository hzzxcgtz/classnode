import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const card=fs.readFileSync(new URL('./question-card.tsx',import.meta.url),'utf8');
const editor=fs.readFileSync(new URL('./evaluation-settings.tsx',import.meta.url),'utf8');
const fill=fs.readFileSync(new URL('./bodies/fill-blanks-body.tsx',import.meta.url),'utf8');
test('所有题型和逐空设置使用统一评价组件，去掉三个重复输入区',()=>{
 assert.match(card, /<EvaluationSettings/);assert.match(fill, /<EvaluationSettings/);
 for(const old of ['worksheet-editor-reference-block','worksheet-editor-evaluation-basis','analysis-focus-${node.id}']) assert.equal(card.includes(old),false);
 assert.equal((editor.match(/<textarea/g)||[]).length,1);
});
test('图片上传与文字要求同时显示，可以多张上传与单张移除',()=>{
 assert.match(editor,/api.uploadWorksheetImage/);assert.match(editor,/type="file" multiple/);
 assert.match(editor,/onImagesUploaded\(urls\)/);
 assert.ok(!editor.includes('latest.current'),'上传不能直接回写旧设置');
 assert.match(editor,/evaluationImages:\s*images\.filter/);assert.match(editor,/label="AI 评价标准"/);
 assert.equal(editor.includes('文字、图片可单独使用，也可共同作为依据'), false);
});
test('表达评价提交后自动进行，无需分数也能得到建议',()=>{
 assert.match(editor,/计入评分/);assert.ok(!editor.includes('提交后自动评价'),'自动评价是固定行为，不再作为单独设置项展示');
 assert.match(editor,/onTriggerChange/);
 assert.equal(editor.includes('只给评价与建议，不产生分数'), false);
 assert.equal(editor.includes('AI 按给分条件评分，同时给出建议'), false);
 assert.equal(editor.includes('计入评分时，请写清每项几分'), false);
});
test('流程图结构模板仍按正确分支标注追加到统一要求中',()=>{
 assert.match(card,/readDrawingTool\(node\) === 'flowchart'/);
 assert.match(card,/标注「是／否」/);assert.match(editor,/requirements \? `\$\{requirements\}\\n\$\{template\}`/);
});

test('作答评价的启用开关紧跟标题，不显示启用文字',()=>{
 assert.match(editor, /worksheet-evaluation-switch-inline/);
 assert.match(editor, /aria-label="启用作答评价"/);
 assert.equal(editor.includes('<span>启用</span>'), false);
 assert.equal(editor.includes('AI 评价与评分'), false);
 const heading = editor.indexOf('{heading}');
 const enable = editor.indexOf('worksheet-evaluation-switch-inline');
 assert.ok(heading >= 0 && enable > heading);
});

test('允许提交次数是一级标题并去掉说明文字',()=>{
 assert.match(editor, /<h3><IconRepeat[^>]*\/>允许提交次数<\/h3>/);
 assert.equal(editor.includes('1 次 = 提交后不可修改'), false);
});

test('详细设置单独成区，三个设置卡分开且总计归入第一个作答评价卡',()=>{
 assert.match(card,/worksheet-editor-detail-settings/);
 assert.match(card,/基本设置<\/strong>/);
 assert.match(card,/<IconSettings[^>]*\/>基本设置<\/strong>/);
 assert.match(card,/<IconAdjustmentsHorizontal[^>]*\/>详细设置<\/h3>/);
 assert.match(editor,/worksheet-evaluation-card worksheet-evaluation-card-feedback/);
 assert.match(editor,/worksheet-evaluation-card worksheet-evaluation-card-cloud/);
 assert.match(editor,/worksheet-evaluation-card worksheet-evaluation-card-submit/);
 assert.match(editor, /总计<input/);
 const score = editor.indexOf('总计<input');
 const children = editor.indexOf('{children}');
 assert.ok(score > 0 && children > 0 && score < children);
});
