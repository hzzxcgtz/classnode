import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const card=fs.readFileSync(new URL('./question-card.tsx',import.meta.url),'utf8');
const editor=fs.readFileSync(new URL('./evaluation-settings.tsx',import.meta.url),'utf8');
const tabs=fs.readFileSync(new URL('./evaluation-tabs.tsx',import.meta.url),'utf8');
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
 assert.match(editor,/evaluationImages:\s*images\.filter/);assert.match(editor,/label="评价标准"/);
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

test('学生评价开关与页签按钮并列，避免点击开关切换页签',()=>{
 assert.match(editor, /aria-label="启用学生评价"/);
 assert.match(editor, /studentSwitch=\{evaluationSwitch\}/);
 assert.match(tabs, /<\/button>\s*\{id === 'student' && studentSwitch\}/);
 assert.doesNotMatch(tabs, /AI 评价与分析/);
});

test('允许提交次数是一级标题并去掉说明文字',()=>{
 assert.match(editor, /<h3><IconRepeat[^>]*\/>允许提交次数<\/h3>/);
 assert.equal(editor.includes('1 次 = 提交后不可修改'), false);
});

test('评价设置中，评价标准独立于学生奖励，反馈设置排在观点云之前',()=>{
 assert.match(card,/worksheet-editor-detail-settings/);
 assert.match(card,/基本设置<\/strong>/);
 assert.match(card,/<IconSettings[^>]*\/>基本设置<\/strong>/);
 assert.match(card,/<IconAdjustmentsHorizontal[^>]*\/>评价设置<\/h3>/);
 assert.match(editor,/worksheet-evaluation-card worksheet-evaluation-card-feedback/);
 assert.match(card,/worksheet-evaluation-card worksheet-evaluation-card-cloud/);
 assert.match(editor,/worksheet-evaluation-card worksheet-evaluation-card-submit/);

 assert.match(tabs, /学生评价[\s\S]*班级分析/);
 assert.match(tabs, /role="tablist"/);
 assert.match(tabs, /role="tabpanel"[\s\S]*hidden=\{active !== i\}/);
 assert.match(editor, /showAi && \(feedback \? feedback\(reward\) : reward\)/);
 assert.match(editor, /className="worksheet-evaluation-reward">奖励/);
 assert.match(editor, /\{allowAi && <div[^>]*>\s*<EvaluationRequirementsField[\s\S]*?<EvaluationTabs/);
 assert.match(editor, /学生评价与班级分析共用此标准/);
 const feedback=fs.readFileSync(new URL('./feedback-settings.tsx',import.meta.url),'utf8');
 assert.match(feedback, /评价反馈<\/strong>\s*<button[^>]*className=\{styles.auto\}[\s\S]*?自动匹配<\/button>\s*<div className=\{styles.actions\}>\s*\{reward\}\s*<button className=\{styles.preview\}/);
 assert.match(card, /其它设置<\/h3>[\s\S]*?<OpinionCloudSettings[\s\S]*?<SubmitLimitSettings[\s\S]*?<ContinuitySettings/);
 assert.doesNotMatch(editor, /<SubmitLimitSettings/);
 assert.doesNotMatch(fill, /<OpinionCloudSettings/);
});
