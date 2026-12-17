import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyAudioTranscripts, audioUrlsInEntries } from '../services/analysis-transcripts.js';
import { buildAnalysisPayload, DEFAULT_ANALYSIS_KNOBS, entriesFromAggregate, entriesToAggregate, selectAnalyzeEntries, type AnalyzeEntry, type Participant } from '../services/analysis-payload.js';
import { buildAnalysisMessage } from '../services/analysis-agent.js';
import { analysisSections, analyzeAnswerSections } from '../services/worksheet-section-analysis.js';
import type { QuestionNode } from '../services/worksheet-questions.js';

const audioUrl = '/uploads/chat/chat-11111111-1111-4111-8111-111111111111.ogg';
const participants: Participant[] = [{ participantId: 'p1', name: '张伟', labelNo: '7' }];

test('语音转写命中后，分析只需文字：不再带 audioAnswers，提示词说明转写误差', () => {
  const source: AnalyzeEntry[] = [{
    studentId: 'p1', kind: 'audio', audioUrl, durationMs: 3400, gradeState: null,
  }];
  const entries = applyAudioTranscripts(source, new Map([[audioUrl, '我看到水慢慢变黑了。']]));
  assert.equal(entries[0].kind, 'text');
  assert.equal(entries[0].audioUrl, undefined);
  assert.equal(entries[0].transcribedAudio, true);
  assert.match(entries[0].text ?? '', /语音转写[\s\S]*我看到水慢慢变黑了/);
  const restored = entriesFromAggregate(entriesToAggregate(entries));
  assert.equal(restored[0].kind, 'text');
  assert.equal(restored[0].transcribedAudio, true);
  assert.match(restored[0].text ?? '', /我看到水慢慢变黑了/);
  const payload = buildAnalysisPayload({
    question: { questionId: 'q', heading: '任务', typeLabel: '表达题', prompt: '说说你观察到的变化' },
    entries, participants, total: 1, knobs: DEFAULT_ANALYSIS_KNOBS,
  });
  assert.equal(payload.audioAnswers?.length ?? 0, 0);
  assert.equal(payload.audioTranscriptUsed, true);
  const message = buildAnalysisMessage(payload, true, 'class');
  assert.match(message, /我看到水慢慢变黑了/);
  assert.match(message, /同音字/);
  assert.doesNotMatch(message, /随附 1 段学生作答音频|音频附件对应表/);
});

test('逐空录音的转写替换占位文字，只把未转写的空保留为原音附件', () => {
  const second = '/uploads/chat/chat-22222222-2222-4222-8222-222222222222.ogg';
  const entry: AnalyzeEntry = {
    studentId: 'p1', kind: 'text', text: '第 1 空：甲\n第 2 空：见对应原始音频附件',
    fillAudios: [{ url: audioUrl, durationMs: 1200, index: 1 }],
  };
  const entries = applyAudioTranscripts([entry], new Map([[audioUrl, '我选的乙']]));
  assert.equal(entries[0].transcribedAudio, true);
  assert.match(entries[0].text ?? '', /第 2 空：语音转写：我选的乙/);
  assert.equal(entries[0].fillAudios, undefined);
  const unhit = applyAudioTranscripts([entry], new Map([[second, '另一段']]));
  assert.match(unhit[0].text ?? '', /第 2 空：见对应原始音频附件/);
  assert.deepEqual(unhit[0].fillAudios, entry.fillAudios);
});

test('图文题的作答区里藏着录音时，也能为它转写并交给分区分析', () => {
  const entries: AnalyzeEntry[] = [{
    studentId: 'p1', kind: 'text', text: '已提交 1 个作答区', transcribedAudio: false,
    sectionValue: { format: 'image-canvas/v1', answers: { recording: { format: 'audio/v1', url: audioUrl, durationMs: 1000 } } },
  }];
  assert.deepEqual(audioUrlsInEntries(entries), [audioUrl]);
});

test('分区分析里的录音同样用转写文字，不再附带原音', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-transcript-section-'));
  const previous = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  const backgroundUrl = '/uploads/chat/chat-33333333-3333-4333-8333-333333333333.png';
  fs.mkdirSync(path.join(dir, 'uploads/chat'), { recursive: true });
  fs.writeFileSync(path.join(dir, backgroundUrl.slice(1)), 'background');
  const node = {
    id: 'q', type: 'image-canvas', prompt: '看图说话', inputMode: 'audio', children: [],
    data: { imageCanvas: { url: backgroundUrl, width: 100, height: 100, widgets: [{
      id: 'recording', kind: 'answer', x: 12, y: 74, width: 76, height: 16, label: '观察录音',
      detail: '', borderColor: 'transparent', backgroundColor: '#fff9de', mode: 'audio',
      canvasEvaluation: { mode: 'ai', criteria: '说清观察依据' },
    }] } },
  } as unknown as QuestionNode;
  const participants: Participant[] = [{ participantId: 'p1', name: '张伟', labelNo: '7' }];
  const value = { format: 'image-canvas/v1', answers: { recording: { format: 'audio/v1', url: audioUrl, durationMs: 1200 } } };
  const entries = selectAnalyzeEntries([{ participantId: 'p1', questionId: 'q', status: 'submitted', value }], participants, 'q', node);
  let called = 0;
  try {
    const result = await analyzeAnswerSections({
      node, sections: analysisSections(node), entries, labels: new Map([['p1', '张伟#7']]),
      context: '', prompt: node.prompt, knobs: DEFAULT_ANALYSIS_KNOBS,
      transcriptByUrl: new Map([[audioUrl, '我在录音里说水变黑了。']]),
      send: async (message, images, audio) => {
        called++;
        assert.deepEqual(audio, []);
        assert.equal(images.length, 1, '只有教师底图');
        assert.match(message, /我在录音里说水变黑了/);
        assert.match(message, /同音字/);
        assert.doesNotMatch(message, /录音附件按顺序对应|随附 1 段学生作答音频/);
        return { success: true, content: '录音区的观察。' };
      },
    });
    assert.equal(called, 1);
    assert.equal(result.reports[0].findings, '录音区的观察。');
  } finally {
    if (previous === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
