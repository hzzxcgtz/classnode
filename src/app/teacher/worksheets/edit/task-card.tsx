'use client';
import { WorksheetFieldTag } from '@/components/worksheet-field-tag';

import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import type { WorksheetQuestionNode } from '@/lib/types';
import { TrashIcon } from './editor-icons';
import { IconList, IconPhoto } from '@tabler/icons-react';

/**
 * ★ 2026-09-25：**任务容器**（规格 §六 的两级信息架构）。
 *
 * 🔴 它存在的理由是第 2 步的迁移：库里的学习单已经全被包进任务，而编辑页当时只画
 * **顶层** `nodes` ⇒ 整个任务被画成**一张**卡（题型显示生串 `task`、题干框里是「任务一」），
 * **所有小题在编辑器里看不见**；而删掉那张卡 = 删掉顶层唯一节点 = **清空整份学习单**。
 *
 * ── 两级各有自己的操作，**不挤在同一排**（§六 的第 2 条）────────────────
 *   · 主题设置和删除入口放在本卡，拖动入口位于左侧结构列表。
 *
 * ── 三层「面」（简报的取值，别自创）──────────────────────────────────
 *   页面底 `#f8fafc` · 任务容器 `#f8fafc` + `1px #e2e8f0` + 圆角 12 ·
 *   小题卡 `#fff` + `1px #e2e8f0` + 圆角 12。
 *   ⇒ 容器与页面底同色，靠**边框**立起来；而**最亮的 `#fff` 留给小题卡** ——
 *   题干是这一页唯一的主角，容器不该比它更抢眼。
 *
 * ⚠️ 本组件**不碰 reducer**：编辑、排序和添加任务均通过 `page.tsx` 的回调处理。
 */

export function TaskCard({
  index,
  node,
  onTitleChange,
  onTitleVisibilityChange,
  onDescriptionChange,
  onAddQuestion,
  onRemove,
  focusTitle = false,
  onTitleFocused,
  layoutEditor,
  children,
}: {
  index: number;
  node: WorksheetQuestionNode;
  onTitleChange: (prompt: string) => void;
  onTitleVisibilityChange: (visible: boolean) => void;
  /** 任务的**描述**（`data.description`）—— 学生端会显示在标题下面。 */
  onDescriptionChange: (description: string) => void;
  onAddQuestion: () => void;
  onRemove: () => void;
  /**
   * ★ 2026-10-05（教师）：「点击新任务后，焦点要跳到这个任务的标题，提示用户输入任务标题。」
   * ⇒ 由页面在「刚新建了这个任务」时打开一次（见 `page.tsx` 的 `focusTaskTitleId`）。
   */
  focusTitle?: boolean;
  /** 焦点已经落到标题上（**一次性请求**用完就销账，免得下次渲染又抢一次焦点）。 */
  onTitleFocused?: () => void;
  layoutEditor?: ReactNode;
  /** 这个任务里的小题目卡（由页面渲染 —— 它要传一堆各自的回调）。 */
  children: ReactNode;
}) {
  // ⚠️ `Array.isArray` 守卫：节点的 `children` 是外部输入（手改过的库行 / 旧草稿）。
  // 直接读 `.length` 会在一个坏形状上抛 TypeError ⇒ **整页白屏**（本仓没有 error.tsx）。
  // ⚠️ 变量名用 `kids` 而不是 `children` —— `children` 是本组件的 prop（下面那堆卡片）。
  const kids = Array.isArray(node.children) ? node.children : [];
  const hasChildren = kids.length > 0;
  const themeHidden = node.data.showTitle === false;
  const isImageTheme = Boolean(node.data.themeLayout);
  const themeName = node.prompt.trim() || `主题 ${index + 1}`;

  const titleRef = useRef<HTMLInputElement | null>(null);
  const descriptionId = useId();
  /**
   * 把焦点落到标题框，并**整段选中**里面那句话。
   *
   * 🔴 两件事都要做：
   *   · `focus()` —— 教师点「添加任务」就是为了给这个新任务起名，光标不在那儿他得再点一次；
   *   · `select()` —— 标题里预填的是**一句提醒**（`新任务标题`，见 `NEW_TASK_TITLE`），
   *     整段选中意味着**直接打字就替换掉它**，不用先按退格清空。
   * ⚠️ 只在 `focusTitle` 为真时做一次；做完立刻回调销账（页面把那个 id 清掉），
   *    否则之后每次渲染都会再抢一次焦点 —— 教师正打字时被拽回来是灾难。
   * ⚠️ 滚动交给 `focus()` 自己（浏览器会把它滚进视野）。
   */
  useEffect(() => {
    if (!focusTitle) return;
    const input = titleRef.current;
    input?.focus();
    input?.select();
    onTitleFocused?.();
  }, [focusTitle, onTitleFocused]);

  return (
    <section
      className="worksheet-editor-task"
      aria-label={`主题 ${index + 1}`}
      /* ★ 2026-09-26（spec 第 5 步）：任务自己也在**顶层**那一层（与散题同级）⇒ `data-layer=""`。 */
      data-row-id={node.id}
      data-layer=""
    >
      <div className="worksheet-editor-theme-overview" data-theme-hidden={themeHidden || undefined}>
      <header className="worksheet-editor-task-head">
        <span className="worksheet-editor-theme-index">主题 {index + 1}</span>
        <span className={`worksheet-editor-theme-kind${isImageTheme ? ' is-image' : ''}`}>
          {isImageTheme ? <IconPhoto size={10} aria-hidden="true" /> : <IconList size={10} aria-hidden="true" />}
          {isImageTheme ? '图文主题' : '普通主题'}
        </span>
        {/*
          🔴 任务的 `prompt` **就是它的标题**（教师裁定 ①a 的口径 + 迁移写下的「任务一」）。
          学生端的题号前缀、看板列头、抽屉、导出全都读它，所以这里改一个字，
          那四处一起改 —— 这是「改名」这个动作的**唯一**入口。
          ⚠️ 允许**留空**：留空 ⇒ 学生端题号没有前缀（`flattenAnswerable` 的规则），
          所以 placeholder 说的是「可以留空」，不是「必填」。
        */}
        <input
          ref={titleRef}
          className="worksheet-editor-task-title"
          disabled={themeHidden}
          value={node.prompt}
          onChange={event => onTitleChange(event.target.value)}
          placeholder="主题标题（可以留空）"
          aria-label={`主题 ${index + 1} 的标题`}
        />
        <div className="worksheet-editor-theme-actions">
          <button type="button" className="worksheet-editor-icon-button worksheet-editor-theme-remove is-danger"
            aria-label={`删除主题「${themeName}」`} title="删除主题" onClick={onRemove}>
            <TrashIcon />
          </button>
          <label className="worksheet-editor-head-switch worksheet-editor-task-title-visibility" title="在学生端显示主题名和描述">
            <span>显示主题</span>
            <span className="worksheet-editor-autograde-control">
              <input type="checkbox" role="switch" checked={!themeHidden}
                onChange={event => onTitleVisibilityChange(event.target.checked)} />
              <span aria-hidden="true" />
            </span>
          </label>
          {!isImageTheme && layoutEditor && <div className="worksheet-editor-theme-upload">{layoutEditor}</div>}
        </div>
      </header>

      {/*
        ★ 2026-09-25（教师裁定）：任务的**描述** —— 例如「读下面的材料，回答 1–3 题」。
        ⚠️ 与上面那个标题框**是两件事，别合并**：标题是任务的**名字**（学生会看到它作为
        题号前缀：`任务一 · 1`），描述是那一段的说明。裁定 ①a 的原话是
        「任务 = 分组 + **一段说明**」，这个框就是那句话里的「说明」。
        ⚠️ 用 `textarea` 而不是 `input`：描述常常是完整的一两句，单行会把后半句藏起来。
      */}
      <div className="worksheet-editor-theme-options">
        <label className="worksheet-editor-task-desc-label" htmlFor={descriptionId}>
          <span>主题描述</span>
          <WorksheetFieldTag optional />
        </label>
        <span className="worksheet-editor-theme-visibility-note" role="status">
          {themeHidden ? '学生端已隐藏主题名和描述' : ''}
        </span>
        <textarea
          id={descriptionId}
          className="worksheet-editor-task-desc"
          rows={2}
          disabled={themeHidden}
          value={typeof node.data.description === 'string' ? node.data.description : ''}
          onChange={event => onDescriptionChange(event.target.value)}
          placeholder="向学生介绍本主题的学习内容或要求。"
        />
      </div>
      </div>

      <div className="worksheet-editor-task-body">
        {isImageTheme && layoutEditor}
        {/*
          ⚠️ 空任务是**合法**的（教师 2026-09-25 裁定：点「+ 添加任务」之后还没放小题时
          保存不该撞 400）。所以这里给一句**看得见**的说明，而不是让容器空着 ——
          空容器在屏幕上与「渲染坏了」长得一样。
        */}
        {hasChildren ? (
          <div className="worksheet-editor-task-questions">{children}</div>
        ) : (
          <p className="worksheet-editor-task-empty">这个主题还没有任务</p>
        )}
        <button type="button" className="worksheet-editor-task-add" onClick={onAddQuestion}>
          ＋ 添加任务
        </button>
      </div>
    </section>
  );
}
